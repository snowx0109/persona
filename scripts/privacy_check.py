#!/usr/bin/env python3
"""Fail when the repository holds this person's private values (CLAUDE.md: no intranet or personal data, ever).

    python3 scripts/privacy_check.py            # tracked files (content and paths)
    python3 scripts/privacy_check.py --staged   # what `git commit` is about to record, plus its message file if given
    python3 scripts/privacy_check.py --unstaged # tracked worktree edits not staged yet, line by line
    python3 scripts/privacy_check.py --staged --commit-msg .git/COMMIT_EDITMSG   # the commit-msg hook (commit_msg_lines)
    python3 scripts/privacy_check.py --range origin/main..HEAD   # what those commits change, each on its own too,
                                                     # their messages, authors and committers;
                                                     # all of HEAD when the two share no history (an orphan branch)
    python3 scripts/privacy_check.py --range <base sha>..<head> --message <file>   # plus text recorded as it is, every
                                                     # line (merge-pr.sh: the fetched base sha, the squash message)

Every mode reads what Git records: a symlink is scanned as its link text, never the file it points to; --staged and
--range take added, copied, modified, renamed and type-changed files (a file turned into a symlink); the tracked-files
scan reads a tracked file the worktree lacks (sparse checkout, skip-worktree, deleted but not staged) from the index.
While a merge is being committed (MERGE_HEAD), --staged takes only what the merge commit adds: the lines new relative
to every parent (merge_new_lines), never a file staged as a merged branch already recorded it (#27805). An ordinary
staged commit likewise scans only the lines new relative to HEAD (#28761). --range applies the same rule from the
merge base to HEAD (#28969); when the range merges a side already known to be on the public mainline, that parent is
also a reference, so its existing lines are not attributed to the branch. The first commit, added files, unrelated
histories, binary or gitlink sides and file-mode changes have no comparable old text and are scanned whole.

A push publishes every commit, so --range also reads what each one adds, including what a later one removes, and names
the commit (history_problems). A merge answers for what none of its parents has; commits an independent main ref
already holds are left out, as above. Only the remote's main refs say what is public: a local main can hold commits
nobody pushed. Messages, identities and contents are read from the objects a push sends, never through a replacement
ref, a graft or .mailmap. A recorded author or committer whose address is outside the public mail providers is refused
like one in a file; a `!=<address>` line in private-words.txt accepts that one address as an identity
(identity_problems), and nothing anywhere else.

What counts as private comes from this machine, never from the repo: the values of ~/.config/persona/config.json
(hosts, hub address, machine names, Apple ids, emails), ~/.config/persona/private-words.txt (one word per line:
internal project names, people, anything else) and CLAUDE.local.md's `code spans`. On top of that, any private IPv4
address, any email outside example.* domains, any DSN-shaped value (a 32-hex key in a URL's user part, whatever the
host), and the names in BANNED_NAMES (vendors and internal repositories that only extensions may name). A hit says what kind of value matched and where it comes from (a config key path such as
`machines.id`, private-words.txt, CLAUDE.local.md, the home directory), never the value. Install as a hook:
scripts/hooks/pre-commit (docs/operations/testing.md).

Values match as substrings, ignoring case, with two narrower rules: a short value (under six letters and digits) only as
a word of its own, and an app identifier (a reverse-DNS value held only under a `bundle_id`, `application_id` or
`app_group` key) only as a whole identifier, so what is derived from it with dots (group.<id>, <id>.widgets) matches
and a longer identifier that merely starts the same way (<id>d, <id>-node) does not (#9461).

Not private: loopback addresses (127.0.0.0/8, ::1, also with a port or as a URL's host) even when the config or
CLAUDE.local.md holds one, hosts under the example domains (RFC 2606, RFC 6761: example and example.com/.net/.org,
and the .test, .invalid and .localhost TLDs) held there as placeholders, the documentation and IETF protocol ranges
(192.0.0.0/24), an `xcode` in /Applications,
values config.example.json ships as defaults, exact generic provisioning profile labels already published in origin/main's
mapping/fixture (only under app_store.provisioning_profiles), a config value made only of ASCII letters that a `!word` line in
private-words.txt takes back (an ordinary word, a machine id named after a room), the repo's own Go module path (it
names the GitHub owner),
CLAUDE.local.md spans that only name repo files, commands or config keys, a listed word of one case run where the text
spells it only across a camel-case join ("fooBar", only_in_camel_joins), and in site/ and the public installation docs
the contact address and domain the App Store and the OAuth consent screen publish anyway. Generic email-pattern
hits are also exempt only in the hash-pinned Harmony SSH third-party license bundle; config values, private words,
banned names and private IPs still scan.
"""
import ast, concurrent.futures, hashlib, io, ipaddress, json, os, plistlib, re, stat, subprocess, sys, tempfile
from functools import lru_cache
from pathlib import PurePosixPath
from urllib.parse import unquote, urlsplit
from xml.parsers.expat import ExpatError

ROOT = subprocess.run(["git", "-C", os.environ.get("PERSONA_PRIVACY_ROOT") or os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                       "rev-parse", "--show-toplevel"], capture_output=True, encoding="utf-8", check=True).stdout.strip()
HOME = os.path.expanduser("~")
# Environment variables that name a build config, current name first (config_values reads each one set).
CONFIG_ENV = ("PERSONA_CONFIG", "JARVIS_CONFIG")
# Values too generic to search for (a machine called "mac", an OS name).
IGNORE = {"darwin", "linux", "local", "ssh", "true", "false", "server", "localhost"}
# Files that may hold placeholders that look like the real thing.
PUBLIC_ATTRIBUTION_MANIFEST = "harmony/native/ssh/licenses/public-attribution.json"
PUBLIC_ATTRIBUTION_INVENTORIES = (
    "harmony/native/ssh/licenses/locked-inventory.json",
    "harmony/native/ssh/licenses/sdk-runtime/supplemental-inventory.json",
)
PUBLIC_ATTRIBUTION_ROOT = "harmony/native/ssh/"
PUBLIC_ATTRIBUTION_HTML = "harmony/entry/src/main/resources/rawfile/native-ssh-licenses.html"
PUBLIC_ATTRIBUTION_SUPPORT = (PUBLIC_ATTRIBUTION_MANIFEST, *PUBLIC_ATTRIBUTION_INVENTORIES,
                              PUBLIC_ATTRIBUTION_HTML)
SHA256 = re.compile(r"[0-9a-f]{64}")
PUBLIC_CRATE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*")
PUBLIC_CRATE_VERSION = re.compile(r"[0-9][A-Za-z0-9.+-]*")
# Config keys whose values are published on purpose (App Store contact, the site's address, where personad is published):
# fine in PUBLIC_DIRS.
PUBLIC_KEYS = {"feedback_email", "privacy_url", "site_url"}
# Hosts many people publish on: a URL there is told apart by its path, so the term keeps the path (a privacy policy that
# is a Google Doc must not make every docs.google.com link private).
SHARED_HOSTS = {"docs.google.com", "drive.google.com", "sites.google.com", "github.com", "gist.github.com",
                "raw.githubusercontent.com", "notion.so", "www.notion.so"}


def url_term(url):
    """What of a URL value to look for: its host, or host + path on a shared host."""
    raw = url.strip()
    if not raw:
        return ""
    try:
        parts = urlsplit(raw if "://" in raw or raw.startswith("//") else "//" + raw)
        host = (parts.hostname or "").rstrip(".")
    except ValueError:
        return ""
    if not host:
        return ""
    if host in SHARED_HOSTS:
        path = parts.path.rstrip("/")
        return host + path if path else ""
    return host


def strings(o, key=()):
    """(key path, value) for every string in a JSON value, the path a tuple of keys (("hub", "url")); a list item takes
    its list's path (("machines", "id"))."""
    if isinstance(o, dict):
        for k, v in o.items():
            yield from strings(v, key + (k,))
    elif isinstance(o, list):
        for v in o:
            yield from strings(v, key)
    elif isinstance(o, str) and o:
        yield key, o


def example_values():
    try:
        with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "config.example.json"), encoding="utf-8") as source:
            return {v for _, v in strings(json.load(source))}
    except (OSError, ValueError):
        return set()


def standard_app(key, value):
    """An app in /Applications (the `xcode` key): every Mac has the same path, it names no person or machine."""
    return key == "xcode" and re.fullmatch(r"/Applications/[\w .-]+\.app/?", value) is not None


def profile_labels(source, function_name):
    """Read public literal profile labels, never execute a config helper or a historical fixture."""
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return set()
    labels = set()
    for function in tree.body:
        if not isinstance(function, ast.FunctionDef) or function.name != function_name:
            continue
        for node in ast.walk(function):
            if not isinstance(node, ast.Assign):
                continue
            names = {target.id for target in node.targets if isinstance(target, ast.Name)}
            if function_name == "provisioning_profiles" and "profiles" in names and isinstance(node.value, ast.Dict):
                labels.update(value.value for value in node.value.values
                              if isinstance(value, ast.Constant) and isinstance(value.value, str) and value.value.strip())
            if function_name != "export_options" or "plist" not in names:
                continue
            value = node.value
            marker = "__privacy_dynamic_field__"
            if isinstance(value, ast.JoinedStr):
                text = "".join(part.value if isinstance(part, ast.Constant) and isinstance(part.value, str)
                               else marker for part in value.values)
            elif isinstance(value, ast.Constant) and isinstance(value.value, str):
                text = value.value
            else:
                continue
            try:
                options = plistlib.loads(text.encode())
                profiles = options.get("provisioningProfiles", {}) if isinstance(options, dict) else {}
            except (ValueError, plistlib.InvalidFileException, ExpatError):
                continue
            if isinstance(profiles, dict):
                labels.update(name for name in profiles.values()
                              if isinstance(name, str) and name.strip() and marker not in name)
    return labels


@lru_cache(maxsize=1)
def public_profile_labels():
    """Exact generic labels already published as defaults or deployment fixture data (#1245)."""
    source_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    sources = (("scripts/persona_config.py", "provisioning_profiles"),
               ("scripts/test/fixtures/deployment/persona_config.py.fixture", "export_options"))
    labels = set()
    for path, function in sources:
        try:
            source = subprocess.run(["git", "-C", source_root, "show", "origin/main:" + path],
                                    capture_output=True, encoding="utf-8", timeout=10)
        except (OSError, subprocess.TimeoutExpired):
            continue
        if source.returncode == 0:
            labels.update(profile_labels(source.stdout, function))
        # No published definition means no waiver; adding a private label in this PR cannot approve itself.
    return frozenset(labels)


def config_values():
    """The config's values, each with the key paths it is held under, and the subset that is published on purpose
    (PUBLIC_KEYS)."""
    out, public = {}, set()
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(HOME, ".config")
    # Scan both profiles, even when only one is selected for deployment.
    paths = {os.path.join(base, brand, "config.json") for brand in ("persona", "jarvis")}
    paths.update(os.path.expanduser(os.environ[key]) for key in CONFIG_ENV if os.environ.get(key))
    defaults = example_values()
    for path in paths:
        # The runtime's hub.json contains credentials. A build config override
        # or symlink must never make the repository scanner open that file.
        if any(os.path.normcase(os.path.basename(p)) == "hub.json" for p in (path, os.path.realpath(path))):
            continue
        try:
            with open(path, encoding="utf-8") as source:
                cfg = json.load(source)
        except (OSError, ValueError):
            continue
        for key_path, o in strings(cfg):
            key = key_path[-1] if key_path else ""
            if key in ("os", "simulator") or o in defaults or standard_app(key, o):
                continue
            if len(key_path) == 3 and key_path[:2] == ("app_store", "provisioning_profiles") and o in public_profile_labels():
                continue  # Only this config source is generic; another key or an explicit private word still wins.
            if key == "url" or key.endswith("_url"):
                o = url_term(o)
                if not o:
                    continue
            elif key.endswith("path"):
                o = o.replace(HOME, "~")
            out.setdefault(o, set()).add(key_path)
            if key in PUBLIC_KEYS:
                public.add(o)
    return out, public


# A token that looks like somebody's value: a long id mixing letters and digits (key ids, team ids, hostnames like
# n12-345), a run of six or more digits (app ids), or a host under a real TLD. Repo paths, commands and config keys
# (`docs/operations/config.md`, `python3 scripts/x.py`, `google.proxy`) have none.
ID_LIKE = re.compile(r"(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{8,}|\d{6,}")


def private_looking(span):
    if ID_LIKE.search(span) or "@" in span or IPV4.search(span):
        return True
    for host in re.findall(r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", span):
        if host.rsplit(".", 1)[-1].lower() in REAL_TLDS and not host.lower().endswith((".md", ".py", ".sh", ".json")):
            return True
    return False


# What a `!word` line in private-words.txt can take back: a config value that is an ordinary word (a machine id named
# after a room) matches every variable, comment and environment variable of that name. Only ASCII letters: a host with
# a domain, an address, an email, a path or an id is never taken back. The waiver is by value, under every key that
# holds it (an ssh alias or URL host spelled like the machine id goes with it).
WAIVABLE = re.compile(r"[A-Za-z]+")
# A `!=<address>` line: this exact address is public and may author commits (identity_addresses), although a private
# word is part of its local part or its domain is not a public mail provider. There is no line for a whole domain: a
# domain's next address may be private. It takes nothing back from file contents or messages.
IDENTITY_ADDRESS = re.compile(r"=\s*([^\s@<>]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)")
# How a hit names a config key. Schema keys are snake_case words; any other key (provisioning_profiles is keyed by
# bundle ids), or one that is itself a private value, shows as `*`: the report never carries a value.
KEY_NAME = re.compile(r"[a-z][a-z0-9_]*")

# App identifiers (#9461): a config value held only under one of these keys (app.bundle_id,
# app.watch_widget_bundle_id, android.application_id, app.app_group, …) and shaped like a reverse-DNS id. Everything
# the apps derive from one adds dot-separated parts (group.<id>, <id>.watchkitapp.widgets, <TEAM ID>.<id>), so it is
# matched as a whole identifier: not continued by a letter, digit, `_` or `-`. A substring match also flagged another
# identifier that only starts the same way, a public default committed on purpose, failing every whole-repo scan.
APP_ID_KEY = re.compile(r"(?:[a-z0-9_]*_)?(?:bundle_id|application_id|app_group)")
REVERSE_DNS = re.compile(r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")


class AppIdentifier(str):
    """A private value problems() matches as a whole identifier (APP_ID_KEY); otherwise the plain value."""


def word_list():
    """The listed words, each with the file that lists it, and the config values `!word` lines take back (lowercase)."""
    out, waived = {}, set()
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(HOME, ".config")
    for brand in ("persona", "jarvis"):
        name = os.path.join(brand, "private-words.txt")
        try:
            with open(os.path.join(base, name), encoding="utf-8") as source:
                for n, line in enumerate(source, 1):
                    line = line.strip()
                    if not line or line.startswith("#"):
                        continue
                    if line.startswith("!"):
                        word = line[1:].strip()
                        if WAIVABLE.fullmatch(word):
                            waived.add(word.lower())
                            continue
                        if IDENTITY_ADDRESS.fullmatch(word):
                            continue
                        # The line number only: the value may be private.
                        print("privacy_check: %s:%d: a `!` line only takes back a config value made of ASCII letters, "
                              "or accepts one commit identity (!=<address>); searched as written instead" % (name, n), file=sys.stderr)
                    out.setdefault(line, set()).add("private-words.txt")
        except OSError:
            pass
    local = os.path.join(ROOT, "CLAUDE.local.md")
    if os.path.exists(local):
        for span in re.findall(r"`([^`\n]{4,})`", open(local, encoding="utf-8").read()):
            if private_looking(span):  # hosts, addresses, accounts, ids; not prose, repo paths or commands
                out.setdefault(span.strip(), set()).add("CLAUDE.local.md")
    return out, waived


def identity_addresses():
    """The addresses `!=<address>` lines of private-words.txt accept as commit identities (lowercase)."""
    out = set()
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(HOME, ".config")
    for brand in ("persona", "jarvis"):
        try:
            with open(os.path.join(base, brand, "private-words.txt"), encoding="utf-8") as source:
                found = (IDENTITY_ADDRESS.fullmatch(line.strip()[1:].strip()) for line in source
                         if line.strip().startswith("!"))
                out.update(m.group(1).lower() for m in found if m)
        except OSError:
            pass
    return out


def loopback(value):
    """127.0.0.0/8, ::1 and localhost are every machine's own address, not anybody's private value: bare, as host:port
    or [IPv6]:port, or as a URL's host (http://127.0.0.1:18660/x)."""
    value = value.strip()
    try:
        return ipaddress.ip_address(value.strip("[]")).is_loopback
    except ValueError:
        pass
    try:
        parts = urlsplit(value if "://" in value else "//" + value)
        parts.port  # raises ValueError on a port that is not a number in range
    except ValueError:
        return False
    host = parts.hostname or ""
    if parts.username is not None or not host:
        return False
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


# Example domains (RFC 2606, RFC 6761): every host under example.com, .net or .org, and under the example, test,
# invalid and localhost TLDs.
RESERVED_DOMAINS = ("example.com", "example.net", "example.org")
RESERVED_TLDS = {"example", "test", "invalid", "localhost"}
# Published by the installer and operational docs, so it is not an operator-private value (#18376).
SERVICE_ACCOUNT_HOMES = frozenset({"persona"})
# "runner" is the fixed account on every GitHub-hosted runner. Third-party prebuilt frameworks
# embed its public CI build paths (Sentry 9.37.1's /Users/runner/work/sentry-cocoa/...), which
# made the iOS bundle gate report a 13-char "private value" (/Users/runner) on a public
# dependency (#36079). It is only treated as a shared CI account while a CI harness is active, so
# a developer machine whose account happens to be named "runner" keeps the home-path check.
CI_RUNNER_HOMES = frozenset({"runner"})


def public_home_user(user):
    """A home account name that cannot identify one operator: shipped service accounts and the
    shared CI runner account (only inside a CI harness)."""
    if user in SERVICE_ACCOUNT_HOMES:
        return True
    if user in CI_RUNNER_HOMES and os.environ.get("GITHUB_ACTIONS") == "true":
        return True
    return False


def reserved(value):
    """A host under an example domain names nobody: a config that holds one as a placeholder must not make every
    me@example.com private. Bare, as host:port or as a URL's host (https://relay.example.com:443/x), not with a user."""
    value = value.strip()
    try:
        parts = urlsplit(value if "://" in value else "//" + value)
        parts.port  # raises ValueError on a port that is not a number in range
    except ValueError:
        return False
    host = parts.hostname or ""
    if parts.username is not None or not host:
        return False
    labels = host.split(".")
    if labels[-1] in RESERVED_TLDS and len(labels) >= 3 and labels[0] in REAL_TLDS:
        # A reverse-DNS id (a bundle id, com.<owner>.persona.test) is not a host: it names the domain it reverses.
        labels.reverse()
        host = ".".join(labels)
    return labels[-1] in RESERVED_TLDS or any(host == d or host.endswith("." + d) for d in RESERVED_DOMAINS)


def term_sources():
    """Words to look for, longest first, each with where it comes from ("config machines.id", "private-words.txt",
    "CLAUDE.local.md", "the home directory"); those of them allowed in PUBLIC_DIRS; and those a `!word` line could
    take back (config values of ASCII letters that no file lists plainly)."""
    config, public = config_values()
    listed, waived = word_list()
    plain = {v.lower() for v in listed}
    private = {v.lower() for v in config} | plain

    def label(path):
        return "config " + ".".join(k if KEY_NAME.fullmatch(k) and k not in private else "*" for k in path)

    found = {v: {label(p) for p in paths} for v, paths in config.items() if v.lower() not in waived}
    waivable = {v for v in found if WAIVABLE.fullmatch(v) and v.lower() not in plain}
    for v, files in listed.items():
        found.setdefault(v, set()).update(files)
    found = {v: where for v, where in found.items()
             if len(v) >= 4 and v.lower() not in IGNORE and not loopback(v) and not reserved(v)}
    # held only under app-identifier keys and not also listed plainly: matched as a whole identifier (#9461)
    app_ids = {v for v, paths in config.items()
               if v in found and v.lower() not in plain and REVERSE_DNS.fullmatch(v)
               and all(path and APP_ID_KEY.fullmatch(path[-1]) for path in paths)}
    found = {(AppIdentifier(v) if v in app_ids else v): where for v, where in found.items()}
    user = os.path.basename(HOME)
    if len(user) >= 3 and not public_home_user(user):
        for v in ("/Users/" + user, "/home/" + user):
            found.setdefault(v, set()).add("the home directory")
    return {v: sorted(found[v]) for v in sorted(found, key=len, reverse=True)}, public, waivable


# Exact governance references, not a global waiver for an administrator's coincident private first name (#2568).
# A changed line cannot approve itself: both the owner and each rendered line must already exist on origin/main.
PUBLIC_ADMIN_LINES = {
    ".github/CODEOWNERS": ("/docs/SUPER_RULES.md @{login}",),
    "CLAUDE.md": ("GitHub issue and explicit approval from administrator `{login}` in that issue before editing or opening a PR.",),
    "docs/README.md": ("file require explicit approval from administrator `{login}` in a GitHub issue before editing or opening a linked PR.",),
    "docs/SUPER_RULES.md": (
        "   Wait for administrator `{login}` to explicitly approve the proposed change in that issue. Only after that approval",
        "   open the issue and wait for `{login}`'s explicit approval before proceeding.",
    ),
}
PUBLIC_ADMIN_SOURCES = frozenset({"config app_store.external.review.first_name", "config app_store.testers.first_name"})


def regular_governance_files(head=None):
    """A symlink's target is not governance prose, even if its text equals an approved reference."""
    args = ["ls-tree", "-z", head] if head else ["ls-files", "--stage", "-z"]
    records = subprocess.run(["git", "-C", ROOT, *args, "--", *PUBLIC_ADMIN_LINES],
                             capture_output=True, check=True, timeout=10, env=git_env()).stdout.split(b"\0")
    return {record.split(b"\t", 1)[1].decode("utf-8") for record in records
            if b"\t" in record and record.split(b" ", 1)[0] in (b"100644", b"100755")}


PUBLIC_ADMIN_OWNER = re.compile(r"/docs/SUPER_RULES\.md @([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)")


def public_admin_lines():
    """Exact published references by path; missing/unreadable evidence grants no exception."""
    try:
        base = subprocess.run(["git", "-C", ROOT, "rev-parse", "--verify", "origin/main^{commit}"],
                              capture_output=True, check=True, encoding="utf-8", timeout=10, env=git_env()).stdout.strip()
        regular = regular_governance_files(base)
        published = git_file_data(list(regular), base + ":")
        # The reference line sits among .github/CODEOWNERS's generated owner block, so only a whole line is
        # one; an unmatched line (two owners, trailing text) and two different owners both grant nothing.
        logins = {owner.group(1)
                  for line in published.get(".github/CODEOWNERS", b"").decode("utf-8").splitlines()
                  for owner in (PUBLIC_ADMIN_OWNER.fullmatch(line),) if owner}
        if len(logins) != 1:
            return {}
        login = logins.pop()
        return {path: {line: login for template in templates
                       for line in (template.format(login=login),)
                       if line in published.get(path, b"").decode("utf-8").splitlines()}
                for path, templates in PUBLIC_ADMIN_LINES.items()}
    except (OSError, ValueError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
        return {}


def governance_words(path, line, words, sources, published):
    """Only the exact published login loses its first-name sources on an exact authorized line."""
    login = published.get(path, {}).get(line)
    if login is None:
        return words
    return [w for w in words if not (w == login and sources.get(w)
                                    and set(sources[w]) <= PUBLIC_ADMIN_SOURCES)]


def terms():
    """Words to look for, longest first, and those of them allowed in PUBLIC_DIRS."""
    found, public, _ = term_sources()
    return list(found), public


def module_paths():
    """The repo's own Go module paths (github.com/<owner>/...): every import carries them."""
    out = []
    for f in git("ls-files", "-z", "--", "*go.mod").decode().split("\0"):
        if f:
            with open(os.path.join(ROOT, f), encoding="utf-8") as source:
                m = re.search(r"^module\s+(\S+)", source.read(), re.M)
            if m:
                out.append("/".join(m.group(1).split("/")[0:3]))
    # Many modules share a prefix, and re retries every repeated branch at each position. Keep the first-seen order:
    # the first branch that matches wins.
    return re.compile("|".join(map(re.escape, dict.fromkeys(out))), re.I) if out else None


def _module_literals(modules):
    """Lowercased literal branches of a module_paths() regex for fast substring prefiltering."""
    if not modules:
        return (), None
    raw = []
    for part in modules.pattern.split("|"):
        # Unescape re.escape() backslashes for literal substring checks.
        raw.append(re.sub(r"\\(.)", r"\1", part).lower())
    return tuple(dict.fromkeys(raw)), re.compile(modules.pattern.lower())


def _strip_modules(text, low, modules, mod_lits, mod_lower_re, special):
    """Remove Go module paths from text with the exact same spans as modules.sub('', text)."""
    if not modules:
        return text, low, special
    if special:
        new_text = modules.sub("", text)
        if new_text is text:
            return text, low, special
        new_low = new_text.lower()
        new_special = len(new_low) != len(new_text) or any(c in new_text for c in CASE_FOLD_ONLY)
        return new_text, new_low, new_special
    if not any(lit in low for lit in mod_lits):
        return text, low, False
    parts = []
    pos = 0
    for m in mod_lower_re.finditer(low):
        parts.append(text[pos:m.start()])
        pos = m.end()
    if pos == 0:
        return text, low, False
    parts.append(text[pos:])
    new_text = "".join(parts)
    return new_text, new_text.lower(), False


# Not part of a longer dotted run of digits (a version, an OID): a digit, or a dot with a digit past it, on either side.
# A dot alone is punctuation, the end of a sentence or an ellipsis, and does not hide the address (#3924).
IPV4 = re.compile(r"(?<!\d)(?<!\d\.)(\d{1,3}(?:\.\d{1,3}){3})(?!\d|\.\d)")
# Documentation ranges (RFC 5737): what redacted fixtures and docs use for addresses. Also the IETF protocol
# assignments block (RFC 6890): Python counts it private, but it is nobody's intranet (bundled SDKs list 192.0.0.192
# as a cloud metadata address).
DOC_NETS = [ipaddress.ip_network(n) for n in ("192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", "192.0.0.0/24")]
# The cloud instance metadata endpoint (AWS, GCE, Azure and the other major clouds all use 169.254.169.254):
# a well-known service endpoint that SSRF/DoH refusal tests spell literally, not a host on anybody's intranet.
# Python counts the whole link-local block private, so exempt only this exact /32; every other
# link-local address keeps flagging.
METADATA_IPS = [ipaddress.ip_address("169.254.169.254")]
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})")
EMAIL_DOMAIN_AFTER_AT = re.compile(r"([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})")
EMAIL_LOCAL_CHARS = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._%+-")
# What every IPV4 and EMAIL match holds. Both patterns try every start position (EMAIL backtracks at each word start);
# problems() runs them only on a line that has the hint, which a quick scan finds.
IPV4_HINT = re.compile(r"\d\.\d")
EMAIL_HINT = re.compile(r"[A-Za-z0-9._%+-]@[A-Za-z0-9-]")
# Placeholders (example domains, public mail providers, noreply) are fine; so are made-up TLDs (the fixture redactor
# scrambles domains): only addresses at a real-looking domain of somebody's are flagged.
OK_EMAIL_DOMAINS = re.compile(r"(^|\.)(example(\.(com|org|net))?|test|invalid|localhost|users\.noreply\.github\.com|anthropic\.com|"
                              r"apple\.com|gmail\.com|googlemail\.com|outlook\.com|hotmail\.com|icloud\.com|yahoo\.com|"
                              r"qq\.com|163\.com|126\.com|foxmail\.com|yeah\.net|188\.com|"
                              r"substack\.com|beehiiv\.com|"  # newsletter platforms (kb tests that their senders are not people)
                              r"b\.com)$")  # a@b.com: the placeholder in the Lark extension's skill (assistantskills/)
# A Sentry-style DSN: a URL whose user part is a 32-hex public key (and an optional 32-hex secret). A DSN lets anyone
# send to that project, so one never goes in the repository, whatever its host; the operator configures it on their own
# hub. Placeholders spell the key with non-hex letters (https://<key>@<host>/<project>).
DSN = re.compile(r"\b[A-Za-z][A-Za-z0-9+.-]*://[0-9A-Fa-f]{32}(?::[0-9A-Fa-f]{32})?@[^\s/\"'<>]+")
DSN_AFTER_SCHEME = re.compile(r"[0-9A-Fa-f]{32}(?::[0-9A-Fa-f]{32})?@[^\s/\"'<>]+")
DSN_SCHEME_CHARS = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+.-")
DSN_SCHEME_START = frozenset("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz")
WORD_CHAR = re.compile(r"\w")
DSN_KIND = "DSN-shaped value (a 32-hex key in a URL's user part); use a placeholder such as https://<key>@<host>/<project>"
REAL_TLDS = {"com", "net", "org", "io", "cn", "dev", "app", "ai", "co", "me", "cc", "info", "so", "xyz", "top", "edu",
             "gov", "uk", "jp", "us", "de", "fr", "hk", "tw", "sg", "in", "ru", "kr", "tech", "cloud", "site", "work", "biz"}
# The public site (site/) shows a contact address on purpose: the OAuth consent screen requires one.
PUBLIC_DIRS = ("site/",)
# The site's own address is also quoted by the public install and getting-started entry points. Keep its configured
# value out of the private-word set in exactly these files; other config values and addresses remain private.
PUBLIC_SITE_DOCS = {"README.md", "README.zh-CN.md", "docs/operations/getting-started.md"}
# Top-level marketplace extensions (migrated from nwverse/persona-extensions) may carry vendor/service names
# (BANNED_NAMES), RFC 1918 fixture addresses (cloud-hosts, adb) and third-party identifiers (WhatsApp JIDs, mail
# fixtures). Personal config values, private words, DSNs and npm lockfile sources remain strictly checked.
EXTENSION_DIRS = ("extensions/",)
EXTENSION_COMMIT_PATHS = (
    "extensions/", "pluginkit/", "tools/", "catalog/",
    "scripts/extensions/", "schema/extension/author.schema.json",
)

# Names that are never in the repository, in any spelling (#4967): vendors and internal repositories Persona only
# reaches through extensions, which bring their own names. Case-insensitive, with a hyphen, underscore, space or
# nothing between the parts; checked in contents, paths and commit messages on every machine, CI included, with no
# private configuration needed. This file is the only place they are spelled, as patterns.
BANNED_NAMES = re.compile(r"aster[-_ ]?gate|open[-_ ]?lark|open[-_ ]?wechat|extensions[-_ ]?internal|corp[-_ ]?link",
                          re.IGNORECASE)
# The same pattern without IGNORECASE, run on the lowercased line problems() already has: about twice as fast. It finds
# the same spans when lowering kept every character in place (same length) and the line holds neither of the two
# characters IGNORECASE also takes for a pattern letter but lower() leaves alone (dotless i, long s); otherwise
# problems() falls back to BANNED_NAMES.
BANNED_NAMES_LOWER = re.compile(BANNED_NAMES.pattern)
# Mandatory literal substring in each branch of BANNED_NAMES (lowercased); used as a fast prefilter before regex search.
BANNED_NAME_HINTS = ("aster", "lark", "wechat", "extensions", "corp")
CASE_FOLD_ONLY = ("\u0131", "\u017f")


def _fast_dsn_spans(text):
    """Exact same non-overlapping spans as [m.span() for m in DSN.finditer(text)], anchored on '://'."""
    spans = []
    pos = 0
    while True:
        idx = text.find("://", pos)
        if idx < 0:
            return spans
        m = DSN_AFTER_SCHEME.match(text, idx + 3)
        if m and idx > 0:
            walk = idx
            while walk > 0 and text[walk - 1] in DSN_SCHEME_CHARS:
                walk -= 1
            start = -1
            for s in range(walk, idx):
                if text[s] in DSN_SCHEME_START and (s == 0 or not WORD_CHAR.match(text[s - 1])):
                    start = s
                    break
            if start >= 0:
                spans.append((start, m.end()))
                pos = m.end()
                continue
        pos = idx + 3


def _fast_email_matches(text):
    """Exact same (start, end, full, domain) tuples as EMAIL.finditer(text), anchored on '@'."""
    pos = 0
    while True:
        idx = text.find("@", pos)
        if idx < 0:
            return
        if idx > 0 and text[idx - 1] in EMAIL_LOCAL_CHARS:
            m = EMAIL_DOMAIN_AFTER_AT.match(text, idx + 1)
            if m:
                start = idx - 1
                while start > 0 and text[start - 1] in EMAIL_LOCAL_CHARS:
                    start -= 1
                end = m.end()
                yield start, end, text[start:end], m.group(1)
                pos = end
                continue
        pos = idx + 1


@lru_cache(maxsize=2048)
def _word_matcher(w):
    """Precompile the word matcher for one configured private term."""
    low = w.lower()
    if isinstance(w, AppIdentifier):
        return ("regex", low, re.compile(r"(?<![a-z0-9_-])" + re.escape(low) + r"(?![a-z0-9_-])"))
    if len(w) < 6 and w.isalnum():
        return ("regex", low, re.compile(r"(?<![a-z0-9])" + re.escape(low) + r"(?![a-z0-9])"))
    return ("plain", low, None)


CAMEL_JOIN = re.compile(r"[a-z][A-Z]")


def only_in_camel_joins(text, w):
    """Whether every place a word of one case run (no lowercase → uppercase step of its own) shows up in `text` has such
    a step inside it: two ordinary words joined into an identifier ("fooBar"), which happened to spell a listed word and
    flagged a design token (#3819). A word written with the step ("FooBar") is matched as before, camel-cased too."""
    if not w.isalpha() or CAMEL_JOIN.search(w):
        return False
    hits = [m.group(0) for m in re.finditer(re.escape(w), text, re.I)]
    return bool(hits) and all(CAMEL_JOIN.search(h) for h in hits)


@lru_cache(maxsize=1024)  # asked once per scanned line, always about the file being scanned
def is_test_or_doc_path(path):
    """Return True for test fixtures, unit test files, and docs where synthetic RFC1918 IPs
    or mock example emails are routine placeholders rather than production leaks."""
    norm = path.replace("\\", "/")
    base = os.path.basename(norm)
    if norm.startswith("docs/") or "/docs/" in norm or "/testdata/" in norm or norm.startswith("testdata/"):
        return True
    stem, _ = os.path.splitext(base)
    return stem.startswith("test_") or stem.endswith("_test") or stem.endswith(".test") or ".test." in base


def problems_for_path(path, text, words, emails=True, allow_metadata=False, *, banned_names=True, private_ips=True):
    norm = path.replace("\\", "/")
    exempt_examples = is_test_or_doc_path(norm)
    return problems(
        text,
        words,
        emails=emails and not exempt_examples,
        allow_metadata=allow_metadata,
        banned_names=banned_names,
        private_ips=private_ips and not exempt_examples,
    )


def problems(text, words, emails=True, allow_metadata=False, *, banned_names=True, private_ips=True):
    # allow_metadata is opted into by the repository scanner only. problems() is also shared by the release
    # bundle scanner (scripts/release/check_bundle_privacy.py), which keeps its own context rules and must
    # stay fail-closed for a bare metadata address; the exemption must not leak into that caller (#36550).
    found = []
    low = text.lower()
    for w in words:
        kind, w_low, pattern = _word_matcher(w)
        if w_low not in low:
            continue
        if kind == "regex":
            if pattern.search(low):
                found.append(w)
        elif not only_in_camel_joins(text, w):
            found.append(w)
    if banned_names:
        if len(low) == len(text) and not any(c in text for c in CASE_FOLD_ONLY):
            if any(hint in low for hint in BANNED_NAME_HINTS):
                found += [text[m.start():m.end()] for m in BANNED_NAMES_LOWER.finditer(low)]
        else:
            found += [m.group(0) for m in BANNED_NAMES.finditer(text)]
    if private_ips and "." in text and IPV4_HINT.search(text):
        for m in IPV4.finditer(text):
            try:
                ip = ipaddress.ip_address(m.group(1))
            except ValueError:
                continue
            metadata_ok = allow_metadata and ip in METADATA_IPS
            if (ip.is_private and not ip.is_loopback and not ip.is_unspecified
                    and not any(ip in n for n in DOC_NETS) and not metadata_ok):
                found.append(m.group(1))
    dsns = _fast_dsn_spans(text) if "://" in text and "@" in text else []
    if dsns:
        found += [text[a:b] for a, b in dsns]
    if emails and "@" in text:
        for start, _end, full, raw_domain in _fast_email_matches(text):
            if dsns and any(a <= start < b for a, b in dsns):
                continue  # the DSN's key@host: reported once, as a DSN
            domain = raw_domain.lower()
            if not OK_EMAIL_DOMAINS.search(domain) and domain.rsplit(".", 1)[-1] in REAL_TLDS:
                found.append(full)
    return found


def private_kind(value, sources=None):
    """What a hit is, never the value itself, and where the value comes from when it is a searched word (`sources`,
    from term_sources): the operator tells a false positive from a leak by it (#1065)."""
    if BANNED_NAMES.fullmatch(value):
        return "banned name (a vendor or internal repository; use the extension's own wording, #4967)"
    if DSN.fullmatch(value):
        return DSN_KIND
    kind = "private IP" if IPV4.fullmatch(value) else "email" if "@" in value else "private value (%d chars)" % len(value)
    where = (sources or {}).get(value)
    return kind + " from " + ", ".join(where) if where else kind


NPM_LOCK_FILES = {"package-lock.json", "npm-shrinkwrap.json"}
NPM_REGISTRY_HOST = "registry.npmjs.org"
INVALID_NPM_LOCK = "invalid npm lockfile"


def npm_source_allowed(source, link=False):
    if not isinstance(source, str) or not source or any(ord(c) < 32 or ord(c) == 127 or c == "\\" for c in source):
        return False
    try:
        url = urlsplit(source)
        if url.query or url.fragment or url.username is not None or url.password is not None:
            return False
        if url.scheme == "https":
            return url.hostname == NPM_REGISTRY_HOST and url.port in (None, 443)
        if url.scheme != "file" and not (link and not url.scheme):
            return False
        path = unquote(url.path)
        return (not url.netloc and bool(path) and not path.startswith("/")
                and not any(ord(c) < 32 or ord(c) == 127 or c in "\\:%?#" for c in path))
    except ValueError:
        return False


def unique_json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def npm_resolutions(node):
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "resolved":
                yield value, node.get("link") is True
            yield from npm_resolutions(value)
    elif isinstance(node, list):
        for value in node:
            yield from npm_resolutions(value)


def json_field_lines(text, key):
    decoder = json.JSONDecoder()
    cursor = 0
    while True:
        start = text.find('"', cursor)
        if start < 0:
            return
        value, cursor = decoder.raw_decode(text, start)
        colon = cursor
        while colon < len(text) and text[colon].isspace():
            colon += 1
        if value == key and colon < len(text) and text[colon] == ":":
            yield text.count("\n", 0, start) + 1


def invalid_json_constant(value):
    raise ValueError("invalid JSON constant")


def npm_lock_problems(text):
    try:
        lock = json.loads(text, object_pairs_hook=unique_json_object, parse_constant=invalid_json_constant)
    except (ValueError, RecursionError):
        return [(1, INVALID_NPM_LOCK)]
    if not isinstance(lock, dict):
        return [(1, INVALID_NPM_LOCK)]
    try:
        found = []
        for line, (source, link) in zip(json_field_lines(text, "resolved"), npm_resolutions(lock)):
            if not isinstance(source, str):
                found.append((line, "invalid npm resolved field"))
            elif not npm_source_allowed(source, link):
                found.append((line, "unapproved npm source"))
        return found
    except (ValueError, RecursionError):
        return [(1, INVALID_NPM_LOCK)]


def git_env():
    """Git reads the objects a push sends: neither a replacement ref nor a graft stands in for one of them."""
    return {**os.environ, "GIT_NO_REPLACE_OBJECTS": "1", "GIT_GRAFT_FILE": os.path.join(os.devnull, "none")}


def git(*args):
    return subprocess.run(["git", "-C", ROOT, *args], capture_output=True, check=True, env=git_env()).stdout


# Git's exit status for an option it does not know (parse-options' usage error).
GIT_USAGE_ERROR = 129


def git_batch(names, prefix):
    """`git cat-file --batch` output for prefix + each name, in order (no name holds a line break). Requests are
    NUL-separated with -z; Git before 2.36 has no -z for cat-file and refuses it as an unknown option (#3224), so
    they then go one per line, which reads the same objects."""
    for z in (True, False):
        end = b"\0" if z else b"\n"
        requests = b"".join((prefix + name).encode() + end for name in names)
        # Spool requests in a seekable temp file so large batches (>64 KB) + large blobs cannot deadlock on pipes.
        with tempfile.TemporaryFile() as tf:
            tf.write(requests)
            tf.seek(0)
            try:
                return subprocess.run(["git", "-C", ROOT, "cat-file", "--batch", *(["-z"] if z else [])],
                                      stdin=tf, capture_output=True, check=True, timeout=120, env=git_env()).stdout
            except subprocess.CalledProcessError as e:
                if not z or e.returncode != GIT_USAGE_ERROR:
                    raise


def git_file_data(files, prefix):
    """Read the same index/commit blobs as git show, using one bounded Git process."""
    safe = [name for name in files if "\n" not in name and "\r" not in name]
    data = {}
    fallback = [name for name in files if "\n" in name or "\r" in name]
    if safe:
        stream = io.BytesIO(git_batch(safe, prefix))
        for name in safe:
            header = stream.readline()
            if header.endswith(b" missing\n"):
                continue
            fields = header.split()
            if len(fields) != 3:
                raise ValueError("invalid Git batch header")
            size = int(fields[2])
            payload = stream.read(size)
            if size < 0 or len(payload) != size or stream.read(1) != b"\n":
                raise ValueError("truncated Git batch object")
            if fields[1] == b"blob":
                data[name] = payload
            else:
                # Preserve git show's rendering of gitlinks/other non-blob entries.
                fallback.append(name)
        if stream.read():
            raise ValueError("unexpected Git batch output")
    for name in fallback:
        try:
            data[name] = git("show", prefix + name)
        except subprocess.CalledProcessError:
            pass
    return data


def safe_public_path(value):
    if (not isinstance(value, str) or not value or "\\" in value or
            any(ord(char) < 32 or ord(char) == 127 for char in value)):
        return None
    path = PurePosixPath(value)
    if (str(path) != value or path.is_absolute() or
            any(part in ("", ".", "..") for part in path.parts)):
        return None
    return path


def inventory_notice_records(data, inventory_path):
    """Read only the pinned notice paths and hashes from the two exact SSH attribution inventories."""
    try:
        inventory = json.loads(data)
    except (UnicodeDecodeError, ValueError, TypeError, RecursionError):
        return None
    expected = {}
    if inventory_path == PUBLIC_ATTRIBUTION_INVENTORIES[0]:
        if not isinstance(inventory, list) or not inventory:
            return None
        entries = inventory
        for entry in entries:
            if not isinstance(entry, dict):
                return None
            name, version = entry.get("name"), entry.get("version")
            if (not isinstance(name, str) or not PUBLIC_CRATE_NAME.fullmatch(name) or
                    not isinstance(version, str) or not PUBLIC_CRATE_VERSION.fullmatch(version)):
                return None
            identity = name + "-" + version
            prefix = "licenses/" + identity + "/"
            notices = entry.get("notices")
            if not isinstance(notices, list) or not notices:
                return None
            for notice in notices:
                if not isinstance(notice, dict):
                    return None
                raw_path, digest = notice.get("path"), notice.get("sha256")
                relative = safe_public_path(raw_path)
                if (relative is None or len(relative.parts) < 3 or relative.parts[0] != "licenses" or
                        relative.parts[1] != identity or not raw_path.startswith(prefix) or
                        not isinstance(digest, str) or not SHA256.fullmatch(digest)):
                    return None
                path = "harmony/native/ssh/" + raw_path
                if path in expected:
                    return None
                expected[path] = digest
    elif inventory_path == PUBLIC_ATTRIBUTION_INVENTORIES[1]:
        if (not isinstance(inventory, dict) or type(inventory.get("schema_version")) is not int or
                inventory.get("schema_version") != 1 or not isinstance(inventory.get("items"), list) or
                not inventory["items"]):
            return None
        for entry in inventory["items"]:
            if not isinstance(entry, dict) or not isinstance(entry.get("notices"), list) or not entry["notices"]:
                return None
            for notice in entry["notices"]:
                if not isinstance(notice, dict):
                    return None
                raw_path, digest = notice.get("path"), notice.get("sha256")
                relative = safe_public_path(raw_path)
                if (relative is None or len(relative.parts) < 3 or
                        relative.parts[:2] != ("licenses", "sdk-runtime") or
                        not isinstance(digest, str) or not SHA256.fullmatch(digest)):
                    return None
                path = "harmony/native/ssh/" + raw_path
                if path in expected:
                    return None
                expected[path] = digest
    else:
        return None
    return expected or None


def public_attribution_records(manifest_data, support_data):
    """Validate the fixed public bundle and return only its exact, inventory-backed files."""
    try:
        manifest = json.loads(manifest_data)
    except (UnicodeDecodeError, ValueError, TypeError, RecursionError):
        return {}
    if (not isinstance(manifest, dict) or type(manifest.get("schema_version")) is not int or
            manifest.get("schema_version") != 1 or
            set(manifest) != {"schema_version", "inventories", "notices", "generated_html"}):
        return {}

    inventory_records = manifest.get("inventories")
    if not isinstance(inventory_records, list) or len(inventory_records) != len(PUBLIC_ATTRIBUTION_INVENTORIES):
        return {}
    inventory_hashes = {}
    for record in inventory_records:
        if not isinstance(record, dict) or set(record) != {"path", "sha256"}:
            return {}
        path, digest = record.get("path"), record.get("sha256")
        if path not in PUBLIC_ATTRIBUTION_INVENTORIES or not isinstance(digest, str) or not SHA256.fullmatch(digest):
            return {}
        if path in inventory_hashes:
            return {}
        data = support_data.get(path)
        if not isinstance(data, bytes) or hashlib.sha256(data).hexdigest() != digest:
            return {}
        inventory_hashes[path] = digest
    if set(inventory_hashes) != set(PUBLIC_ATTRIBUTION_INVENTORIES):
        return {}

    html_record = manifest.get("generated_html")
    if not isinstance(html_record, dict) or set(html_record) != {"path", "sha256"}:
        return {}
    if html_record.get("path") != PUBLIC_ATTRIBUTION_HTML:
        return {}
    html_hash = html_record.get("sha256")
    html_data = support_data.get(PUBLIC_ATTRIBUTION_HTML)
    if (not isinstance(html_hash, str) or not SHA256.fullmatch(html_hash) or not isinstance(html_data, bytes) or
            hashlib.sha256(html_data).hexdigest() != html_hash):
        return {}

    expected_notices = {}
    for path in PUBLIC_ATTRIBUTION_INVENTORIES:
        expected = inventory_notice_records(support_data[path], path)
        if expected is None or expected_notices.keys() & expected.keys():
            return {}
        expected_notices.update(expected)
    manifest_notices = manifest.get("notices")
    if not isinstance(manifest_notices, list) or not manifest_notices:
        return {}
    noticed = {}
    paths = []
    for record in manifest_notices:
        if not isinstance(record, dict) or set(record) != {"path", "sha256"}:
            return {}
        path, digest = record.get("path"), record.get("sha256")
        relative = safe_public_path(path)
        if (relative is None or not path.startswith("harmony/native/ssh/licenses/") or
                path == PUBLIC_ATTRIBUTION_MANIFEST or not isinstance(digest, str) or not SHA256.fullmatch(digest) or
                path in noticed):
            return {}
        noticed[path] = digest
        paths.append(path)
    if paths != sorted(paths) or noticed != expected_notices:
        return {}

    return {**noticed, **inventory_hashes, PUBLIC_ATTRIBUTION_HTML: html_hash}


def repo_regular_file(path):
    """Whether a safe repository path is a regular, nonsymlink worktree file."""
    relative = safe_public_path(path)
    if relative is None:
        return False
    current = ROOT
    try:
        for part in relative.parts:
            current = os.path.join(current, part)
            mode = os.lstat(current).st_mode
            if stat.S_ISLNK(mode):
                return False
        return stat.S_ISREG(mode)
    except OSError:
        return False


def git_regular_files(files, prefix):
    """The regular-file paths in the same index or commit snapshot as a staged/range scan."""
    if not files:
        return set()
    if prefix == ":":
        output = git("ls-files", "--stage", "-z", "--", *files)
        groups = {}
        for record in output.split(b"\0"):
            if not record:
                continue
            header, separator, raw_path = record.partition(b"\t")
            fields = header.split()
            if not separator or len(fields) != 3:
                raise ValueError("invalid staged file mode output")
            name = raw_path.decode("utf-8")
            groups.setdefault(name, []).append((fields[0], fields[2]))
        return {name for name, entries in groups.items()
                if len(entries) == 1 and entries[0][0] in (b"100644", b"100755") and entries[0][1] == b"0"}
    if not prefix.endswith(":"):
        raise ValueError("invalid attribution snapshot")
    head = prefix[:-1]
    output = git("ls-tree", "-r", "-z", "--full-tree", head, "--", *files)
    regular = set()
    for record in output.split(b"\0"):
        if not record:
            continue
        header, separator, raw_path = record.partition(b"\t")
        fields = header.split()
        if not separator or len(fields) != 3:
            raise ValueError("invalid commit file mode output")
        if fields[0] in (b"100644", b"100755") and fields[1] == b"blob":
            regular.add(raw_path.decode("utf-8"))
    return regular


GIT_OID = re.compile(rb"[0-9a-f]{40}|[0-9a-f]{64}")
# Git's empty tree, by object id length (SHA-1, SHA-256): the base of a range whose two ends share no history.
EMPTY_TREE = {40: "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
              64: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321"}


def is_extension_commit_path(path):
    return any(path == p or (p.endswith("/") and path.startswith(p)) for p in EXTENSION_COMMIT_PATHS)


def range_commits(base, head):
    """Every commit in base..head (every one reachable from head when base is the empty tree), newest first."""
    commits = git("rev-list", head if base in EMPTY_TREE.values() else base + ".." + head).split()
    if not all(GIT_OID.fullmatch(commit) for commit in commits):
        raise ValueError("unexpected git rev-list output")
    return commits


def extension_only_commits(commits):
    """The commits whose touched paths are non-empty and lie strictly inside EXTENSION_COMMIT_PATHS.

    Uses `-m` so merge commits are checked against every parent and never treated as empty-path matches."""
    fields = raw_git("diff-tree", "--stdin", "-r", "-m", "--root", "--raw", "--no-abbrev", "--no-renames", "-z",
                     stdin=b"".join(c + b"\n" for c in commits)).split(b"\0")
    touched, commit, i = {}, None, 0
    while i < len(fields) - 1:
        if GIT_OID.fullmatch(fields[i]):
            commit, i = fields[i].decode(), i + 1
            continue
        if commit is None or not fields[i].startswith(b":"):
            raise ValueError("unexpected git diff-tree output")
        touched.setdefault(commit, set()).add(fields[i + 1].decode("utf-8", "replace"))
        i += 2
    return {oid for oid, paths in touched.items() if all(is_extension_commit_path(p) for p in paths)}


def message_texts(data):
    """The texts a raw commit object publishes beside its identities, as (what, text): its message, and in a merge of a
    signed tag that tag's message. A message that declares another encoding is also read in that encoding."""
    header, _, body = data.partition(b"\n\n")
    texts = [("message", body.decode("utf-8", "replace"))]
    kept, field, signature = [], b"", False
    for line in header.split(b"\n"):
        if not line.startswith(b" "):
            field = line.partition(b" ")[0]
        if field == b"encoding" and not line.startswith(b" "):
            try:
                read = body.decode(line.partition(b" ")[2].decode("ascii").strip(), "replace")
            except (LookupError, ValueError):
                read = texts[0][1]
            if read != texts[0][1]:
                texts.append(("message", read))
        # A signature is base64: a short word can turn up in it by chance.
        signature = field == b"mergetag" and (signature or line.startswith(b" -----BEGIN ")) and \
            not line.startswith(b" -----END ")
        kept.append(line[1:] if field == b"mergetag" and line.startswith(b" ") and not signature and
                    IDENTITY.fullmatch(line) is None else b"")
    if any(kept):
        texts.append(("merged tag", b"\n".join(kept).decode("utf-8", "replace")))
    return texts


def commit_messages(commits):
    """Yield (commit, what, text) for the message_texts of every commit."""
    for oid, data in raw_objects(commits, b"commit"):
        for what, text in message_texts(data):
            yield oid.decode(), what, text


def commit_range(spec):
    """<base>..<head>: the fork point of the two (what a branch adds on top of base), and head. Two ends that share no
    history (an orphan branch, a base left from a rewritten history) give the empty tree: all of head is scanned."""
    base, sep, head = spec.partition("..")
    if not sep or not base or not head or head.startswith("."):
        sys.exit("privacy_check: --range wants <base>..<head>")
    try:
        head = git("rev-parse", "--verify", head + "^{commit}").decode().strip()
        base = git("rev-parse", "--verify", base + "^{commit}").decode().strip()
    except subprocess.CalledProcessError:
        sys.exit("privacy_check: --range %s does not name two commits; scan did not complete" % spec)
    fork = subprocess.run(["git", "-C", ROOT, "merge-base", base, head], capture_output=True, env=git_env())
    if fork.returncode == 1 and not fork.stdout:  # no common ancestor
        return EMPTY_TREE[len(head)], head
    if fork.returncode:
        sys.exit("privacy_check: git merge-base failed; scan did not complete")
    return fork.stdout.decode().strip(), head


def merge_parents():
    """The parents of the merge commit being staged (HEAD, then every MERGE_HEAD line: more than one for an octopus
    merge), or None when no merge is in progress. A MERGE_HEAD that cannot be read ends the scan (fail closed)."""
    try:
        where = subprocess.run(["git", "-C", ROOT, "rev-parse", "--git-path", "MERGE_HEAD"], capture_output=True,
                               check=True).stdout.decode().rstrip("\n")
        path = os.path.join(ROOT, where)
        if not os.path.lexists(path):
            return None
        with open(path, "rb") as source:
            heads = source.read().decode().split()
        if not heads or not all(GIT_OID.fullmatch(h.encode()) for h in heads):
            raise ValueError("invalid MERGE_HEAD")
        return [git("rev-parse", "--verify", "-q", name + "^{commit}").decode().strip() for name in ["HEAD"] + heads]
    except (OSError, UnicodeDecodeError, ValueError, subprocess.CalledProcessError):
        sys.exit("privacy_check: cannot read the merge in progress; scan did not complete")


HUNK = re.compile(rb"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", re.M)
BINARY_DIFF = re.compile(rb"^Binary files ", re.M)
GITLINK = b"160000"
# Each file compared with its old version is one git process, and a long range changes thousands of files.
DIFF_PROCESSES = 8


def parse_changes(fields):
    """The raw diff records as {path: (status, old mode, new mode, old blob, new blob)}."""
    changes, i = {}, 0
    while i < len(fields) - 1:
        header = fields[i].split(b" ")
        if len(header) != 5 or not header[0].startswith(b":"):
            raise ValueError("invalid git diff output")
        status = header[4][:1].decode()
        names = 2 if status in "RC" else 1
        path = fields[i + names].decode()
        if status in "ACMRT":
            changes[path] = (status, header[0][1:], header[1], header[2], header[3])
        i += names + 1
    return changes


def changes_from(parent, target=None):
    """{path: (status, old mode, new mode, old blob, new blob)} of every path changed from parent to the index
    (target None) or to commit target, as added, modified, renamed (git's default similarity) or type-changed: a
    renamed path keeps its old blob, so only what changed in it counts. Deleted and unmerged paths have nothing to
    scan."""
    if target is None:
        command = ["diff-index", "--cached", "-z", "-M", "--no-abbrev", parent]
    else:
        command = ["diff", "--raw", "-z", "-M", "--no-abbrev", parent, target]
    return parse_changes(git(*command).split(b"\0"))


def unstaged_changes():
    """The index-to-worktree raw diff. Its new blob is the all-zero id because Git has not written the worktree file."""
    return parse_changes(git("diff", "--raw", "-z", "-M", "--no-abbrev").split(b"\0"))


def hunk_added_lines(patch):
    """The new-side line numbers named by a -U0 patch's hunk headers."""
    return {n for start, count in HUNK.findall(patch)
            for n in range(int(start), int(start) + (1 if count == b"" else int(count)))}


def added_lines(old, new, *, whole_if_binary=False):
    """The 1-based line numbers of blob new that are not in blob old (git diff -U0, every file taken as text).
    whole_if_binary returns None when Git sees a binary side, so the caller scans the whole new content instead of
    trusting a text hunk for bytes that have no line structure."""
    force_text = [] if whole_if_binary else ["--text"]
    patch = git("diff", "-U0", *force_text, "--no-color", "--no-ext-diff", "--no-textconv", old.decode(), new.decode())
    if whole_if_binary and BINARY_DIFF.search(patch):
        return None
    return hunk_added_lines(patch)


def staged_head():
    """The HEAD commit of an ordinary staged commit, or an empty tree before the first commit: relative to that tree
    every staged path is an addition and must be scanned whole."""
    try:
        return git("rev-parse", "--verify", "HEAD^{commit}").decode().strip()
    except subprocess.CalledProcessError:
        empty = subprocess.run(["git", "-C", ROOT, "mktree"], input=b"", capture_output=True, check=True)
        return empty.stdout.decode().strip()


# What the remote is known to hold. A local main or master is no evidence: it can hold commits nobody pushed.
MAIN_REFS = ("refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master")


def is_ancestor(ancestor, descendant):
    result = subprocess.run(["git", "-C", ROOT, "merge-base", "--is-ancestor", ancestor, descendant],
                            capture_output=True, env=git_env())
    if result.returncode == 0:
        return True
    if result.returncode == 1:
        return False
    raise subprocess.CalledProcessError(result.returncode, result.args)


def main_ref_tips(head):
    """The remote main tips that do not already contain head. A tip containing head includes this very range,
    so ancestry through it cannot show which merge parent was the public main side (a direct topic-to-main merge
    would otherwise certify the newly merged topic)."""
    tips = set()
    for ref in MAIN_REFS:
        result = subprocess.run(["git", "-C", ROOT, "rev-parse", "--verify", "-q", ref + "^{commit}"],
                                capture_output=True, env=git_env())
        if result.returncode == 1:
            continue
        if result.returncode:
            raise subprocess.CalledProcessError(result.returncode, result.args)
        tip = result.stdout.decode("ascii").strip()
        if tip != head and not is_ancestor(head, tip):
            tips.add(tip)
    return tips


def public_main_parents(base, head):
    """Merge-commit parents in base..head that are already on a known public mainline. Comparing the range with
    them as additional references keeps lines that main recorded out of the branch's own additions, even when the
    supplied base ref is older than the merged main tip. Parent order is irrelevant: only ancestry on an independent
    main ref certifies a side, so a direct topic-to-main merge does not exclude the topic changes being pushed. The
    empty tree of unrelated histories is not a commit and has no merge history to read."""
    if base in EMPTY_TREE.values():
        return []
    output = git("rev-list", "--merges", "--parents", base + ".." + head)
    parents = set()
    for line in output.decode("ascii").splitlines():
        fields = line.split()
        if len(fields) < 3 or not all(GIT_OID.fullmatch(field.encode()) for field in fields):
            raise ValueError("unexpected git rev-list output")
        parents.update(fields[1:])
    if not parents:
        return []
    tips = main_ref_tips(head)
    return sorted(parent for parent in parents
                  if any(is_ancestor(parent, tip) for tip in tips))


def merge_new_lines(parents, target=None, *, whole_mode_changes=False, whole_binary=False):
    """{path: (lines, new path)} of what a commit adds: the files that differ from every parent in the index (target
    None) or at commit target, each with the line numbers that are new relative to every parent (the `++` lines of a
    combined diff; None: every line) and whether no parent has the path. A file staged as one parent recorded it is
    no change of this commit and absent, so a merge does not answer for what the merged branches already recorded
    (#27805). whole_mode_changes and whole_binary are the ordinary-commit and range fail-closed fallback for modes
    and binary sides; merge commits keep their original behavior."""
    changes = [changes_from(parent, target) for parent in parents]

    def added(path):
        lines = None
        for change in changes:
            status, old_mode, new_mode, old, new = change[path]
            if (status == "A" or GITLINK in (old_mode, new_mode) or not old.strip(b"0") or not new.strip(b"0") or
                    (whole_mode_changes and old_mode != new_mode)):
                continue  # no text to compare with in this parent: every line is new to it
            new_here = added_lines(old, new, whole_if_binary=whole_binary)
            if new_here is None:
                return None  # one parent's binary side makes every line new; no intersection can narrow that
            lines = new_here if lines is None else lines & new_here
        return lines

    found = {}
    # A path missing in one of the changes is that parent's version, staged as it was.
    paths = [path for path in changes[0] if all(path in change for change in changes[1:])]
    with concurrent.futures.ThreadPoolExecutor(DIFF_PROCESSES) as pool:
        for path, lines in zip(paths, pool.map(added, paths)):
            new_path = all(change[path][0] in "ACR" for change in changes)
            if lines is None or lines or new_path:
                found[path] = (lines, new_path)
    return found


def unstaged_new_lines():
    """{path: (lines, new path)} of tracked worktree edits relative to the index. Staged content is a separate scan:
    later unstaged edits can restore the worktree while the private line is still recorded in the index."""
    found = {}
    for path, (status, old_mode, new_mode, old, _new) in unstaged_changes().items():
        if status not in "ACMRT":
            continue
        if (status == "A" or GITLINK in (old_mode, new_mode) or not old.strip(b"0") or
                old_mode != new_mode):
            lines = None
        else:
            patch = git("diff", "-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--",
                        ":(literal)" + path)
            lines = None if BINARY_DIFF.search(patch) else hunk_added_lines(patch)
        new_path = status in "ACR"
        if lines is None or lines or new_path:
            found[path] = (lines, new_path)
    return found


def git_config(key):
    """The value Git uses for key ("" when unset)."""
    result = subprocess.run(["git", "-C", ROOT, "config", "--get", key], capture_output=True, encoding="utf-8")
    if result.returncode == 1:
        return ""
    result.check_returncode()
    return result.stdout.strip()


def comment_string():
    """The string git starts comment lines with, read from its config by git itself (core.commentChar or
    core.commentString, the one set last; `auto` gives `#`)."""
    commented = subprocess.run(["git", "-C", ROOT, "stripspace", "--comment-lines"], input="x\n", capture_output=True,
                               encoding="utf-8", check=True).stdout
    comment = commented.rpartition(" x\n")[0]
    if not comment:  # an empty prefix would skip every line
        sys.exit("privacy_check: cannot tell git's comment string")
    return comment


CUT_LINE = " ------------------------ >8 ------------------------"


def commit_msg_lines(path):
    """(line number, line) of the file `git commit` hands its commit-msg hook, for the lines the commit records.

    Git cleans the file up after the hook. When it opened an editor (otherwise it sets GIT_EDITOR=: for the hook), the
    default cleanup drops the comment lines (hints, branch, local paths) and everything from the scissors line down
    (the `commit -v` diff); a message from -m or -F keeps its lines that start with the comment string (Markdown
    headings) unless commit.cleanup is strip. Lines end at \n only, as in git. Not visible here: --cleanup and -v given
    to `git commit` (git ends a message at the scissors line only with -v, commit.verbose or cleanup scissors) and the
    character `auto` picks; pre-push's --range scan reads every line of what was recorded.
    """
    edited = os.environ.get("GIT_EDITOR") != ":"
    cleanup = git_config("commit.cleanup") or "default"
    strip = cleanup == "strip" or (cleanup == "default" and edited)
    comment = comment_string()
    text = open(path, encoding="utf-8", errors="replace", newline="").read()  # as --range decodes recorded messages
    for n, line in enumerate(text.split("\n"), 1):
        if edited and line == comment + CUT_LINE:
            break
        if not (strip and line.startswith(comment)):
            yield n, line


def option(name):
    """The argument after name on the command line (None without name); name as the last argument is an error."""
    if name not in sys.argv:
        return None
    if sys.argv.index(name) + 1 == len(sys.argv):
        sys.exit("privacy_check: %s wants a value" % name)
    return sys.argv[sys.argv.index(name) + 1]


_SCAN_CTX = None


def _file_has_candidate(text, low, special, allowed, *, emails, banned_names, private_ips):
    """Conservative whole-file prefilter: returns True whenever any line in text could trigger problems()."""
    if allowed:
        for w in allowed:
            _kind, w_low, _pattern = _word_matcher(w)
            if w_low in low:
                return True
    if banned_names:
        if special:
            if BANNED_NAMES.search(text):
                return True
        elif any(hint in low for hint in BANNED_NAME_HINTS) and BANNED_NAMES_LOWER.search(low):
            return True
    if private_ips and "." in text and IPV4_HINT.search(text) and IPV4.search(text):
        return True
    if "://" in text and "@" in text and _fast_dsn_spans(text):
        return True
    if emails and "@" in text:
        for _start, _end, _full, raw_domain in _fast_email_matches(text):
            domain = raw_domain.lower()
            if not OK_EMAIL_DOMAINS.search(domain) and domain.rsplit(".", 1)[-1] in REAL_TLDS:
                return True
    return False


def _scan_one_file(f, ctx):
    """Scan one file and return (file_bad, file_hits) in deterministic order."""
    (root, words, _public_words, sources, governance, _modules, _mod_lits, _mod_lower_re,
     from_git, snapshots, changed, merge, attribution) = ctx
    file_bad = []
    file_hits = set()

    def record(where, w):
        file_hits.add(w)
        file_bad.append((f, where, private_kind(w, sources)))

    ext_file = f.startswith(EXTENSION_DIRS)
    lines, new_path = changed[f] if changed is not None else (None, True)
    for w in (problems(f, words, emails=not ext_file, allow_metadata=True,
                       banned_names=not ext_file, private_ips=not ext_file) if new_path else ()):
        record("path", w)
    path = os.path.join(root, f)
    try:
        if f in from_git:
            data = snapshots.get(f)
            if data is None:
                return file_bad, file_hits
        elif os.path.islink(path):
            data = os.fsencode(os.readlink(path))  # the link text git records, never the file it points to
        else:
            with open(path, "rb") as source:
                data = source.read()
    except (OSError, subprocess.CalledProcessError):
        return file_bad, file_hits
    published_lines = governance if f in from_git or not os.path.islink(path) else {}
    public_attribution = (f in attribution and hashlib.sha256(data).hexdigest() == attribution[f])
    for n, w, kind in _content_hits(f, data, lines, ctx, governance=published_lines,
                                    public_attribution=public_attribution, whole_lock=merge is not None):
        if w is None:
            file_bad.append((f, n, kind))
        else:
            record(n, w)
    return file_bad, file_hits


def _content_hits(f, data, lines, ctx, *, governance, public_attribution=False, whole_lock=False):
    """Yield (line number, value, None) for each private value in the content data of path f, and (line number, None,
    kind) for each npm source finding, on the given line numbers only (None: every line)."""
    (_root, words, public_words, sources, _governance, modules, mod_lits, mod_lower_re, *_rest) = ctx
    public = f.startswith(PUBLIC_DIRS)
    ext_file = f.startswith(EXTENSION_DIRS)
    allowed = ([w for w in words if w not in public_words]
               if public or f in PUBLIC_SITE_DOCS else words)
    npm_lock = os.path.basename(f) in NPM_LOCK_FILES
    if b"\0" in data[:4096] and not npm_lock:
        return  # binary
    text = data.decode("utf-8", "replace")
    if npm_lock:
        try:
            lock_text = data.decode("utf-8")
        except UnicodeDecodeError:
            yield 1, None, INVALID_NPM_LOCK
        else:
            # Malformed JSON is structural and stays fail-closed. Ordinary staged and range source findings
            # belong to their recorded line and count only when that line was added or changed; merge commits
            # keep their existing whole-lockfile validation.
            for n, kind in npm_lock_problems(lock_text):
                if kind == INVALID_NPM_LOCK or lines is None or whole_lock or n in lines:
                    yield n, None, kind
    low = text.lower()
    special = len(low) != len(text) or any(c in text for c in CASE_FOLD_ONLY)
    if modules:
        text, low, special = _strip_modules(text, low, modules, mod_lits, mod_lower_re, special)
    exempt_examples = is_test_or_doc_path(f)
    check_emails = not public and not public_attribution and not ext_file and not exempt_examples
    check_banned = not ext_file
    check_ips = not ext_file and not exempt_examples
    if not _file_has_candidate(text, low, special, allowed,
                               emails=check_emails, banned_names=check_banned, private_ips=check_ips):
        return
    numbered = enumerate(text.splitlines(), 1) if lines is None else (
        (n, part) for n, line in enumerate(text.split("\n"), 1) if n in lines for part in line.splitlines())
    for n, line in numbered:
        line_words = governance_words(f, line, allowed, sources, governance)
        for w in problems_for_path(f, line, line_words,
                                   emails=not public and not public_attribution and not ext_file,
                                   allow_metadata=True,
                                   banned_names=not ext_file,
                                   private_ips=not ext_file):
            yield n, w, None


def _init_scan_worker(ctx):
    global _SCAN_CTX
    _SCAN_CTX = ctx


def _scan_chunk_worker(chunk):
    ctx = _SCAN_CTX
    chunk_bad = []
    chunk_hits = set()
    for f in chunk:
        f_bad, f_hits = _scan_one_file(f, ctx)
        if f_bad:
            chunk_bad.extend(f_bad)
        if f_hits:
            chunk_hits.update(f_hits)
    return chunk_bad, chunk_hits


def _scan_worker_count(file_count):
    raw = os.environ.get("PERSONA_PRIVACY_JOBS", "").strip()
    if raw:
        try:
            configured = int(raw)
            if configured >= 1:
                return min(configured, file_count)
        except ValueError:
            pass
    if file_count < 1000:
        return 1
    cpus = os.cpu_count() or 1
    return max(1, min(cpus, 8))


def _scan_files(files, ctx):
    """Scan files in deterministic order, parallelizing large full-tree scans across worker processes."""
    workers = _scan_worker_count(len(files))
    # Fork-based ProcessPoolExecutor avoids re-importing/re-running git at module load on POSIX;
    # fall back to in-process execution on Windows, if fork is unavailable, or when loaded outside sys.modules
    # (e.g. importlib.util.spec_from_file_location in tests, where pickling _scan_chunk_worker cannot import the module).
    if workers > 1 and os.name == "posix" and hasattr(os, "fork") and sys.modules.get(__name__) is not None:
        try:
            import multiprocessing
            mp_ctx = multiprocessing.get_context("fork")
            chunk_count = min(len(files), workers * 8)
            chunk_size = (len(files) + chunk_count - 1) // chunk_count
            chunks = [files[i:i + chunk_size] for i in range(0, len(files), chunk_size)]
            global _SCAN_CTX
            _SCAN_CTX = ctx
            try:
                with concurrent.futures.ProcessPoolExecutor(max_workers=workers, mp_context=mp_ctx) as pool:
                    bad, hit = [], set()
                    for chunk_bad, chunk_hits in pool.map(_scan_chunk_worker, chunks):
                        if chunk_bad:
                            bad.extend(chunk_bad)
                        if chunk_hits:
                            hit.update(chunk_hits)
                    return bad, hit
            finally:
                _SCAN_CTX = None
        except (OSError, PermissionError, RuntimeError):
            pass
    bad, hit = [], set()
    for f in files:
        f_bad, f_hits = _scan_one_file(f, ctx)
        if f_bad:
            bad.extend(f_bad)
        if f_hits:
            hit.update(f_hits)
    return bad, hit


def warm_page_cache(files):
    """Read files into the OS page cache from several threads and discard them. A checkout nobody has read since it was
    made sits on the disk, and reading its tens of thousands of files one at a time took minutes."""
    def read(name):
        path = os.path.join(ROOT, name)
        try:
            if stat.S_ISREG(os.lstat(path).st_mode):
                with open(path, "rb") as source:
                    while source.read(1 << 20):
                        pass
        except OSError:
            pass  # the scan reads the file itself and decides what an unreadable one means
    with concurrent.futures.ThreadPoolExecutor(16) as pool:
        list(pool.map(read, files))


def raw_git(*args, stdin=b""):
    """git() with standard input."""
    with tempfile.TemporaryFile() as requests:  # seekable, so long requests and long answers cannot block each other
        requests.write(stdin)
        requests.seek(0)
        return subprocess.run(["git", "-C", ROOT, *args], stdin=requests, capture_output=True, check=True,
                              env=git_env()).stdout


def raw_objects(oids, kind):
    """Yield (object id, data) of each named object from one streaming `git cat-file --batch`. A missing object or
    another type raises: skipping it would pass what was never read."""
    with tempfile.TemporaryFile() as requests:
        requests.write(b"".join(oid + b"\n" for oid in oids))
        requests.seek(0)
        with subprocess.Popen(["git", "-C", ROOT, "cat-file", "--batch"], stdin=requests, stdout=subprocess.PIPE,
                              env=git_env()) as process:
            for oid in oids:
                fields = process.stdout.readline().split()
                if len(fields) != 3 or fields[0] != oid or fields[1] != kind:
                    raise ValueError("unexpected Git object")
                data = process.stdout.read(int(fields[2]))
                if len(data) != int(fields[2]) or process.stdout.read(1) != b"\n":
                    raise ValueError("truncated Git object")
                yield oid, data
        if process.returncode:
            raise ValueError("git cat-file failed")


IDENTITY = re.compile(rb"(author|committer| tagger) (.*)")
IDENTITY_PARTS = re.compile(rb"(.*?) ?<(.*)>[^>]*")
# The committer GitHub records for commits made on its site.
GITHUB_COMMITTER = "noreply@" + "github.com"


def commit_identities(data):
    """(role, name, email) of every person a raw commit object names: author, committer, and the tagger of a tag a
    merge commit embeds. Read from the object, since `git log` can show .mailmap's version instead."""
    for line in data.partition(b"\n\n")[0].split(b"\n"):
        found = IDENTITY.fullmatch(line)
        if not found:
            continue
        parts = IDENTITY_PARTS.fullmatch(found.group(2))
        name, email = parts.groups() if parts else (found.group(2), b"")
        yield (found.group(1).decode().strip(), name.decode("utf-8", "replace"), email.decode("utf-8", "replace"))


def identity_problems(commits, words, accepted):
    """(commit, "author email", value) for each private name or address the commits record. Unlike an address in a
    file, which may be a made-up fixture, an identity's address is somebody's: any domain outside the public mail
    providers is refused, and so is a bare host name. An address this machine accepts (`!=<address>`) passes as that
    whole address only, and never when its domain holds a private word: a company's domain stays refused."""
    found = []
    for oid, data in raw_objects([c.encode() for c in commits], b"commit"):
        for role, name, email in commit_identities(data):
            for w in problems(name, words):
                found.append((oid.decode(), role + " name", w))
            local, at, domain = email.rpartition("@")
            domain = domain.strip().lower()
            if email.strip().lower() in accepted:
                hits = problems(at + domain, words, emails=False)
            else:
                hits = problems(email, words, emails=False)
                if at and email.strip().lower() != GITHUB_COMMITTER and not OK_EMAIL_DOMAINS.search(domain):
                    hits.append(local + at + domain)
            for w in hits:
                found.append((oid.decode(), role + " email", w))
    return found


def commit_changes(commits):
    """Yield (commit, path, parents, mode, blob, whether the path is new) for every file a commit records differently
    from its parent; parents holds (mode, blob) of each. For a merge, only the files that differ from every parent (a
    resolved conflict, or content put into the merge itself): the rest is what the merged commits already recorded."""
    fields = raw_git("diff-tree", "--stdin", "-r", "-c", "-M", "--root", "--combined-all-paths", "--raw", "--no-abbrev",
                     "-z", stdin=b"".join(c.encode() + b"\n" for c in commits)).split(b"\0")
    commit, i = None, 0
    while i < len(fields) - 1:
        field = fields[i]
        if GIT_OID.fullmatch(field):
            commit, i = field.decode(), i + 1
            continue
        count = len(field) - len(field.lstrip(b":"))
        header = field[count:].split(b" ")
        if not count or commit is None or len(header) != 2 * count + 3:
            raise ValueError("unexpected git diff-tree output")
        status = header[-1].decode()
        names = count + 1 if count > 1 else 2 if status[0] in "RC" else 1
        path, mode, blob = fields[i + names].decode(), header[count], header[-2]
        i += names + 1
        if blob.strip(b"0"):
            letters = status if count > 1 else status[0]
            yield (commit, path, list(zip(header[:count], header[count + 1:-2])), mode, blob,
                   all(letter in "ACR" for letter in letters))


def path_rules(path):
    """The part of a path the content rules depend on: equal for two paths, a blob gives the same findings at both."""
    name = os.path.basename(path)
    if (path in PUBLIC_ADMIN_LINES or path in PUBLIC_SITE_DOCS or
            path.startswith(PUBLIC_ATTRIBUTION_ROOT) or path == PUBLIC_ATTRIBUTION_HTML):
        return path
    return (path.startswith(PUBLIC_DIRS), path.startswith(EXTENSION_DIRS), is_test_or_doc_path(path),
            name if name in NPM_LOCK_FILES else "")


def _scan_blobs(items):
    """[(item, [(line number, line, value, kind)])] for the (blob, path) items with findings."""
    ctx, out = _SCAN_CTX, []
    paths = {}
    for blob, path in items:
        paths.setdefault(blob, []).append(path)
    for blob, data in raw_objects(list(paths), b"blob"):
        for path in paths[blob]:
            every_line = range(1, data.count(b"\n") + 2)
            hits = [(n, w, kind) for n, w, kind in _content_hits(path, data, every_line, ctx, governance=ctx[4])
                    # A lockfile that did not parse in between names no source and no line to fix.
                    if kind != INVALID_NPM_LOCK]
            if hits:
                lines = data.decode("utf-8", "replace").split("\n")
                out.append(((blob, path), [(n, lines[n - 1], w, kind) for n, w, kind in hits]))
    return out


def scan_blobs(items, ctx):
    """_scan_blobs over all items, in worker processes when there are many (see _scan_files)."""
    global _SCAN_CTX
    workers = _scan_worker_count(len(items))
    _SCAN_CTX = ctx
    try:
        if workers > 1 and os.name == "posix" and hasattr(os, "fork") and sys.modules.get(__name__) is not None:
            import multiprocessing
            count = min(len(items), workers * 8)
            chunks = [items[i::count] for i in range(count)]
            try:
                with concurrent.futures.ProcessPoolExecutor(
                        max_workers=workers, mp_context=multiprocessing.get_context("fork")) as pool:
                    return dict(found for chunk in pool.map(_scan_blobs, chunks) for found in chunk)
            except (OSError, RuntimeError):
                pass
        return dict(_scan_blobs(items)) if items else {}
    finally:
        _SCAN_CTX = None


@lru_cache(maxsize=None)
def attribution_at(commit):
    """The license attribution files the manifest of this commit pins, as main() reads them for the head."""
    prefix = commit + ":"
    support = git_file_data(list(PUBLIC_ATTRIBUTION_SUPPORT), prefix)
    records = public_attribution_records(support.get(PUBLIC_ATTRIBUTION_MANIFEST), support)
    pinned = set(records) | {PUBLIC_ATTRIBUTION_MANIFEST}
    return records if records and git_regular_files(sorted(pinned), prefix) == pinned else {}


def pinned_attribution(commit, path, blob):
    if not path.startswith(PUBLIC_ATTRIBUTION_ROOT) and path != PUBLIC_ATTRIBUTION_HTML:
        return False
    digest = attribution_at(commit).get(path)
    return digest is not None and any(hashlib.sha256(data).hexdigest() == digest
                                      for _, data in raw_objects([blob], b"blob"))


def new_to_parents(parents, mode, blob):
    """The line numbers of blob that no parent has (None: every line), as merge_new_lines counts them. A changed file
    mode alone adds no line; a file that was a symlink or a submodule has no text to compare with."""
    lines = None
    for old_mode, old in parents:
        if not old.strip(b"0") or old_mode[:2] != mode[:2]:
            continue
        added = added_lines(old, blob, whole_if_binary=True) if old != blob else set()
        if added is None:
            return None
        lines = added if lines is None else lines & added
    return lines


def history_problems(commits, base, ctx, reported):
    """(commit, path, line number or "path", value, kind) for what each commit adds, whether or not a later commit
    removes it: a push publishes every commit, not only the last tree.

    Each blob is read once per set of path rules, whole; only for one with findings does Git compare it with its
    parents. reported holds the (path, line) pairs the scan of the final tree already gives, base the tree the range
    starts from: a line it holds at the same path (a deletion taken back) was public before."""
    words = ctx[1]
    items, users, paths = {}, {}, {}
    for commit, path, parents, mode, blob, new_path in commit_changes(commits):
        if new_path:
            paths.setdefault(path, commit)
        if mode == GITLINK:
            continue
        key = (blob, path_rules(path))
        items.setdefault(key, (blob, path))
        users.setdefault(key, []).append((commit, path, parents, mode))
    found = []
    for path, commit in paths.items():
        ext_file = path.startswith(EXTENSION_DIRS)
        if (path, None) not in reported:
            found += [(commit, path, "path", w, None) for w in
                      problems(path, words, emails=not ext_file, allow_metadata=True, banned_names=not ext_file,
                               private_ips=not ext_file)]
    hits = scan_blobs(list(items.values()), ctx)
    candidates = [(use, item[0], hits[item]) for key, item in items.items() if item in hits for use in users[key]]
    before = {}
    if candidates and base not in EMPTY_TREE.values():
        names = sorted({path for (_, path, _, _), _, _ in candidates})
        before = {path: set(data.decode("utf-8", "replace").split("\n"))
                  for path, data in git_file_data(names, base + ":").items()}

    def added(candidate):
        (commit, path, parents, mode), blob, lines = candidate
        lines = [hit for hit in lines if (path, hit[1]) not in reported and hit[1] not in before.get(path, ())]
        if not lines:
            return []
        new = new_to_parents(parents, mode, blob)
        lines = [hit for hit in lines if new is None or hit[0] in new]
        if any(w is not None and w not in words and "@" in w for _, _, w, _ in lines) and \
                pinned_attribution(commit, path, blob):
            lines = [hit for hit in lines if hit[2] is None or hit[2] in words or DSN.fullmatch(hit[2]) or "@" not in hit[2]]
        return [(commit, path, n, w, kind) for n, _, w, kind in lines]

    with concurrent.futures.ThreadPoolExecutor(DIFF_PROCESSES) as pool:
        for part in pool.map(added, candidates):
            found += part
    order = {commit: i for i, commit in enumerate(commits)}
    return sorted(found, key=lambda hit: (order[hit[0]], hit[1], str(hit[2]).zfill(9)))


def head_lines(bad, snapshots):
    """The (path, line) pairs the scan of the final tree reported; (path, None) for the path itself."""
    found, split = set(), {}
    for path, where, _ in bad:
        if where == "path":
            found.add((path, None))
        elif path in snapshots:
            if path not in split:
                split[path] = snapshots[path].decode("utf-8", "replace").split("\n")
            if where <= len(split[path]):
                found.add((path, split[path][where - 1]))
    return found


def main():
    staged = "--staged" in sys.argv
    unstaged = "--unstaged" in sys.argv
    message = option("--message")
    commit_msg = option("--commit-msg")
    span = commit_range(option("--range")) if "--range" in sys.argv else None
    if unstaged and (staged or span):
        sys.exit("privacy_check: --unstaged cannot be combined with --staged or --range")
    sources, public_words, waivable = term_sources()
    words = list(sources)
    governance = public_admin_lines() if any(set(where) <= PUBLIC_ADMIN_SOURCES for where in sources.values()) else {}
    if governance:
        try:
            regular = regular_governance_files(span[1] if span and not staged else None)
            governance = {path: lines for path, lines in governance.items() if path in regular}
        except (OSError, ValueError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            governance = {}
    modules = module_paths()
    merge = merge_parents() if staged else None
    changed = None
    if merge:
        try:
            changed = merge_new_lines(merge)
        except (UnicodeDecodeError, ValueError, subprocess.CalledProcessError):
            sys.exit("privacy_check: cannot read the merge in progress; scan did not complete")
        files = list(changed)
    elif staged:
        try:
            # One parent, so only the lines this commit adds to HEAD. Modes and binary sides fall back to the whole
            # file because a text hunk cannot prove what was already there.
            changed = merge_new_lines([staged_head()], whole_mode_changes=True, whole_binary=True)
        except (UnicodeDecodeError, ValueError, subprocess.CalledProcessError):
            sys.exit("privacy_check: cannot read the staged changes; scan did not complete")
        files = list(changed)
    elif span:
        try:
            # The merge base is the range parent. A parent known to be on an independent public main ref is an extra
            # reference, so content that entered through a main merge is not re-attributed to the branch when the
            # supplied base ref is older than the merged main tip.
            parents = list(dict.fromkeys([span[0], *public_main_parents(span[0], span[1])]))
            changed = merge_new_lines(parents, span[1], whole_mode_changes=True, whole_binary=True)
        except (UnicodeDecodeError, ValueError, subprocess.CalledProcessError):
            sys.exit("privacy_check: cannot read the range changes; scan did not complete")
        files = list(changed)
    elif unstaged:
        try:
            changed = unstaged_new_lines()
        except (UnicodeDecodeError, ValueError, subprocess.CalledProcessError):
            sys.exit("privacy_check: cannot read the unstaged changes; scan did not complete")
        files = list(changed)
    else:
        files = git("ls-files", "-z").decode().split("\0")
    files = list(filter(None, files))
    if staged or span:
        from_git = list(files)
    else:
        # Tracked files the worktree lacks (sparse checkout, skip-worktree, deleted but not staged): the index's copy.
        from_git = [name for name in files if not os.path.lexists(os.path.join(ROOT, name))]
    snapshots = {}
    if from_git:
        try:
            snapshot_prefix = span[1] + ":" if span and not staged else ":"
            snapshots = git_file_data(list(dict.fromkeys(from_git + list(PUBLIC_ATTRIBUTION_SUPPORT))), snapshot_prefix)
        except (OSError, ValueError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            sys.exit("privacy_check: cannot read Git objects; scan did not complete")
    from_git = set(from_git)
    if changed is None and _scan_worker_count(len(files)) == 1:
        warm_page_cache(files)

    snapshot_prefix = span[1] + ":" if span and not staged else ":"
    if staged or span:
        attribution_support = {path: snapshots.get(path) for path in PUBLIC_ATTRIBUTION_INVENTORIES +
                              (PUBLIC_ATTRIBUTION_HTML,)}
        attribution_manifest = snapshots.get(PUBLIC_ATTRIBUTION_MANIFEST)
    else:
        attribution_support = {}
        for path in PUBLIC_ATTRIBUTION_INVENTORIES + (PUBLIC_ATTRIBUTION_HTML,):
            if repo_regular_file(path):
                try:
                    with open(os.path.join(ROOT, path), "rb") as source:
                        attribution_support[path] = source.read()
                except OSError:
                    pass
        attribution_manifest = None
        if repo_regular_file(PUBLIC_ATTRIBUTION_MANIFEST):
            try:
                with open(os.path.join(ROOT, PUBLIC_ATTRIBUTION_MANIFEST), "rb") as source:
                    attribution_manifest = source.read()
            except OSError:
                pass
    attribution = public_attribution_records(attribution_manifest, attribution_support)
    if attribution:
        try:
            regular_paths = git_regular_files(list(attribution) + [PUBLIC_ATTRIBUTION_MANIFEST], snapshot_prefix) \
                if staged or span else {
                    path for path in list(attribution) + [PUBLIC_ATTRIBUTION_MANIFEST] if repo_regular_file(path)
                }
        except (OSError, UnicodeDecodeError, ValueError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
            regular_paths = set()
        if regular_paths != (set(attribution) | {PUBLIC_ATTRIBUTION_MANIFEST}):
            attribution = {}
    mod_lits, mod_lower_re = _module_literals(modules)
    scan_ctx = (
        ROOT, words, public_words, sources, governance, modules, mod_lits, mod_lower_re,
        from_git, snapshots, changed, merge, attribution,
    )
    bad, hit = _scan_files(files, scan_ctx)

    def report(f, where, w):
        hit.add(w)
        bad.append((f, where, private_kind(w, sources)))
    if span:
        try:
            published = range_commits(*span)
            messages = list(commit_messages(published))
            ext_commits = extension_only_commits(published)
        except (ValueError, OSError, subprocess.SubprocessError):
            sys.exit("privacy_check: cannot read commit messages; scan did not complete")
        told = set()
        for c, what, body in messages:
            ext_only = c in ext_commits
            for n, line in enumerate(body.splitlines(), 1):
                for w in problems(line, words, emails=not ext_only, allow_metadata=True,
                                  banned_names=not ext_only, private_ips=not ext_only):
                    if (c, what, n, w) not in told:  # the same words, read in two encodings
                        told.add((c, what, n, w))
                        report("commit %s %s" % (c[:9], what), n, w)
        try:
            # The range's own base, not only the fork point: neither end of a criss-cross merge is new.
            start = git("rev-parse", "--verify", option("--range").partition("..")[0] + "^{commit}").decode().strip()
            commits = raw_git("rev-list", "--reverse", "--topo-order", span[1], "^" + start).decode().split()
            identities = identity_problems(commits, [w for w in words if w not in public_words], identity_addresses())
            # A commit an independent main ref already holds is not this branch's (public_main_parents).
            known = set(raw_git("rev-list", "^" + start, *main_ref_tips(span[1])).decode().split())
            history = history_problems([c for c in commits if c not in known], span[0], scan_ctx, head_lines(bad, snapshots))
        except (UnicodeDecodeError, ValueError, OSError, subprocess.SubprocessError):
            sys.exit("privacy_check: cannot read the range's commits; scan did not complete")
        for c, where, w in identities:
            report("commit " + c[:9], where, w)
        for c, path, where, w, kind in history:
            if w is None:
                bad.append(("commit %s %s" % (c[:9], path), where, kind))
            else:
                report("commit %s %s" % (c[:9], path), where, w)
    lines = []
    for name, path in (("--message", message), ("--commit-msg", commit_msg)):
        if path is not None and not os.path.isfile(path):
            sys.exit("privacy_check: %s %s is not a file; scan did not complete" % (name, path))
    if message is not None:
        lines.extend(enumerate(open(message, encoding="utf-8").read().splitlines(), 1))
    if commit_msg is not None:
        lines.extend(commit_msg_lines(commit_msg))
    for n, line in lines:
        for w in problems(line, words, allow_metadata=True):
            report("commit message", n, w)
    for f, where, kind in bad:
        print("%s:%s: %s" % (f, where, kind))
    if bad:
        print("privacy_check: %d hit(s). Use placeholders (<hub address>, me@example.com); see CLAUDE.md." % len(bad), file=sys.stderr)
        if hit & waivable:
            print("privacy_check: a config value that is an ordinary word and names nobody (a machine id like a room's "
                  "name) can be marked not private with a !<word> line in private-words.txt "
                  "(docs/operations/testing.md, \"Privacy scan\").", file=sys.stderr)
        if span and (identities or history):
            print("privacy_check: what a commit records stays in the history after a later commit removes it. Rewrite the "
                  "named commits before pushing (docs/operations/testing.md, \"Privacy scan\").", file=sys.stderr)
        if span and identities:
            print("privacy_check: an address that is already public and may be published as a commit identity goes in "
                  "private-words.txt as a !=<address> line, one for each address.", file=sys.stderr)
        sys.exit(1)
    print("privacy_check: clean (%d values checked)" % len(words))


if __name__ == "__main__":
    main()

"""--range answers for the lines a pushed range adds, from its merge base to its head (#28969), and for what each of
its commits records: its content, even when a later commit removes it, and its author and committer."""

import os
import subprocess
import sys
from pathlib import Path
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_privacy_check
from test_privacy_check import UNAPPROVED_URL, StagedScanTestBase, pc

# Spelled in two parts, so the scan of this file finds no address.
COMPANY_DOMAIN = "acme" + ".io"
COMPANY_EMAIL = "dev@" + COMPANY_DOMAIN


class RangeAddedLineTests(StagedScanTestBase):
    """Synthetic repositories with a clean private word configured only in the isolated test HOME."""

    def setUp(self):
        super().setUp()
        self.mark_base()

    def mark_base(self):
        """Make the current commit the stale/public base ref used by pre-push and the range scan."""
        head = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("update-ref", "refs/remotes/origin/master", head)

    def scan_range(self, head="HEAD"):
        return self.scan("--range", "origin/master..%s" % head)

    def test_an_existing_hit_outside_clean_additions_passes_and_pre_push_allows_the_push(self):
        self.commit("existing.md", "first line on secretbox\nsecond line\n")
        self.mark_base()
        (self.repo / "existing.md").write_text(
            "first line on secretbox\nsecond line\nthird line, clean and new\n")
        self.git("add", "existing.md")
        # The real pre-commit and commit-msg hooks let the clean addition through.
        self.git("commit", "-q", "-m", "clean addition")
        self.assert_clean(self.scan_range())
        remote = self.root / "remote.git"
        self.run_command("git", "init", "-q", "--bare", str(remote))
        pushed = self.run_command("git", "push", "-q", str(remote), "topic")
        self.assertEqual(pushed.returncode, 0, pushed.stdout + pushed.stderr)

    def test_a_new_matching_line_fails_at_its_head_line(self):
        (self.repo / "shared.md").write_text(
            "first line\nsecond line\nthird line\nfourth line on secretbox\n")
        self.git("add", "shared.md")
        self.git("commit", "-q", "--no-verify", "-m", "new hit")
        self.assert_hits(self.scan_range(), "shared.md:4")

    def test_a_new_file_with_a_hit_fails(self):
        self.commit("added.md", "clean first line\nsecond line on secretbox\n")
        self.assert_hits(self.scan_range(), "added.md:2")

    def test_a_renamed_file_answers_only_for_its_new_lines_but_its_new_path_is_checked(self):
        body = ["line %d of a longer note" % n for n in range(2, 11)]
        self.commit("long.md", "line 1 on secretbox\n" + "\n".join(body) + "\n")
        self.mark_base()
        self.git("mv", "long.md", "moved.md")
        with (self.repo / "moved.md").open("a") as file:
            file.write("line 11, clean and new\n")
        self.git("add", "moved.md")
        self.git("commit", "-q", "--no-verify", "-m", "rename and clean addition")
        self.assert_clean(self.scan_range())
        with (self.repo / "moved.md").open("a") as file:
            file.write("line 12 on secretbox\n")
        self.git("add", "moved.md")
        self.git("commit", "-q", "--no-verify", "-m", "another addition")
        self.assert_hits(self.scan_range(), "moved.md:12")

    def test_a_rename_to_a_private_path_is_still_reported(self):
        self.commit("long.md", "a clean first line\na clean second line\n")
        self.mark_base()
        self.git("mv", "long.md", "secretbox-moved.md")
        self.git("commit", "-q", "--no-verify", "-m", "rename")
        self.assert_hits(self.scan_range(), "secretbox-moved.md:path")

    def test_deleted_lines_are_not_scanned(self):
        self.commit("removed.md", "first line\nsecretbox line to remove\nthird line\n")
        self.mark_base()
        (self.repo / "removed.md").write_text("first line\nthird line\n")
        self.git("add", "removed.md")
        self.git("commit", "-q", "--no-verify", "-m", "remove a line")
        self.assert_clean(self.scan_range())

    def test_several_commits_are_compared_from_the_base_to_the_final_head(self):
        self.commit("multi.md", "one\n")
        self.mark_base()
        self.commit("multi.md", "one\ntwo clean\n", message="first")
        self.commit("multi.md", "one\ntwo clean\nthree on secretbox\n", message="second")
        self.assert_hits(self.scan_range(), "multi.md:3")

    def test_a_merge_from_the_public_base_does_not_reattribute_its_lines(self):
        base_text = "first line\nsecond line\nthird line\n"
        self.mark_base()  # Keep the scanned base older than the merged main tip, which origin/main has.
        self.commit("shared.md", base_text + "topic clean line\n")
        self.git("checkout", "-q", "master")
        self.commit("shared.md", "first line\nsecond line on secretbox\nthird line\n", message="main change")
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        self.git("checkout", "-q", "topic")
        merged = self.run_command("git", "merge", "--no-ff", "master", "-m", "merge public base")
        self.assertEqual(merged.returncode, 0, merged.stdout + merged.stderr)
        # The upstream line is present in the merge result but was recorded on the main side.
        self.assert_clean(self.scan_range())
        with (self.repo / "shared.md").open("a") as file:
            file.write("topic line on secretbox\n")
        self.git("add", "shared.md")
        self.git("commit", "-q", "--no-verify", "-m", "topic addition after the merge")
        self.assert_hits(self.scan_range(), "shared.md:5")

    def test_a_local_main_does_not_make_its_commits_public(self):
        """The same merge, of a master nobody pushed: its line, and a line it took back, are published by this push."""
        self.git("checkout", "-q", "master")
        self.commit("shared.md", "first line\nsecond line on secretbox\nthird line\n", message="unpushed")
        self.commit("notes.md", "on secretbox\n", message="add")
        added = self.git("rev-parse", "HEAD").stdout.strip()[:9]
        self.commit("notes.md", "clean\n", message="take back")
        self.git("checkout", "-q", "topic")
        self.commit("topic.md", "clean\n")
        merged = self.run_command("git", "merge", "--no-ff", "master", "-m", "merge the local main")
        self.assertEqual(merged.returncode, 0, merged.stdout + merged.stderr)
        self.assert_hits(self.scan_range(), "shared.md:2", "commit %s notes.md:1" % added)

    def test_the_scanner_file_is_scanned_like_any_other(self):
        name = "scripts/privacy_check.py"
        source = (self.repo / name).read_text(encoding="utf-8")
        last = source.count("\n")
        self.commit(name, source + "# on secretbox\n", message="a comment")
        added = self.git("rev-parse", "HEAD").stdout.strip()[:9]
        self.commit(name, source + "# clean\nWORD = 'secretbox'\n", message="a value")
        kept = "%s:%d" % (name, last + 2)
        self.assert_hits(self.scan_range(), kept, "commit %s %s:%d" % (added, name, last + 1))
        self.assert_hits(self.scan(), kept)
        (self.repo / name).write_text(source + "# clean\nWORD = 'secretbox'\nAGAIN = 'secretbox'\n", encoding="utf-8")
        self.git("add", name)
        self.assert_hits(self.scan("--staged"), "%s:%d" % (name, last + 3))

    def test_a_topic_merge_into_main_still_answers_for_the_topic_changes(self):
        self.commit("topic.md", "clean first line\nsecretbox second line\n")
        self.git("checkout", "-q", "master")
        merged = self.run_command("git", "merge", "--no-ff", "topic", "-m", "merge topic into main")
        self.assertEqual(merged.returncode, 0, merged.stdout + merged.stderr)
        # The local main ref now contains head, so it cannot certify the newly merged topic parent as old main.
        self.assert_hits(self.scan_range(), "topic.md:2")

    def test_a_mode_change_falls_back_to_the_whole_file(self):
        self.commit("mode.md", "an existing line on secretbox\n")
        self.mark_base()
        self.git("update-index", "--chmod=+x", "mode.md")
        self.git("commit", "-q", "--no-verify", "-m", "make it executable")
        self.assert_hits(self.scan_range(), "mode.md:1")

    def test_a_binary_file_and_a_gitlink_do_not_become_text_hunks(self):
        (self.repo / "binary.dat").write_bytes(b"\0secretbox\n")
        self.git("add", "binary.dat")
        commit = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("update-index", "--add", "--cacheinfo", "160000,%s,vendor/tool" % commit)
        self.git("commit", "-q", "--no-verify", "-m", "binary and gitlink")
        self.assert_clean(self.scan_range())

    def test_an_existing_lockfile_source_finding_outside_added_lines_passes(self):
        self.write_lock(UNAPPROVED_URL)
        self.git("add", "web/package-lock.json")
        self.git("commit", "-q", "--no-verify", "-m", "old lockfile")
        self.mark_base()
        with self.lock.open("a") as file:
            file.write("\n")
        self.git("add", "web/package-lock.json")
        self.git("commit", "-q", "--no-verify", "-m", "trailing newline")
        self.assert_clean(self.scan_range())

    def test_unrelated_histories_scan_the_whole_head(self):
        (self.repo / "shared.md").write_text("first line on secretbox\nsecond line\nthird line\n")
        (self.repo / "orphan.md").write_text("clean first line\nsecond line on secretbox\n")
        self.git("add", "shared.md", "orphan.md")
        tree = self.git("write-tree").stdout.strip()
        env = self.env
        orphan = subprocess.run(["git", "commit-tree", tree, "-m", "orphan root"], cwd=self.repo, env=env,
                                capture_output=True, text=True, timeout=30)
        self.assertEqual(orphan.returncode, 0, orphan.stdout + orphan.stderr)
        self.assert_hits(self.scan_range(orphan.stdout.strip()), "orphan.md:2", "shared.md:1")


class RangeCommitTests(StagedScanTestBase):
    """What the commits of a range record, beyond the difference between its two ends."""

    def setUp(self):
        super().setUp()
        self.base = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("update-ref", "refs/remotes/origin/master", self.base)

    def scan_range(self):
        return self.scan("--range", "origin/master..HEAD")

    def head(self, rev="HEAD"):
        return self.git("rev-parse", rev).stdout.strip()[:9]

    def commit_as(self, author=("Test User", "test@example.com"), committer=("Test User", "test@example.com")):
        with patch.dict(self.env, {"GIT_AUTHOR_NAME": author[0], "GIT_AUTHOR_EMAIL": author[1],
                                   "GIT_COMMITTER_NAME": committer[0], "GIT_COMMITTER_EMAIL": committer[1]}):
            self.git("commit", "-q", "--no-verify", "--allow-empty", "-m", "change")

    def assert_lines(self, result, *lines):
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertEqual(sorted(result.stdout.splitlines()), sorted(lines))
        self.assertNotIn(COMPANY_DOMAIN, result.stdout + result.stderr)
        self.assertNotIn("secretbox", result.stdout + result.stderr)

    def merge_commit(self, files, *parents):
        """A merge commit whose tree is the index of HEAD plus files, whatever its parents hold."""
        for name, text in files.items():
            (self.repo / name).write_text(text)
            self.git("add", name)
        tree = self.git("write-tree").stdout.strip()
        args = [arg for parent in parents for arg in ("-p", parent)]
        commit = self.git("commit-tree", tree, *args, "-m", "merge").stdout.strip()
        self.git("reset", "-q", "--hard", commit)
        return commit

    def test_a_company_address_as_author_or_committer_only_is_refused(self):
        self.commit_as(author=("Test User", COMPANY_EMAIL))
        author = self.head()
        self.commit_as(committer=("Test User", COMPANY_EMAIL))
        self.assert_lines(self.scan_range(), "commit %s:author email: email" % author,
                          "commit %s:committer email: email" % self.head())
        remote = self.root / "remote.git"
        self.run_command("git", "init", "-q", "--bare", str(remote))
        pushed = self.run_command("git", "push", "-q", str(remote), "topic")
        self.assertNotEqual(pushed.returncode, 0)
        self.assertIn("pre-push: refused refs/heads/topic", pushed.stderr)

    def test_a_private_word_in_a_name_or_an_address_is_refused(self):
        self.commit_as(author=("secretbox bot", "test@example.com"), committer=("Test User", "secretbox@gmail.com"))
        self.assert_lines(self.scan_range(), "commit %s:author name: %s" % (self.head(), self.HIT),
                          "commit %s:committer email: %s" % (self.head(), self.HIT))

    def test_a_host_name_git_guessed_as_the_domain_is_refused(self):
        self.commit_as(author=("Test User", "me@build-box"))
        self.assert_lines(self.scan_range(), "commit %s:author email: email" % self.head())

    def test_public_identities_pass(self):
        for address in ("dev@gmail.com", "10001@qq.com", "dev@163.com", "1+dev@users.noreply.github.com",
                        "1+some-app[bot]@users.noreply.github.com", pc.GITHUB_COMMITTER, "dev"):
            self.commit_as(author=("Open Source Dev", address), committer=("Open Source Dev", address))
        self.assert_clean(self.scan_range())

    def write_words(self, *lines):
        (self.home / ".config/persona/private-words.txt").write_text("\n".join(("secretbox", *lines)) + "\n", encoding="utf-8")

    def test_an_accepted_address_passes_as_an_identity_only(self):
        """A public address whose local part holds a private word, such as the account name on this computer."""
        public = "secretbox0109@" + "gmail.com"
        self.commit_as(author=("Open Source Dev", public), committer=("Open Source Dev", public))
        both = ["commit %s:%s email: %s" % (self.head(), role, self.HIT) for role in ("author", "committer")]
        self.assert_lines(self.scan_range(), *both)
        self.write_words("!=" + public.title())
        result = self.scan_range()
        self.assert_clean(result)
        self.assertEqual(result.stderr, "")
        remote = self.root / "remote.git"
        self.run_command("git", "init", "-q", "--bare", str(remote))
        pushed = self.run_command("git", "push", "-q", str(remote), "topic")
        self.assertEqual(pushed.returncode, 0, pushed.stdout + pushed.stderr)
        # Only as that whole address, only as an identity: not in a name, a file, a message or a longer address.
        self.commit_as(author=("secretbox", public), committer=("Test User", "x" + public))
        names = self.head()
        self.commit("contact.go", "// %s\n" % public, message="mail " + public)
        self.assert_lines(self.scan_range(), "contact.go:1: " + self.HIT, "commit %s message:1: %s" % (self.head(), self.HIT),
                          "commit %s:author name: %s" % (names, self.HIT), "commit %s:committer email: %s" % (names, self.HIT))

    def test_an_accepted_address_does_not_accept_its_domain(self):
        self.write_words("!=" + COMPANY_EMAIL)
        self.commit_as(author=("Test User", COMPANY_EMAIL))
        self.assert_clean(self.scan_range())
        self.commit_as(author=("Test User", "other@" + COMPANY_DOMAIN), committer=("Test User", "dev@mail." + COMPANY_DOMAIN))
        self.assert_lines(self.scan_range(), "commit %s:author email: email" % self.head(),
                          "commit %s:committer email: email" % self.head())

    def test_an_address_at_a_private_domain_is_never_accepted(self):
        for word in (COMPANY_DOMAIN, "@" + COMPANY_DOMAIN):
            with self.subTest(word=word):
                self.write_words(word, "!=" + COMPANY_EMAIL)
                self.commit_as(author=("Test User", COMPANY_EMAIL))
                kind = "email" if "@" in word else "private value (%d chars)" % len(word)
                self.assert_lines(self.scan_range(), "commit %s:author email: %s from private-words.txt" % (self.head(), kind))
                self.git("reset", "-q", "--hard", "HEAD~1")

    def test_a_line_for_a_whole_domain_accepts_nothing(self):
        for line in ("!@" + COMPANY_DOMAIN, "!=@" + COMPANY_DOMAIN, "!=" + COMPANY_DOMAIN):
            with self.subTest(line=line):
                self.write_words(line)
                self.commit_as(author=("Test User", COMPANY_EMAIL))
                result = self.scan_range()
                self.assertEqual(result.returncode, 1)
                self.assertIn("private-words.txt:2: a `!` line only takes back", result.stderr)
                self.git("reset", "-q", "--hard", "HEAD~1")

    def test_neither_a_mailmap_nor_a_replacement_hides_the_recorded_address(self):
        self.commit("mapped.md", "clean\n")
        self.commit_as(author=("Test User", COMPANY_EMAIL))
        commit = self.git("rev-parse", "HEAD").stdout.strip()
        (self.repo / ".mailmap").write_text("Test User <test@example.com> <%s>\n" % COMPANY_EMAIL)
        self.git("add", ".mailmap")
        self.git("config", "log.mailmap", "true")
        self.git("replace", commit, self.git("rev-parse", "HEAD~1").stdout.strip())
        self.assertEqual(self.git("log", "-1", "--format=%aE").stdout.strip(), "test@example.com")
        self.assert_lines(self.scan_range(), "commit %s:author email: email" % commit[:9])

    def test_a_replacement_hides_neither_a_message_nor_content(self):
        self.commit("notes.md", "on secretbox\n", message="tried on secretbox")
        commit = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("replace", commit, self.git("rev-parse", "HEAD~1").stdout.strip())
        self.assertNotIn("secretbox", self.git("log", "-1", "--format=%B").stdout)
        self.assert_lines(self.scan_range(), "notes.md:1: " + self.HIT, "commit %s message:1: %s" % (commit[:9], self.HIT))
        self.git("replace", "-d", commit)
        self.git("replace", self.git("rev-parse", "HEAD:notes.md").stdout.strip(),
                 self.git("rev-parse", "HEAD:plain.md").stdout.strip())
        self.assert_lines(self.scan_range(), "notes.md:1: " + self.HIT, "commit %s message:1: %s" % (commit[:9], self.HIT))

    def test_a_graft_hides_no_commit(self):
        self.commit("notes.md", "on secretbox\n", message="add")
        added = self.head()
        self.commit("notes.md", "clean\n", message="take back")
        (self.repo / ".git/info").mkdir(exist_ok=True)
        (self.repo / ".git/info/grafts").write_text("%s %s\n" % (self.git("rev-parse", "HEAD").stdout.strip(), self.base))
        self.assert_lines(self.scan_range(), "commit %s notes.md:1: %s" % (added, self.HIT))

    def test_a_message_is_read_as_recorded_and_in_the_encoding_it_declares(self):
        word = "\u79c1\u6709\u4ee3\u53f7"
        body = b"tree x\nauthor A <a@gmail.com> 1 +0000\n%s\n"
        self.assertEqual(pc.message_texts(body % b"" + word.encode()), [("message", word)])
        self.assertEqual(pc.message_texts(body % b"encoding GBK\n" + word.encode("gbk"))[-1], ("message", word))
        # A wrong or unknown declaration does not hide the text the bytes hold.
        self.assertIn(("message", word), pc.message_texts(body % b"encoding ISO-8859-1\n" + word.encode()))
        self.assertEqual(pc.message_texts(body % b"encoding no-such\n" + word.encode()), [("message", word)])
        # git log ends a message at a NUL byte; the object does not.
        self.assertEqual(pc.message_texts(body % b"" + b"clean\0secretbox"), [("message", "clean\0secretbox")])

    def test_the_message_of_a_merged_tag_is_published_too(self):
        data = ("tree x\nauthor A <a@gmail.com> 1 +0000\nmergetag object y\n type commit\n tag v1\n"
                " tagger T <t@gmail.com> 1 +0000\n \n on secretbox\n -----BEGIN PGP SIGNATURE-----\n \n c2VjcmV0Ym94secretbox\n"
                " -----END PGP SIGNATURE-----\ngpgsig -----BEGIN PGP SIGNATURE-----\n secretbox\n -----END PGP SIGNATURE-----\n\nmerge\n")
        texts = dict(pc.message_texts(data.encode()))
        self.assertEqual(texts["message"], "merge\n")
        self.assertEqual(texts["merged tag"].count("secretbox"), 1)

    def test_content_a_later_commit_removes_is_reported_with_the_commit_that_added_it(self):
        self.commit("notes.md", "clean\nnow on secretbox\n", message="add")
        added = self.head()
        self.commit("notes.md", "clean\nnow on secretbox\nmore\n", message="keep")
        self.commit("notes.md", "clean\nmore\n", message="remove")
        result = self.scan_range()
        self.assert_lines(result, "commit %s notes.md:2: %s" % (added, self.HIT))
        self.assertIn("Rewrite the named commits", result.stderr)
        self.git("commit", "-q", "--no-verify", "--allow-empty", "-m", "clean")
        self.assert_clean(self.scan("--range", "HEAD~1..HEAD"))

    def test_an_added_path_and_an_unapproved_source_stay_reported_after_their_removal(self):
        self.commit("secretbox-notes.md", "clean\n")
        path = self.head()
        self.git("mv", "secretbox-notes.md", "notes.md")
        self.git("commit", "-q", "--no-verify", "-m", "rename")
        self.write_lock(UNAPPROVED_URL)
        self.git("add", "web/package-lock.json")
        self.git("commit", "-q", "--no-verify", "-m", "lock")
        lock = self.head()
        self.git("rm", "-q", "web/package-lock.json")
        self.git("commit", "-q", "--no-verify", "-m", "remove the lock")
        result = self.scan_range()
        self.assertEqual(result.returncode, 1)
        lines = result.stdout.splitlines()
        self.assertEqual(len(lines), 2, result.stdout)
        self.assertEqual(lines[0], "commit %s secretbox-notes.md:path: %s" % (path, self.HIT))
        self.assertRegex(lines[1], r"^commit %s web/package-lock\.json:\d+: unapproved npm source$" % lock)

    def test_taking_back_the_deletion_of_a_published_line_adds_nothing(self):
        self.commit("old.md", "an old note on secretbox\n")
        self.git("update-ref", "refs/remotes/origin/master", "HEAD")
        self.git("rm", "-q", "old.md")
        self.git("commit", "-q", "--no-verify", "-m", "delete")
        self.git("revert", "--no-edit", "HEAD")
        self.assert_clean(self.scan_range())

    def test_a_merge_answers_only_for_what_no_parent_has(self):
        self.git("checkout", "-q", "-b", "side")
        self.commit("side.md", "clean side\n")
        self.commit("shared.md", "first line\nsecond line, side\nthird line\n")
        side = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("checkout", "-q", "topic")
        self.commit("shared.md", "first line\nsecond line, topic\nthird line\n")
        topic = self.git("rev-parse", "HEAD").stdout.strip()
        merge = self.merge_commit({"side.md": "clean side\n", "plain.md": "a plain note\nput in on secretbox\n",
                                   "shared.md": "first line\nresolved on secretbox\nthird line\n",
                                   "extra.md": "extra on secretbox\n"}, topic, side)
        self.commit("shared.md", "first line\nresolved\nthird line\n")
        self.commit("plain.md", "a plain note\n")
        self.git("rm", "-q", "extra.md")
        self.git("commit", "-q", "--no-verify", "-m", "clean up")
        self.assert_lines(self.scan_range(), *("commit %s %s: %s" % (merge[:9], where, self.HIT)
                                               for where in ("extra.md:1", "plain.md:2", "shared.md:2")))

    def test_a_merged_branch_is_named_by_its_own_commit(self):
        self.git("checkout", "-q", "-b", "side")
        self.commit("side.md", "on secretbox\n")
        added = self.head()
        self.commit("side.md", "clean\n")
        side = self.git("rev-parse", "HEAD").stdout.strip()
        self.git("checkout", "-q", "topic")
        self.commit("topic.md", "clean\n")
        self.merge_commit({"side.md": "clean\n"}, "HEAD", side)
        self.assert_lines(self.scan_range(), "commit %s side.md:1: %s" % (added, self.HIT))

    def test_a_criss_cross_history_does_not_answer_for_the_base_again(self):
        """Two merge bases: `git merge-base` names one of them, and the commits of the other are published too."""
        sides = {}
        for side in ("left", "right"):
            self.git("reset", "-q", "--hard", self.base)
            self.commit(side + ".md", "on secretbox\n")
            self.commit(side + ".md", side + "\n")
            self.commit_as(author=("Test User", COMPANY_EMAIL))
            sides[side] = self.git("rev-parse", "HEAD").stdout.strip()
        self.merge_commit({"left.md": "left\n"}, sides["right"], sides["left"])
        self.git("update-ref", "refs/remotes/origin/master", "HEAD")
        self.merge_commit({}, sides["left"], sides["right"])
        self.assertEqual(len(self.git("merge-base", "--all", "origin/master", "HEAD").stdout.split()), 2)
        self.commit("topic.md", "clean\n")
        self.assert_clean(self.scan_range())

    def test_each_version_of_the_license_bundle_is_held_to_its_own_manifest(self):
        bundle = test_privacy_check.PrivacyCheckIntegrationTests.write_public_attribution_bundle
        bundle(self)
        self.git("add", "harmony")
        self.git("commit", "-q", "--no-verify", "-m", "bundle")
        bundle(self, "Rewritten.\nContact: %s\n" % test_privacy_check.PUBLIC_ATTRIBUTION_EMAIL)
        self.git("add", "harmony")
        self.git("commit", "-q", "--no-verify", "-m", "update the bundle")
        self.assert_clean(self.scan_range())
        notice = "harmony/native/ssh/licenses/sample-1.0.0/LICENSE-MIT"
        pinned = (self.repo / notice).read_text()
        self.commit(notice, pinned + "And %s\n" % COMPANY_EMAIL)
        unpinned = self.head()
        self.commit(notice, pinned)
        self.assert_lines(self.scan_range(), "commit %s %s:3: email" % (unpinned, notice))

    def test_the_tagger_of_a_merged_tag_is_an_identity_too(self):
        data = ("tree x\nauthor A <a@gmail.com> 1 +0000\ncommitter C <c@gmail.com> 1 +0000\nmergetag object y\n"
                " tag v1\n tagger T <%s> 1 +0000\n \n note\n\nauthor of <nothing@gmail.com>\n" % COMPANY_EMAIL)
        self.assertEqual(list(pc.commit_identities(data.encode())),
                         [("author", "A", "a@gmail.com"), ("committer", "C", "c@gmail.com"), ("tagger", "T", COMPANY_EMAIL)])

    def test_a_blob_used_again_is_read_once(self):
        text = "clean\nreused on secretbox\n"
        self.commit("a.md", text)
        first = self.head()
        self.commit("a.md", "clean\n")
        self.commit("b.md", text)
        second = self.head()
        self.git("rm", "-q", "b.md")
        self.git("commit", "-q", "--no-verify", "-m", "remove")
        self.commit("a.md", text)
        third = self.head()
        self.commit("a.md", "clean again\n")
        blob = self.git("rev-parse", first + ":a.md").stdout.strip().encode()
        read = []
        original = pc.raw_objects

        def counted(oids, kind):
            read.extend(oids if kind == b"blob" else ())
            return original(oids, kind)

        commits = self.git("rev-list", "--reverse", "origin/master..HEAD").stdout.split()
        ctx = (str(self.repo), ["secretbox"], set(), {"secretbox": ["private-words.txt"]}, {}, None, (), None, set(),
               {}, None, None, {})
        with patch.object(pc, "ROOT", str(self.repo)), patch.object(pc, "raw_objects", counted), \
                patch.dict(os.environ, {"PERSONA_PRIVACY_JOBS": "1"}):
            found = pc.history_problems(commits, self.base, ctx, set())
        self.assertEqual(read.count(blob), 1)
        self.assertEqual([(commit[:9], path, line) for commit, path, line, _, _ in found],
                         [(first, "a.md", 2), (second, "b.md", 2), (third, "a.md", 2)])


if __name__ == "__main__":
    unittest.main()

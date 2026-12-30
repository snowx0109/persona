import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import { errorText } from "../../lib/api";
import { Button, cx, Loading } from "../../ui/atoms";
import { Icon } from "../../ui/icons";
import { Pull } from "./DeliveryOverview";
import { readFileDiff, type Diff, type FileDiff, type Hunk } from "./delivery";
import { reasonText } from "./words";

const SOURCES = ["branch", "commits", "session", "uncommitted", "branch_ref", "commit"] as const;
/** So few files are shown open. */
const OPEN_FILES = 3;
/** Lines drawn at once; the rest of a long file is one press away. */
const LINES = 400;

export function DiffTab({ id, manager, diff }: { id: string; manager?: string; diff: Diff }) {
  const { recorded } = diff;
  const pulls = [...recorded.prs, ...(diff.pr ? [diff.pr] : [])];
  if (!pulls.length && recorded.pr_url) pulls.push({ url: recorded.pr_url });
  const source = SOURCES.find((s) => s === diff.source);
  const branch = diff.branch || recorded.branch;
  const any = branch || pulls.length || recorded.commits.length;
  return (
    <div className="xd-sections">
      {any ? (
        <section>
          <h3>{t("xiumi-projects.delivery_recorded")}</h3>
          <ul className="xd-pulls">
            {branch && <li className="xd-pull"><Icon name="git-branch" size={14} /><code>{branch}</code></li>}
            {recorded.commits.map((c) => <li key={c} className="xd-pull"><Icon name="circle" size={14} /><code title={c}>{c.slice(0, 9)}</code></li>)}
            {pulls.map((pr) => <Pull key={pr.url} pr={pr} />)}
          </ul>
        </section>
      ) : null}
      {diff.state === "ok" ? (
        <section>
          <h3>
            {t("xiumi-projects.delivery_files", { count: diff.files.length })}
            <Counts added={diff.added} deleted={diff.deleted} />
          </h3>
          {source && <p className="xp-muted">{t(`xiumi-projects.delivery_source_${source}`, { base: diff.base || "–", commit: (diff.commit ?? "").slice(0, 9) })}</p>}
          {diff.files_truncated && <p className="xd-warn">{t("xiumi-projects.delivery_files_truncated")}</p>}
          <ul className="xd-files">
            {diff.files.map((file) => <FileRow key={file.path} id={id} manager={manager} diff={diff} file={file} start={diff.files.length <= OPEN_FILES} />)}
          </ul>
        </section>
      ) : (
        <p className="xp-empty">
          {diff.state === "empty" ? t("xiumi-projects.delivery_diff_empty") : diff.state === "unbound" ? t("xiumi-projects.delivery_diff_unbound") : reasonText(diff.state)}
          {diff.state !== "empty" && any ? <><br />{t("xiumi-projects.delivery_diff_recorded")}</> : null}
        </p>
      )}
    </div>
  );
}

function Counts({ added, deleted }: { added: number; deleted: number }) {
  return <span className="xd-counts"><ins>+{added}</ins> <del>−{deleted}</del></span>;
}

function FileRow({ id, manager, diff, file, start }: { id: string; manager?: string; diff: Diff; file: FileDiff; start: boolean }) {
  const [open, setOpen] = useState(start && !file.deferred);
  const [whole, setWhole] = useState<FileDiff>();
  const [error, setError] = useState<string>();
  const stop = useRef<AbortController>(undefined);
  useEffect(() => () => stop.current?.abort(), []);

  const load = () => {
    stop.current?.abort();
    const running = (stop.current = new AbortController());
    setError(undefined);
    readFileDiff(id, manager, diff, file, running.signal).then(
      (got) => {
        if (running.signal.aborted) return;
        if (got) setWhole(got);
        else setError(t("xiumi-projects.delivery_file_gone"));
      },
      (e: unknown) => {
        if (!running.signal.aborted) setError(errorText(e));
      },
    );
  };
  const toggle = () => {
    if (!open && file.deferred && !whole) load();
    setOpen(!open);
  };
  const shown = whole ?? file;
  return (
    <li className="xd-file">
      <button type="button" className="xd-file-head" aria-expanded={open} onClick={toggle}>
        <span className={cx("xp-chevron", open && "xp-chevron-open")}><Icon name="chevron-right" size={14} /></span>
        <code>{file.old_path && file.old_path !== file.path ? `${file.old_path} → ${file.path}` : file.path}</code>
        {file.generated && <span className="xp-tag">{t("xiumi-projects.delivery_file_generated")}</span>}
        {!file.withheld && <Counts added={file.added} deleted={file.deleted} />}
      </button>
      {open && (
        error ? (
          <div role="alert" className="xp-notice"><span>{error}</span><Button icon="retry" onClick={load}>{t("xiumi-projects.retry")}</Button></div>
        ) : file.deferred && !whole ? (
          <Loading />
        ) : (
          <FileBody file={shown} />
        )
      )}
    </li>
  );
}

function FileBody({ file }: { file: FileDiff }) {
  const [room, setRoom] = useState(LINES);
  if (file.withheld) return <p className="xd-file-note">{t("xiumi-projects.delivery_file_withheld")}</p>;
  if (file.binary) return <p className="xd-file-note">{t("xiumi-projects.delivery_file_binary")}</p>;
  const rows = rowsOf(file.hunks ?? []);
  return (
    <>
      {rows.length > 0 ? (
        <div className="xd-diff" tabIndex={0} role="region" aria-label={file.path}>
          <table>
            <tbody>
              {rows.slice(0, room).map((row, i) => (
                <tr key={i} data-mark={row.mark}>
                  <td>{row.old}</td>
                  <td>{row.now}</td>
                  <td>{row.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        !file.truncated && <p className="xd-file-note">{t("xiumi-projects.delivery_file_no_lines")}</p>
      )}
      {rows.length > room && <button type="button" className="xp-more" onClick={() => setRoom(room + LINES * 5)}>{t("xiumi-projects.show_more", { count: rows.length - room })}</button>}
      {file.truncated && <p className="xd-file-note">{t("xiumi-projects.delivery_file_truncated")}</p>}
    </>
  );
}

interface DiffRow {
  mark: "hunk" | "add" | "del" | "same" | "note";
  text: string;
  old?: number;
  now?: number;
}

/** The hunks as numbered rows. The mark stays in the text, so a copied line is still a diff's. */
export function rowsOf(hunks: readonly Hunk[]): DiffRow[] {
  const rows: DiffRow[] = [];
  for (const hunk of hunks) {
    let old = hunk.old_start;
    let now = hunk.new_start;
    rows.push({ mark: "hunk", text: `@@ −${old} +${now} @@ ${hunk.header ?? ""}`.trimEnd() });
    for (const text of hunk.lines ?? []) {
      if (text.startsWith("+")) rows.push({ mark: "add", text, now: now++ });
      else if (text.startsWith("-")) rows.push({ mark: "del", text, old: old++ });
      else if (text.startsWith("\\")) rows.push({ mark: "note", text });
      else rows.push({ mark: "same", text, old: old++, now: now++ });
    }
  }
  return rows;
}

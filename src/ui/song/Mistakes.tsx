import type { SongIssue } from "../../shared/api";

/** A file that Studio cannot use as it is: what is wrong, where, and how to fix it. */
export function Mistakes({
  what,
  issues,
  text,
}: {
  what: "song" | "scene" | "video";
  issues: readonly SongIssue[];
  /** To show the lines with mistakes. */
  text: string;
}) {
  const lines = text.split(/\r?\n/);
  return (
    <section className="song-broken" data-testid={`${what}-broken`}>
      <h1>
        This {what} has {issues.length === 1 ? "a mistake" : `${issues.length} mistakes`}
      </h1>
      <p className="muted">
        Studio has not changed the file. Fix it in a text editor and save it: this page checks it again by
        itself.
      </p>
      <IssueList issues={issues} lines={lines} />
    </section>
  );
}

export function IssueList({ issues, lines = [] }: { issues: readonly SongIssue[]; lines?: string[] }) {
  return (
    <ol>
      {issues.map((issue, i) => (
        <li key={i}>
          <strong>{issue.message}</strong> {issue.hint}
          <p className="mono">
            {issue.file}
            {issue.line ? `, line ${issue.line}` : ""}
          </p>
          {issue.line && lines[issue.line - 1]?.trim() ? <pre>{lines[issue.line - 1]!.trim()}</pre> : null}
        </li>
      ))}
    </ol>
  );
}

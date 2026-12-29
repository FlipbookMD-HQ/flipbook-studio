import { useMutation } from "@tanstack/react-query";
import { ErrorNotice } from "../screens/Shell";
import { asApiError } from "./editing";

/** US-62: work that was not saved last time. Nothing else can happen before the user chooses. */
export function Unsaved({
  what,
  savedAt,
  changed,
  problem,
  discard,
  onChoose,
}: {
  what: "song" | "video";
  savedAt: string;
  /** The files that also changed since then, with both versions. */
  changed: { name: string; disk: string; mine: string }[];
  /** Why the work cannot be restored. */
  problem: string | null;
  discard: () => Promise<unknown>;
  onChoose: (choice: "mine" | "file") => void;
}) {
  const remove = useMutation({ mutationFn: discard, onSuccess: () => onChoose("file") });
  return (
    <section data-testid={`${what}-unsaved`}>
      <h1>You have unsaved work in this {what}</h1>
      <p>
        Studio kept a copy from <time dateTime={savedAt}>{new Date(savedAt).toLocaleString()}</time>.
        {changed.length
          ? ` The ${changed.map(({ name }) => name).join(" and the ")} file has also changed since then. Compare both versions and choose which one to keep.`
          : ` Restore it to go on where you stopped. The ${what} file stays as it is until you save.`}
      </p>
      {changed.map(({ name, disk, mine }) => (
        <div className="conflict-compare" key={name}>
          <div>
            <h2>The {name} file</h2>
            <pre className="disk-version" data-testid="disk-version">
              {disk || "(empty)"}
            </pre>
          </div>
          <div>
            <h2>Your unsaved work</h2>
            <pre className="disk-version" data-testid="local-version">
              {mine}
            </pre>
          </div>
        </div>
      ))}
      {problem ? <p className="field-error">{problem}</p> : null}
      {remove.error ? <ErrorNotice error={asApiError(remove.error)} /> : null}
      <div className="song-choice">
        <button
          type="button"
          className="primary"
          disabled={problem !== null}
          onClick={() => onChoose("mine")}
        >
          Restore my work
        </button>
        <button type="button" disabled={remove.isPending} onClick={() => remove.mutate()}>
          Discard my work
        </button>
      </div>
    </section>
  );
}

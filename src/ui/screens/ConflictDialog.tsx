import { useEffect, useRef, useState } from "react";
import type { SlideDraft } from "../../shared/api";

export interface DiskVersion {
  draft: SlideDraft;
  hash: string;
}

/**
 * FILE_CONFLICT: the slide changed on disk. Nothing is lost silently: Overwrite keeps the
 * user's draft, Reload is labelled as discarding it, and Copy puts the draft on the clipboard.
 */
export function ConflictDialog({
  disk,
  mine,
  onOverwrite,
  onReload,
  onCancel,
}: {
  disk: DiskVersion | null;
  mine: SlideDraft;
  onOverwrite: (hash: string) => void;
  onReload: (disk: DiskVersion) => void;
  onCancel: () => void;
}) {
  return (
    <VersionsDialog
      what="slide"
      disk={disk?.draft.markdown ?? null}
      mine={mine.markdown}
      reloadLabel="Reload (discard my changes)"
      onOverwrite={() => disk && onOverwrite(disk.hash)}
      onReload={() => disk && onReload(disk)}
      onCancel={onCancel}
    />
  );
}

/** Shows both texts of something that changed on disk, and lets the user choose. */
export function VersionsDialog({
  what,
  disk,
  mine,
  reloadLabel,
  reloadProblem,
  onOverwrite,
  onReload,
  onCancel,
}: {
  what: "slide" | "song" | "scene";
  /** Null when it is no longer on disk, or not read yet. */
  disk: string | null;
  mine: string;
  reloadLabel: string;
  /** Why the version on disk cannot be used. */
  reloadProblem?: string | undefined;
  onOverwrite: () => void;
  onReload: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(mine);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  }

  return (
    <dialog ref={dialog} className="dialog conflict" aria-labelledby="conflict-title" onCancel={onCancel}>
      <h2 id="conflict-title">Changed on disk</h2>
      <p>
        A newer change was saved on disk after you opened this {what}. Compare the version on disk with your
        local edits and choose what to keep.
      </p>
      <div className="conflict-compare">
        <div>
          <h3>Version on disk</h3>
          {disk !== null ? (
            <pre className="disk-version" data-testid="disk-version">
              {disk || "(empty)"}
            </pre>
          ) : (
            <p className="hint">The {what} is no longer on disk, so it can only be saved over.</p>
          )}
        </div>
        <div>
          <h3>Your local edits</h3>
          <pre className="disk-version" data-testid="local-version">
            {mine || "(empty)"}
          </pre>
        </div>
      </div>
      {copied === "copied" ? (
        <p className="hint" role="status">
          Your text is on the clipboard.
        </p>
      ) : null}
      {copied === "failed" ? (
        <p className="error" role="alert">
          Could not copy. Select the text in the editor and copy it by hand.
        </p>
      ) : null}
      {reloadProblem ? <p className="hint">{reloadProblem}</p> : null}
      <div className="actions">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" onClick={copy}>
          Copy my text
        </button>
        <button type="button" disabled={disk === null || Boolean(reloadProblem)} onClick={onReload}>
          {reloadLabel}
        </button>
        <button type="button" className="primary" disabled={disk === null} onClick={onOverwrite}>
          Overwrite with mine
        </button>
      </div>
    </dialog>
  );
}

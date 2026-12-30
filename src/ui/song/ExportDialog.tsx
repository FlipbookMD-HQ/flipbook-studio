import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Part } from "@flipbook-md/score/browser";
import type { SongExport, SongIssue } from "../../shared/api";
import { exportSong, getSongExport } from "../api";
import { ErrorNotice } from "../screens/Shell";
import { type ExportSource, useExport } from "./exporting";
import { tooLoudBy } from "./mix";
import type { Player } from "./player";

const WHAT: Record<string, string> = {
  wav: "the audio",
  mid: "the notes, for other music programs",
  json: "the timing, for Flipbook Motion",
};

/** US-73: writes the saved song as audio, notes and timing. It says before what will be in them. */
export function ExportDialog({
  id,
  parts,
  solo,
  source,
  player,
  onClose,
}: {
  id: string;
  parts: readonly Part[];
  solo: readonly string[];
  /** The song on the screen. It cannot change while this window is open. */
  source: ExportSource;
  player: Player;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { peak } = useSyncExternalStore(player.subscribe, () => player.level);
  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
  }, []);
  const { dirty, away } = source;
  const {
    state: step,
    busy,
    start,
    close,
  } = useExport({
    ...{ source, onClose },
    begin: (hash) => exportSong(id, hash),
    running: async () => (await getSongExport(id)).job,
  });
  const muted = parts.filter((part) => part.mute);
  const alone = parts.filter((part) => solo.includes(part.id));
  const over = tooLoudBy(peak);
  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby="export-title"
      data-testid="song-export"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 id="export-title">Export this song</h2>
      {step.at === "done" ? null : (
        <>
          <p>You get the audio, the notes and the timing. They replace the files of the last export.</p>
          <ul className="export-notes" data-testid="export-notes">
            {dirty ? <li>Your unsaved changes are saved first.</li> : null}
            {muted.length ? (
              <li>Muted, so missing from the export: {muted.map((part) => part.id).join(", ")}.</li>
            ) : null}
            {alone.length ? (
              <li>Solo does not change the export: every part that is not muted is in it.</li>
            ) : null}
            {over ? (
              <li>The song is {over.toFixed(1)} dB too loud, so all of it is turned down by that much.</li>
            ) : null}
          </ul>
        </>
      )}
      <div role="status" data-testid="export-state">
        {step.at === "saving" ? (
          <p>{away ? "Studio is not answering. Trying to save again…" : "Saving the song…"}</p>
        ) : null}
        {step.at === "making" ? (
          <p>{step.total && step.done === step.total ? "Writing the files…" : "Making the music…"}</p>
        ) : null}
        {step.at === "cancelled" ? (
          <p>
            The export was cancelled. If there were files from an earlier export, they are still complete.
          </p>
        ) : null}
        {step.at === "done" ? <p>The song is exported. These files are in your workspace:</p> : null}
      </div>
      {step.at === "making" && step.done ? (
        <progress aria-label="Export" value={step.done} max={step.total} />
      ) : busy ? (
        <progress aria-label="Export" />
      ) : null}
      {step.at === "making" && step.job ? (
        <p className="muted">You can close this window. The export goes on without it.</p>
      ) : null}
      {step.at === "failed" ? <ErrorNotice error={step.error} /> : null}
      {step.at === "done" ? <Finished result={step} /> : null}
      <div className="actions">
        <button type="button" onClick={close}>
          {busy ? "Cancel the export" : step.at === "ready" ? "Cancel" : "Close"}
        </button>
        {step.at === "making" && step.job ? (
          <button type="button" onClick={onClose}>
            Close this window
          </button>
        ) : null}
        {busy ? null : (
          <button type="button" className="primary" onClick={start}>
            {step.at === "done" ? "Export again" : dirty ? "Save and export" : "Export"}
          </button>
        )}
      </div>
    </dialog>
  );
}

function Finished({ result: { files, warnings } }: { result: SongExport }) {
  return (
    <>
      <ul className="export-files" data-testid="export-files">
        {files.map((file) => (
          <li key={file}>
            <code>{file}</code> <span className="muted">{WHAT[file.split(".").at(-1)!]}</span>
          </li>
        ))}
      </ul>
      <ExportWarnings warnings={warnings} />
    </>
  );
}

export function ExportWarnings({ warnings }: { warnings: readonly SongIssue[] }) {
  if (!warnings.length) return null;
  return (
    <ul className="export-notes" data-testid="export-warnings">
      {warnings.map(({ code, message, hint }, i) => (
        <li key={`${code} ${i}`}>
          {message} {hint}
        </li>
      ))}
    </ul>
  );
}

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Part } from "@flipbook-md/score/browser";
import type { ApiError, JobEvent, SongExport } from "../../shared/api";
import { ApiRequestError, cancelJob, exportSong, followJob, getSongExport } from "../api";
import { ErrorNotice } from "../screens/Shell";
import { tooLoudBy } from "./mix";
import type { Player } from "./player";

const WHAT: Record<string, string> = {
  wav: "the audio",
  mid: "the notes, for other music programs",
  json: "the timing, for Flipbook Motion",
};

type Step =
  | { at: "ready" | "saving" | "cancelled" }
  /** Without a job, it is only starting. Parts of the song are counted. */
  | { at: "making"; job: string | null; done: number; total: number }
  | { at: "done"; result: SongExport }
  | { at: "failed"; error: ApiError };

/** How to save the song on the screen before it is exported. */
export interface ExportSource {
  /** The song's fingerprint in the file. */
  hash: string;
  dirty: boolean;
  /** Studio does not answer. */
  away: boolean;
  /** Resolves when it is saved or refused. A conflict is shown by the page. */
  save(signal: AbortSignal): Promise<{ hash: string; conflict: boolean; error: ApiError | null }>;
  /** The song file is not the one that was opened. */
  changedOutside(): void;
}

/** US-73: writes the saved song as audio, notes and timing. It says before what will be in them. */
export function ExportDialog({
  id,
  parts,
  solo,
  source: { hash, dirty, away, save, changedOutside },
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
  const stop = useRef<AbortController | null>(null);
  const [step, setStep] = useState<Step>({ at: "ready" });
  const { peak } = useSyncExternalStore(player.subscribe, () => player.level);
  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
    // Only this page stops following. The export itself goes on.
    return () => stop.current?.abort();
  }, []);

  const start = () =>
    run(async (signal) => {
      let wanted = hash;
      if (dirty) {
        setStep({ at: "saving" });
        const saved = await save(signal);
        if (saved.conflict) return onClose(); // The window that compares both versions is open now.
        if (saved.error) return setStep({ at: "failed", error: saved.error });
        wanted = saved.hash;
      }
      signal.throwIfAborted();
      setStep({ at: "making", job: null, done: 0, total: 0 });
      return (await exportSong(id, wanted)).jobId;
    });

  /** Starts an export, or joins one, and shows how it goes until it ends. */
  async function run(begin: (signal: AbortSignal) => Promise<string | void>) {
    const { signal } = (stop.current = new AbortController());
    try {
      const job = await begin(signal);
      if (!job) return;
      // Cancelled while it was starting.
      if (signal.aborted) return void (await cancelJob(job));
      let last: JobEvent | undefined;
      await followJob(
        job,
        (event) => {
          last = event;
          if (event.type === "progress") {
            setStep({ at: "making", job, done: event.done, total: event.total });
          } else if (event.type === "done") {
            setStep({ at: "done", result: { files: event.files, warnings: event.warnings ?? [] } });
          } else if (event.type === "failed") setStep({ at: "failed", error: event.error });
          else setStep({ at: "cancelled" });
        },
        signal,
      );
      if (!last || last.type === "progress") throw new TypeError("The connection ended.");
    } catch (failure) {
      if (signal.aborted) return;
      const error: ApiError =
        failure instanceof ApiRequestError
          ? failure.error
          : {
              code: "INTERNAL",
              message: "Studio is not answering. Check that it is running, then try again.",
            };
      if (error.code !== "FILE_CONFLICT") return setStep({ at: "failed", error });
      changedOutside();
      onClose();
    }
  }

  useEffect(() => {
    // An export that was started before this window opened, for example in a page that was closed.
    getSongExport(id)
      .then(({ job }) => job?.state === "running" && !stop.current && void run(() => Promise.resolve(job.id)))
      .catch(() => {});
    // Once: later exports are started here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const busy = step.at === "saving" || step.at === "making";
  const muted = parts.filter((part) => part.mute);
  const alone = parts.filter((part) => solo.includes(part.id));
  const over = tooLoudBy(peak);
  const cancel = () => {
    if (step.at === "making" && step.job) {
      // The export itself tells when it has stopped.
      return void cancelJob(step.job).catch((failure: Error) =>
        setStep({
          at: "failed",
          error:
            failure instanceof ApiRequestError
              ? failure.error
              : { code: "INTERNAL", message: "Studio is not answering, so the export may still go on." },
        }),
      );
    }
    stop.current!.abort();
    setStep({ at: "cancelled" });
  };
  const close = () => (busy ? cancel() : onClose());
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
      {step.at === "done" ? <Finished result={step.result} /> : null}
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
          <button type="button" className="primary" onClick={() => void start()}>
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
      {warnings.length ? (
        <ul className="export-notes" data-testid="export-warnings">
          {warnings.map((warning) => (
            <li key={warning.code}>
              {warning.message} {warning.hint}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Part } from "@flipbook-md/score/browser";
import type { ApiError, SongExport } from "../../shared/api";
import { ApiRequestError, exportSong } from "../api";
import { ErrorNotice } from "../screens/Shell";
import { tooLoudBy } from "./mix";
import type { Player } from "./player";
import type { SongSaver } from "./saving";

const WHAT: Record<string, string> = {
  wav: "the audio",
  mid: "the notes, for other music programs",
  json: "the timing, for Flipbook Motion",
};

type Step =
  | { at: "ready" | "saving" | "making" | "cancelled" }
  | { at: "done"; result: SongExport }
  | { at: "failed"; error: ApiError };

/** US-73: writes the saved song as audio, notes and timing. It says before what will be in them. */
export function ExportDialog({
  id,
  text,
  parts,
  solo,
  saver,
  player,
  onClose,
}: {
  id: string;
  /** The song on the screen. It cannot change while this window is open. */
  text: string;
  parts: readonly Part[];
  solo: readonly string[];
  saver: SongSaver;
  player: Player;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stop = useRef<AbortController | null>(null);
  const [step, setStep] = useState<Step>({ at: "ready" });
  const { saved, away } = useSyncExternalStore(saver.subscribe, saver.getState);
  const sound = useSyncExternalStore(player.subscribe, () => player.sound);
  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
    return () => stop.current?.abort();
  }, []);

  async function start() {
    const { signal } = (stop.current = new AbortController());
    try {
      if (saver.getState().saved.text !== text) {
        setStep({ at: "saving" });
        const { conflict, error } = await saver.saveNow(text, signal);
        if (conflict) return onClose(); // The window that compares both versions is open now.
        if (error) {
          saver.dismiss();
          return setStep({ at: "failed", error });
        }
      }
      setStep({ at: "making" });
      setStep({ at: "done", result: await exportSong(id, saver.getState().saved.hash, signal) });
    } catch (failure) {
      if (signal.aborted) return setStep({ at: "cancelled" });
      const error: ApiError =
        failure instanceof ApiRequestError
          ? failure.error
          : {
              code: "INTERNAL",
              message: "Studio is not answering. Check that it is running, then try again.",
            };
      if (error.code !== "FILE_CONFLICT") return setStep({ at: "failed", error });
      saver.changedOutside();
      onClose();
    }
  }

  const busy = step.at === "saving" || step.at === "making";
  const dirty = saved.text !== text;
  const muted = parts.filter((part) => part.mute);
  const alone = parts.filter((part) => solo.includes(part.id));
  const over = tooLoudBy(sound?.peak ?? 0);
  const close = () => (busy ? stop.current!.abort() : onClose());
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
        {step.at === "making" ? <p>Making the music…</p> : null}
        {step.at === "cancelled" ? (
          <p>
            The export was cancelled. If there were files from an earlier export, they are still complete.
          </p>
        ) : null}
        {step.at === "done" ? <p>The song is exported. These files are in your workspace:</p> : null}
      </div>
      {busy ? <progress aria-label="Export" /> : null}
      {step.at === "failed" ? <ErrorNotice error={step.error} /> : null}
      {step.at === "done" ? <Finished result={step.result} /> : null}
      <div className="actions">
        <button type="button" onClick={close}>
          {busy ? "Cancel the export" : step.at === "ready" ? "Cancel" : "Close"}
        </button>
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

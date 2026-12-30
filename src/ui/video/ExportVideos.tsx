import { useEffect, useRef, useState } from "react";
import type { ExportJob, ExportStep, ExportVideoRequest, SongIssue } from "../../shared/api";
import { exportVideo, getVideoExports } from "../api";
import { ErrorNotice } from "../screens/Shell";
import { ExportWarnings } from "../song/ExportDialog";
import { type ExportSource, useExport } from "../song/exporting";
import type { ExportWish } from "./SendToDeck";
import type { ProjectHashes } from "./versions";

type Format = ExportVideoRequest["formats"][number];
const FORMATS: readonly (readonly [Format, string, string])[] = [
  ["9x16", "Vertical", "9:16, 1080 × 1920"],
  ["16x9", "Horizontal", "16:9, 1920 × 1080"],
];
const MAKING: Record<ExportStep, string> = {
  song: "Making the music",
  "9x16": "Drawing the vertical video",
  "16x9": "Drawing the horizontal video",
};

/** US-88: writes the saved scene as finished videos, with its song. */
export function ExportVideos({
  id,
  source,
  isSilent,
  onSound,
  wish,
  onSend,
  onClose,
}: {
  id: string;
  source: ExportSource<ProjectHashes>;
  /** The project has a song that the scene does not name, so the videos would have no sound. */
  isSilent: boolean;
  /** Lets the scene name its song. */
  onSound: () => void;
  /** What to start with, when another window asked for this export. */
  wish: ExportWish | null;
  /** US-74: puts one of the videos in a deck. */
  onSend: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [formats, setFormats] = useState<readonly Format[]>(wish?.formats ?? ["9x16", "16x9"]);
  const [quality, setQuality] = useState<ExportVideoRequest["quality"]>(wish?.quality ?? "high");
  /** Null until it is known. */
  const [missing, setMissing] = useState<readonly SongIssue[] | null>(null);
  /** An export that ended while this window was closed. */
  const [last, setLast] = useState<ExportJob | null>(null);
  const look = async () => {
    const info = await getVideoExports(id);
    setMissing(info.missing);
    if (info.job?.state !== "running") setLast(info.job);
    return info.job;
  };
  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
  }, []);
  const { state, busy, start, close } = useExport({
    ...{ source, onClose },
    begin: ({ scene, song }) =>
      exportVideo(id, { sceneHash: scene, songHash: song, formats: [...formats], quality }),
    running: look,
  });
  const { dirty, away } = source;
  const isRunning = state.at === "making" && state.job !== null;
  const { step, done, total } = state.at === "making" ? state : { step: undefined, done: 0, total: 0 };

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby="video-export-title"
      data-testid="video-export"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 id="video-export-title">Export the videos</h2>
      {busy || state.at === "done" ? null : (
        <>
          <p>You get finished videos with sound. They replace the ones of the last export.</p>
          <fieldset className="plain export-choice">
            <legend>Videos</legend>
            {FORMATS.map(([format, name, size]) => (
              <label key={format} className="choice">
                <input
                  type="checkbox"
                  checked={formats.includes(format)}
                  onChange={(event) =>
                    setFormats(
                      FORMATS.map(([other]) => other).filter((other) =>
                        other === format ? event.target.checked : formats.includes(other),
                      ),
                    )
                  }
                />{" "}
                {name} <span className="muted">{size}</span>
              </label>
            ))}
          </fieldset>
          <label className="field">
            <span>Quality</span>
            <select
              value={quality}
              onChange={(event) => setQuality(event.target.value as ExportVideoRequest["quality"])}
            >
              <option value="high">Best, ready to publish</option>
              <option value="small">Smaller file, for a deck or a message</option>
            </select>
          </label>
          <ul className="export-notes" data-testid="video-export-notes">
            {dirty ? <li>Your unsaved changes are saved first.</li> : null}
            {isSilent ? (
              <li>
                The scene does not use its song yet, so the videos have no sound.{" "}
                <button type="button" onClick={onSound}>
                  Use the song
                </button>
              </li>
            ) : null}
          </ul>
        </>
      )}
      {missing?.length && !busy ? (
        <section className="error-notice" role="alert" data-testid="video-export-missing">
          <p>Before the first export, this computer needs something. Install it, then check again.</p>
          <ul>
            {missing.map(({ code, message, hint }) => (
              <li key={code}>
                {message} <code>{hint.replace(/^Run: /, "")}</code>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              setMissing(null);
              look().catch(() => setMissing(missing));
            }}
          >
            Check again
          </button>
        </section>
      ) : null}
      <div role="status" data-testid="video-export-state">
        {state.at === "saving" ? (
          <p>{away ? "Studio is not answering. Trying to save again…" : "Saving the video…"}</p>
        ) : null}
        {state.at === "making" ? <p>{step ? `${MAKING[step]}…` : "Starting…"}</p> : null}
        {state.at === "cancelled" ? (
          <p>The export was cancelled. Earlier videos that were not replaced are still complete.</p>
        ) : null}
        {state.at === "done" ? <p>The videos are finished. They are in your workspace:</p> : null}
      </div>
      {step && done ? (
        <p className="export-progress">
          <progress aria-label="Export" value={done} max={total} /> {Math.floor((100 * done) / total)}%
        </p>
      ) : busy ? (
        <progress aria-label="Export" />
      ) : null}
      {isRunning ? (
        <p className="muted">You can close this window or this page. The export goes on.</p>
      ) : null}
      {state.at === "failed" ? <ErrorNotice error={state.error} /> : null}
      {state.at === "done" || state.at === "failed" || state.at === "cancelled" ? (
        <>
          {state.files.length && state.at !== "done" ? <p>This was finished before:</p> : null}
          <Files files={state.files} />
        </>
      ) : null}
      {state.at === "done" ? <ExportWarnings warnings={state.warnings} /> : null}
      {state.at === "ready" && last ? <LastExport job={last} /> : null}
      <div className="actions">
        <button type="button" onClick={close}>
          {busy ? "Cancel the export" : state.at === "ready" ? "Cancel" : "Close"}
        </button>
        {isRunning ? (
          <button type="button" onClick={onClose}>
            Close this window
          </button>
        ) : null}
        {state.at === "done" ? (
          <button type="button" onClick={onSend}>
            Send to a deck
          </button>
        ) : null}
        {busy ? null : (
          <button
            type="button"
            className="primary"
            disabled={!formats.length || Boolean(missing?.length)}
            onClick={start}
          >
            {state.at === "done" ? "Export again" : dirty ? "Save and export" : "Export"}
          </button>
        )}
      </div>
    </dialog>
  );
}

const Files = ({ files }: { files: readonly string[] }) =>
  files.length ? (
    <ul className="export-files" data-testid="video-export-files">
      {files.map((file) => (
        <li key={file}>
          <code>{file}</code>{" "}
          <span className="muted">
            {file.endsWith("-9x16.mp4") ? "the vertical video" : "the horizontal video"}
          </span>
        </li>
      ))}
    </ul>
  ) : null;

function LastExport({ job: { state, files, warnings, error } }: { job: ExportJob }) {
  return (
    <section data-testid="last-export">
      <h3>
        The last export {state === "done" ? "is finished" : state === "failed" ? "failed" : "was cancelled"}
      </h3>
      {error ? <p>{error.message}</p> : null}
      <Files files={files} />
      <ExportWarnings warnings={warnings ?? []} />
    </section>
  );
}

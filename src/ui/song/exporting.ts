import { useEffect, useRef, useState } from "react";
import type { ApiError, ExportJob, ExportStep, JobEvent, SongIssue } from "../../shared/api";
import { ApiRequestError, cancelJob, followJob } from "../api";

export type ExportState =
  | { at: "ready" | "saving" }
  /** Without a job, it is only starting. `step` is there for videos. */
  | { at: "making"; job: string | null; step?: ExportStep; done: number; total: number }
  | { at: "cancelled"; files: string[] }
  | { at: "done"; files: string[]; warnings: SongIssue[] }
  /** `files` were finished before the mistake. */
  | { at: "failed"; error: ApiError; files: string[] };

/** How to save the work on the screen before it is exported. `Hash` is the fingerprint of the files. */
export interface ExportSource<Hash = string> {
  hash: Hash;
  dirty: boolean;
  /** Studio does not answer. */
  away: boolean;
  /** Resolves when it is saved or refused. A conflict is shown by the page. */
  save(signal: AbortSignal): Promise<{ hash: Hash; conflict: boolean; error: ApiError | null }>;
  /** A file is not the one that was opened. */
  changedOutside(): void;
}

const away = (message: string): ApiError => ({ code: "INTERNAL", message });

/** US-73, US-88: starts an export, follows it, and finds one that runs already. For songs and videos. */
export function useExport<Hash>({
  source: { hash, dirty, save, changedOutside },
  begin,
  running,
  onClose,
}: {
  source: ExportSource<Hash>;
  /** Starts it for the saved version. */
  begin: (hash: Hash) => Promise<{ jobId: string }>;
  /** The export that runs, or was the last one. */
  running: () => Promise<ExportJob | null>;
  onClose: () => void;
}) {
  const stop = useRef<AbortController | null>(null);
  /** The last request that is still on its way. */
  const starting = useRef<Promise<unknown>>(Promise.resolve());
  const [state, setState] = useState<ExportState>({ at: "ready" });

  const start = () =>
    run(async (signal) => {
      let wanted = hash;
      if (dirty) {
        setState({ at: "saving" });
        const saved = await save(signal);
        if (saved.conflict) return onClose(); // The window that compares both versions is open now.
        if (saved.error) return setState({ at: "failed", error: saved.error, files: [] });
        wanted = saved.hash;
      }
      signal.throwIfAborted();
      setState({ at: "making", job: null, done: 0, total: 0 });
      // One that was cancelled before it had started is stopped first, or it would be in the way.
      await starting.current;
      signal.throwIfAborted();
      const started = begin(wanted);
      starting.current = started
        .then(({ jobId }) => (signal.aborted ? cancelJob(jobId) : null))
        .catch(() => {});
      return (await started).jobId;
    });

  /** Starts an export, or joins one, and shows how it goes until it ends. */
  async function run(begin: (signal: AbortSignal) => Promise<string | void>) {
    const { signal } = (stop.current = new AbortController());
    try {
      const job = await begin(signal);
      if (!job) return;
      // Cancelled while it was starting: `starting` stops it.
      if (signal.aborted) return;
      let last: JobEvent | undefined;
      await followJob(
        job,
        (event) => {
          last = event;
          if (event.type === "progress") {
            const { step, done, total } = event;
            setState({ at: "making", job, done, total, ...(step ? { step } : {}) });
          } else if (event.type === "done")
            setState({ at: "done", files: event.files, warnings: event.warnings ?? [] });
          else if (event.type === "failed")
            setState({ at: "failed", error: event.error, files: event.files ?? [] });
          else setState({ at: "cancelled", files: event.files });
        },
        signal,
      );
      if (!last || last.type === "progress") throw new TypeError("The connection ended.");
    } catch (failure) {
      if (signal.aborted) return;
      const error =
        failure instanceof ApiRequestError
          ? failure.error
          : away("Studio is not answering. Check that it is running, then try again.");
      if (error.code !== "FILE_CONFLICT") return setState({ at: "failed", error, files: [] });
      changedOutside();
      onClose();
    }
  }

  useEffect(() => {
    // An export that was started before this window opened, for example in a page that was closed.
    running()
      .then((job) => job?.state === "running" && !stop.current && void run(() => Promise.resolve(job.id)))
      .catch(() => {});
    // Only this page stops following. The export itself goes on.
    return () => stop.current?.abort();
    // Once: later exports are started here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const busy = state.at === "saving" || state.at === "making";
  const cancel = () => {
    if (state.at === "making" && state.job) {
      // The export itself tells when it has stopped.
      return void cancelJob(state.job).catch((failure: Error) =>
        setState({
          at: "failed",
          files: [],
          error:
            failure instanceof ApiRequestError
              ? failure.error
              : away("Studio is not answering, so the export may still go on."),
        }),
      );
    }
    stop.current!.abort();
    setState({ at: "cancelled", files: [] });
  };
  return {
    ...{ state, busy, start: () => void start() },
    /** Escape and the first button: stops an export, or closes the window. */
    close: () => (busy ? cancel() : onClose()),
  };
}

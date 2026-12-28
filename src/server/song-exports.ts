import path from "node:path";
import { Worker } from "node:worker_threads";
import type { Issue, Score } from "@flipbook-md/score";
import type { SongExport } from "../shared/api.js";
import { StudioError } from "./errors.js";
import { resolveOutputDir } from "./paths.js";
import type { ExportAnswer, ExportWork } from "./song-export.worker.js";
import { invalidSong, readSong } from "./songs.js";

// US-73: writes a song's audio, notes and timing map, the same files as the CLI.

/** Built, the worker is a file beside main.js. In tests, it is the source file. */
const WORKER = new URL(
  import.meta.url.endsWith(".ts") ? "./song-export.worker.ts" : "./song-export.worker.js",
  import.meta.url,
);
/** The steps of an export (see song-export.worker.ts). */
const [MAKING, CANCELLED] = [0, 2];

const cancelled = () => new StudioError(409, "CANCELLED", "The export was cancelled.");

/**
 * Makes and writes the files in another thread. A cancelled export stops at once while the music
 * is made. While files are written, the thread itself puts everything back first.
 */
function run(worker: URL, score: Score, dir: string, signal: AbortSignal): Promise<ExportAnswer> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    const step = new Int32Array(new SharedArrayBuffer(4));
    const workerData: ExportWork = { score, dir, step: step.buffer };
    const thread = new Worker(worker, { workerData, execArgv: [] });
    let answer: ExportAnswer | undefined;
    let failure: Error | undefined;
    const cancel = () => {
      if (Atomics.compareExchange(step, 0, MAKING, CANCELLED) === MAKING) void thread.terminate();
      else thread.postMessage("cancel");
    };
    signal.addEventListener("abort", cancel, { once: true });
    thread.once("message", (message: ExportAnswer) => (answer = message));
    thread.once("error", (error: Error) => (failure = error));
    // Only now is it certain that the thread writes nothing more.
    thread.once("exit", () => {
      signal.removeEventListener("abort", cancel);
      if (answer) resolve(answer);
      else reject(signal.aborted ? cancelled() : (failure ?? new Error("The export stopped too early.")));
    });
  });
}

export class SongExports {
  /** The folders that are being written, and how to stop that. */
  readonly #running = new Map<string, { stop: AbortController; done: Promise<unknown> }>();

  constructor(
    private readonly log: (line: string) => void,
    /** Test seam: another worker, for example one that finds a full disk. */
    private readonly worker = WORKER,
  ) {}

  /** POST /api/songs/:id/export. Exports the version with this fingerprint, and no other. */
  async start(root: string, id: string, hash: string, signal: AbortSignal): Promise<SongExport> {
    const song = await readSong(root, id);
    const { file } = song;
    if (song.hash !== hash) {
      const message = "This song changed outside Studio since you opened it.";
      const details = { currentHash: song.hash };
      throw new StudioError(409, "FILE_CONFLICT", message, { path: file, details });
    }
    if (!song.score) throw invalidSong(song.issues);
    // Songs that are single files share a folder, so each one gets its own place in `build`.
    const shown = song.kind === "project" ? `${song.path}/build` : `build/${song.title}`;
    const dir = await resolveOutputDir(root, shown);
    // An export that was just cancelled may still be putting the earlier files back.
    const busy = this.#running.get(dir);
    if (busy) await Promise.race([busy.done, new Promise((resolve) => setTimeout(resolve, 1000))]);
    if (this.#running.has(dir)) {
      throw new StudioError(409, "JOB_RUNNING", "This song is already being exported.", { path: file });
    }
    const stop = new AbortController();
    const work = run(this.worker, song.score, dir, AbortSignal.any([signal, stop.signal]));
    const done = work.then(
      () => void this.#running.delete(dir),
      () => void this.#running.delete(dir),
    );
    this.#running.set(dir, { stop, done });
    try {
      const answer = await work;
      if ("issues" in answer) throw this.#explain(answer.issues, dir, shown);
      const files = answer.files.map((name) => `${shown}/${path.basename(name)}`);
      return { files, warnings: answer.warnings };
    } catch (error) {
      if (error instanceof StudioError) throw error;
      this.log(`EXPORT_FAILED ${(error as Error).stack ?? String(error)}`);
      const message = "The export stopped. Your earlier files are still there. Try again.";
      throw new StudioError(500, "EXPORT_FAILED", message, { path: shown });
    }
  }

  #explain(issues: Issue[], dir: string, shown: string): StudioError {
    const [first] = issues;
    if (first?.code !== "WRITE_FAILED") return invalidSong(issues);
    const reason = first.message.replace(JSON.stringify(dir), JSON.stringify(shown));
    const message = `${reason} ${first.hint} Your earlier files are still there.`;
    return new StudioError(500, "WRITE_FAILED", message, { path: shown });
  }

  /** Studio is closing. Waits until no file is half replaced. */
  async close(): Promise<void> {
    const all = [...this.#running.values()];
    for (const { stop } of all) stop.abort();
    await Promise.all(all.map(({ done }) => done));
  }
}

import path from "node:path";
import { Worker } from "node:worker_threads";
import type { Issue, Score } from "@flipbook-md/score";
import type { ExportJob, SongExport } from "../shared/api.js";
import { StudioError } from "./errors.js";
import type { JobHooks, JobRegistry } from "./jobs.js";
import { resolveOutputDir } from "./paths.js";
import type { ExportAnswer, ExportProgress, ExportWork } from "./song-export.worker.js";
import { invalidSong, readSong } from "./songs.js";

// US-73: writes a song's audio, notes and timing map, the same files as the CLI.

/** Built, the worker is a file beside main.js. In tests, it is the source file. */
const WORKER = new URL(
  import.meta.url.endsWith(".ts") ? "./song-export.worker.ts" : "./song-export.worker.js",
  import.meta.url,
);
/** The steps of an export (see song-export.worker.ts). */
const [MAKING, CANCELLED] = [0, 2];

/** How long a new export waits for the one before: one that was cancelled, or that may be ending. */
const [TIDY_MS, ENDING_MS] = [15_000, 1000];

/** A song without mistakes, and the folder that it names its recordings from. */
export interface SongSource {
  score: Score;
  project: string;
}

const cancelled = () => new StudioError(409, "CANCELLED", "The export was cancelled.");

/**
 * Makes and writes the files in another thread. A cancelled export stops at once while the music
 * is made. While files are written, the thread itself puts everything back first.
 */
function run(
  worker: URL,
  { score, project }: SongSource,
  dir: string,
  { signal, onProgress }: JobHooks,
): Promise<ExportAnswer> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    const step = new Int32Array(new SharedArrayBuffer(4));
    const workerData: ExportWork = { score, project, dir, step: step.buffer };
    const thread = new Worker(worker, { workerData, execArgv: [] });
    let answer: ExportAnswer | undefined;
    let failure: Error | undefined;
    const cancel = () => {
      if (Atomics.compareExchange(step, 0, MAKING, CANCELLED) === MAKING) void thread.terminate();
      else thread.postMessage("cancel");
    };
    signal.addEventListener("abort", cancel, { once: true });
    thread.on("message", (message: ExportAnswer | ExportProgress) => {
      if ("done" in message) onProgress(message);
      else answer = message;
    });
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
  readonly #running = new Map<
    string,
    { stop: AbortController; signal: AbortSignal; done: Promise<unknown> }
  >();

  constructor(
    private readonly log: (line: string) => void,
    /** Test seam: another worker, for example one that finds a full disk. */
    private readonly worker = WORKER,
  ) {}

  /**
   * POST /api/songs/:id/export. Exports the version with this fingerprint, and no other. The job goes
   * on when the page is closed.
   */
  async start(root: string, id: string, hash: string, jobs: JobRegistry): Promise<ExportJob> {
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
    await this.waitFor(dir);
    this.mustBeFree(dir, file);
    const { score, project } = song;
    return jobs.start(
      { deckId: id, preset: "song", format: "song", outputDir: shown },
      score.parts.length,
      async (hooks) => {
        try {
          return {
            outputDir: shown,
            ...(await this.hold(dir, hooks, (hooks) => this.write({ score, project }, dir, shown, hooks))),
          };
        } catch (error) {
          if (!hooks.signal.aborted) throw error;
          return { outputDir: shown, files: [], cancelled: true };
        }
      },
      // `write` explains every failure.
      (error) => (error as StudioError).toJSON(),
    );
  }

  /** A cancelled export may still be tidying up, which a slow computer needs seconds for. */
  async waitFor(dir: string): Promise<void> {
    const busy = this.#running.get(dir);
    if (!busy) return;
    const patience = busy.signal.aborted ? TIDY_MS : ENDING_MS;
    await Promise.race([busy.done, new Promise((resolve) => setTimeout(resolve, patience).unref())]);
  }

  /**
   * US-88: a song and its videos share a folder, so only one of them is exported at a time. Two
   * requests can wait together, so this comes right before `hold`, with nothing to wait for between.
   */
  mustBeFree(dir: string, shown: string): void {
    if (this.#running.has(dir)) {
      throw new StudioError(409, "JOB_RUNNING", "This project is already being exported.", { path: shown });
    }
  }

  /** Keeps a folder for this work until it ends. Closing Studio stops the work. */
  hold<T>(dir: string, hooks: JobHooks, work: (hooks: JobHooks) => Promise<T>): Promise<T> {
    const stop = new AbortController();
    const signal = AbortSignal.any([hooks.signal, stop.signal]);
    const all = work({ ...hooks, signal });
    const free = () => void this.#running.delete(dir);
    this.#running.set(dir, { stop, signal, done: all.then(free, free) });
    return all;
  }

  /** Makes and writes the files. The folder must be held. */
  async write(song: SongSource, dir: string, shown: string, hooks: JobHooks): Promise<SongExport> {
    try {
      const answer = await run(this.worker, song, dir, hooks);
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

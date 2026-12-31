import { parentPort, workerData } from "node:worker_threads";
import { audioIn, type Issue, renderScore, type Score, ScoreError, writeTrack } from "@flipbook-md/score";

// US-73: makes and writes one song in its own thread, because the engine's call blocks.
// It imports packages only, so that Node can also run this file without building it.

export interface ExportWork {
  score: Score;
  /** The project folder, for its recordings. */
  project: string;
  dir: string;
  /** One number that both threads can change: one of the steps below. */
  step: SharedArrayBuffer;
}
export type ExportAnswer = { files: string[]; warnings: Issue[] } | { issues: Issue[] };
/** US-82: the parts of the song that are ready. */
export interface ExportProgress {
  done: number;
  total: number;
}

const { score, project, dir, step } = workerData as ExportWork;
const [MAKING, WRITING] = [0, 1];

try {
  const track = await renderScore(score, { onProgress: answer, audio: audioIn(project) });
  // From here on, this thread must not be stopped from outside: files are being replaced.
  // If the export was cancelled a moment ago, nothing is written at all.
  if (Atomics.compareExchange(new Int32Array(step), 0, MAKING, WRITING) === MAKING) {
    const cancel = new AbortController();
    parentPort!.once("message", () => cancel.abort(new Error("Cancelled")));
    const { files } = await writeTrack(track, dir, { signal: cancel.signal });
    answer({ files, warnings: track.warnings });
  }
} catch (error) {
  if (!(error instanceof ScoreError)) throw error;
  answer({ issues: error.issues });
} finally {
  parentPort!.close();
}

function answer(message: ExportAnswer | ExportProgress) {
  parentPort!.postMessage(message);
}

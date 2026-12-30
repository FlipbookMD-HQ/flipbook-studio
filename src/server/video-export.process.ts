import fs from "node:fs/promises";
import { checkExport, exportScene, type Issue, MotionError, type Quality } from "@flipbook-md/motion";

// US-88 (tech-spec D96): Motion's own exporter, in a process of its own, so that Studio stays usable.
// It imports packages only, so that Node can also run this file without building it.

export type VideoFormat = "9x16" | "16x9";
export type VideoWork =
  /** Finds out what an export needs, and does not have. */
  | { do: "check" }
  | {
      do: "export";
      /** The scene in a copy of the project that nobody changes. */
      scene: string;
      outputDir: string;
      formats: VideoFormat[];
      quality: Quality;
      /** The folder with the copy and the unfinished videos. */
      temporary: string;
    };
export type VideoAnswer =
  | { missing: Issue[] }
  | { warnings: Issue[]; errors: Issue[] }
  | { cancelled: true }
  /** The scene cannot be exported at all. */
  | { issues: Issue[] };
export interface VideoProgress {
  step: VideoFormat;
  done: number;
  total: number;
}

const PROGRESS_MS = 200;
const stop = new AbortController();
let temporary: string | null = null;
let started = false;

process.on("message", (message: VideoWork | "cancel") => {
  if (message === "cancel") return stop.abort();
  if (started) return;
  started = true;
  void work(message).then(
    async (answer) => {
      // Without Studio, nobody else tidies up.
      if (!process.connected) await leave(0);
      process.send!(answer, () => process.exit(0));
    },
    async (error: unknown) => {
      console.error(error);
      await leave(1);
    },
  );
});
async function leave(code: number): Promise<never> {
  if (!process.connected && temporary)
    await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
  process.exit(code);
}
// Studio stopped suddenly.
process.on("disconnect", () => {
  stop.abort();
  if (!started) process.exit(0);
});
// Ctrl+C in the terminal reaches this process too. Studio then cancels it in the right order.
process.on("SIGINT", () => {});
process.on("SIGTERM", () => stop.abort());

async function work(work: VideoWork): Promise<VideoAnswer> {
  if (work.do === "check") return { missing: await checkExport() };
  ({ temporary } = work);
  const { scene, outputDir, formats, quality } = work;
  let last = 0;
  try {
    const result = await exportScene(scene, {
      ...{ outputDir, formats, quality, signal: stop.signal },
      onProgress({ format, done, total }) {
        const now = performance.now();
        if (now - last < PROGRESS_MS && done !== total) return;
        last = now;
        if (process.connected) process.send!({ step: format, done, total } satisfies VideoProgress);
      },
    });
    if (result.cancelled) return { cancelled: true };
    return { warnings: result.warnings, errors: result.errors };
  } catch (error) {
    if (error instanceof MotionError) return { issues: error.issues };
    throw error;
  }
}

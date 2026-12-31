import { fork } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { filesOf, type Issue } from "@flipbook-md/motion";
import type { ExportJob, ExportVideoRequest, SongIssue, VideoExportsInfo } from "../shared/api.js";
import { trackFile } from "../shared/video.js";
import { StudioError } from "./errors.js";
import type { JobHooks, JobOutcome, JobRegistry } from "./jobs.js";
import { resolveInside, resolveOutputDir } from "./paths.js";
import type { SongExports } from "./song-exports.js";
import { WRITE_ERRORS } from "./songs.js";
import type { VideoAnswer, VideoFormat, VideoProgress, VideoWork } from "./video-export.process.js";
import { type ReadyVideo, videoForExport } from "./videos.js";

// US-88: writes the finished videos of a project, the same files as the CLI.

/** Built, the program is a file beside main.js. In tests, it is the source file. */
const PROGRAM = new URL(
  import.meta.url.endsWith(".ts") ? "./video-export.process.ts" : "./video-export.process.js",
  import.meta.url,
);
const FORMATS: readonly VideoFormat[] = ["9x16", "16x9"];
const NAMES: Record<VideoFormat, string> = {
  "9x16": "The vertical video (9:16)",
  "16x9": "The horizontal video (16:9)",
};
/** One video already keeps a computer busy. */
const MOST_AT_ONCE = 2;
/** A cancelled process gets this long to tidy up by itself. */
const PATIENCE_MS = 5000;

/** Only what programs need to start, to find their files and to draw. Never the keys of language models. */
const ENV = new Set(
  [
    ...["PATH", "PATHEXT", "HOME", "USER", "LANG", "TZ", "TMPDIR", "TEMP", "TMP"],
    ...["LD_LIBRARY_PATH", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "DISPLAY", "WAYLAND_DISPLAY"],
    ...["SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "USERPROFILE", "APPDATA", "LOCALAPPDATA"],
    ...["PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA"],
    ...["PLAYWRIGHT_BROWSERS_PATH", "PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH"],
  ].map((name) => name.toUpperCase()),
);
export const exportEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(
    Object.entries(env).filter(([name]) => ENV.has(name.toUpperCase()) || name.startsWith("LC_")),
  );

/** Runs the program once. Resolves only when it has ended, so it writes nothing more. */
function run(
  program: URL,
  work: VideoWork,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (progress: VideoProgress) => void } = {},
): Promise<VideoAnswer> {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(program), [], {
      env: exportEnv(process.env),
      execArgv: [],
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let answer: VideoAnswer | undefined;
    let words = "";
    let patience: NodeJS.Timeout | undefined;
    // It may have ended a moment ago.
    const send = (message: VideoWork | "cancel") => void (child.connected && child.send(message, () => {}));
    const cancel = () => {
      send("cancel");
      patience = setTimeout(() => child.kill("SIGKILL"), PATIENCE_MS);
    };
    const end = (failure?: Error) => {
      signal?.removeEventListener("abort", cancel);
      clearTimeout(patience);
      if (answer) resolve(answer);
      else if (signal?.aborted) resolve({ cancelled: true });
      else reject(failure ?? new Error(`The export process stopped. ${words.trim()}`));
    };
    child.stderr!.setEncoding("utf8").on("data", (text: string) => (words = (words + text).slice(-2000)));
    child.on("message", (message: VideoAnswer | VideoProgress) => {
      if ("step" in message) onProgress?.(message);
      else answer = message;
    });
    child.once("error", (error) => child.pid === undefined && end(error));
    child.once("close", () => end());
    send(work);
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
  });
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
const TEMPORARY = /^\.studio-(\d+)-/;
/** Removes what is left of an export when the whole computer stopped. */
async function sweep(dir: string): Promise<void> {
  for (const name of await fs.readdir(dir)) {
    const pid = Number(TEMPORARY.exec(name)?.[1]);
    if (pid && !isAlive(pid)) await fs.rm(path.join(dir, name), { recursive: true, force: true });
  }
}

const writeFailed = (shown: string, error: unknown) => {
  const code = (error as NodeJS.ErrnoException).code;
  if (
    !code ||
    code === "ENOENT" ||
    !(WRITE_ERRORS.has(code) || ["EEXIST", "ENOTDIR", "EISDIR"].includes(code))
  )
    return error;
  const message = `"${shown}" could not be written (${code}). Check the folder's permissions and free disk space.`;
  return new StudioError(500, "WRITE_FAILED", message, { path: shown });
};

export class VideoExports {
  #active = 0;
  #checking: Promise<Issue[]> | null = null;

  constructor(
    private readonly log: (line: string) => void,
    /** It also knows which folders are being written, and waits for them when Studio closes. */
    private readonly songs: SongExports,
    /** Test seam: another program, for example one that crashes. */
    private readonly program = PROGRAM,
  ) {}

  /** What an export needs and this computer does not have. Several pages can ask at once. */
  missing(): Promise<Issue[]> {
    this.#checking ??= run(this.program, { do: "check" })
      .then((answer) => ("missing" in answer ? answer.missing : []))
      .finally(() => (this.#checking = null));
    return this.#checking;
  }

  /** GET /api/videos/:id/exports */
  async info(id: string, jobs: JobRegistry, canExport: boolean): Promise<VideoExportsInfo> {
    const job = jobs.latest(id, "video");
    // Whoever only watches does not need to know, and must not start programs.
    return { job, missing: canExport && job?.state !== "running" ? await this.missing() : [] };
  }

  /** POST /api/videos/:id/exports. Exports the saved versions with these fingerprints, and no others. */
  async start(root: string, id: string, request: ExportVideoRequest, jobs: JobRegistry): Promise<ExportJob> {
    const since = new Date();
    const video = await videoForExport(root, id, request);
    const [missing] = await this.missing();
    if (missing) {
      const code = missing.code === "FFMPEG_MISSING" ? "FFMPEG_MISSING" : "CHROMIUM_MISSING";
      throw new StudioError(409, code, `${missing.message} ${missing.hint}`);
    }
    const shown = `${video.path}/build`;
    const dir = await resolveOutputDir(root, shown);
    await this.songs.waitFor(dir);
    // From here to the start nothing waits, so two requests cannot both pass.
    this.songs.mustBeFree(dir, shown);
    if (this.#active >= MOST_AT_ONCE) {
      const message = "Studio is already exporting two other videos. Wait until one of them is finished.";
      throw new StudioError(409, "JOB_RUNNING", message);
    }
    const formats = FORMATS.filter((format) => request.formats.includes(format));
    this.#active++;
    return jobs.start(
      { deckId: id, preset: request.quality, format: "scene", outputDir: shown },
      1,
      (hooks) =>
        this.songs
          .hold(dir, hooks, (hooks) => this.#export(video, { ...request, formats, since }, dir, shown, hooks))
          .finally(() => this.#active--),
      (error) => {
        if (error instanceof StudioError) return error.toJSON();
        this.log(`EXPORT_FAILED ${(error as Error).stack ?? String(error)}`);
        const message = "The export stopped. Your earlier files are still there. Try again.";
        return new StudioError(500, "EXPORT_FAILED", message, { path: shown }).toJSON();
      },
    );
  }

  async #export(
    video: ReadyVideo,
    {
      formats,
      quality,
      since,
    }: { formats: VideoFormat[]; quality: ExportVideoRequest["quality"]; since: Date },
    dir: string,
    shown: string,
    hooks: JobHooks,
  ): Promise<JobOutcome> {
    const { signal, onProgress } = hooks;
    onProgress({ step: video.score ? "song" : formats[0]!, done: 0, total: 1 });
    let made: string | undefined;
    let temporary: string;
    try {
      made = await fs.mkdir(dir, { recursive: true });
      await sweep(dir);
      // In the same folder, so that moving a finished video is one instant step.
      temporary = await fs.mkdtemp(path.join(dir, `.studio-${process.pid}-`));
    } catch (error) {
      throw writeFailed(shown, error);
    }
    try {
      const project = path.join(temporary, "project");
      const videos = path.join(temporary, "videos");
      const warnings: SongIssue[] = [];
      let answer: VideoAnswer | undefined;
      let failure: unknown;
      try {
        await copyProject(video, project);
        if (video.score) {
          const progress = (at: { done: number; total: number }) => onProgress({ ...at, step: "song" });
          const song = await this.songs.write({ score: video.score, project: video.root }, dir, shown, {
            signal,
            onProgress: progress,
          });
          warnings.push(...song.warnings);
          if (video.timing) await copyTrack(dir, "beats.json", project, video.timing);
        }
        signal.throwIfAborted();
        onProgress({ step: formats[0]!, done: 0, total: 1 });
        const scene = path.join(project, video.scene.file);
        const work: VideoWork = { do: "export", scene, outputDir: videos, formats, quality, temporary };
        answer = await run(this.program, work, { signal, onProgress });
      } catch (error) {
        // A song or a process that was stopped says so with an error.
        if (!signal.aborted) failure = (error as StudioError).code ? writeFailed(shown, error) : error;
      }
      // Also after a crash or a cancel: every video in this folder is complete.
      const files: string[] = [];
      const done = new Set<VideoFormat>();
      for (const format of formats) {
        const name = `${path.basename(video.scene.file, ".scene.yml")}-${format}.mp4`;
        try {
          // US-74: its date tells which version of the project it shows, also after a change meanwhile.
          await fs.utimes(path.join(videos, name), since, since);
          await fs.rename(path.join(videos, name), path.join(dir, name));
          files.push(`${shown}/${name}`);
          done.add(format);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") failure ??= writeFailed(shown, error);
        }
      }
      if (signal.aborted) return { outputDir: shown, files, cancelled: true };
      const hide = (text: string) => text.replaceAll(temporary, shown);
      const problems =
        answer && ("issues" in answer ? answer.issues : "errors" in answer ? answer.errors : []);
      if (failure || !answer || problems?.length || done.size < formats.length) {
        const [first] = problems ?? [];
        const isScene = answer && "issues" in answer;
        const failed = formats.filter((format) => !done.has(format)).map((format) => NAMES[format]);
        if (failure && !(failure instanceof StudioError))
          this.log(`EXPORT_FAILED ${(failure as Error).stack ?? String(failure)}`);
        const reason =
          failure instanceof StudioError
            ? failure.message
            : first
              ? hide(`${first.message} ${first.hint}`)
              : "The export stopped too early. Try again.";
        const code =
          failure instanceof StudioError ? failure.code : isScene ? "SCENE_INVALID" : "EXPORT_FAILED";
        const what =
          isScene || code === "SONG_INVALID" || !failed.length
            ? ""
            : `${failed.join(" and ")} could not be made. `;
        throw new StudioError(500, code, `${what}${reason}`, {
          path: (failure instanceof StudioError && failure.path) || first?.file || shown,
          details: { files, issues: problems ?? [] },
        });
      }
      if ("warnings" in answer) warnings.push(...answer.warnings.map(forStudio));
      return { outputDir: shown, files, warnings };
    } finally {
      await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
      // Only when it is empty, and was not there before.
      if (made) await fs.rmdir(dir).catch(() => {});
    }
  }
}

/** Motion's advice is for the command line. */
const forStudio = (issue: Issue): SongIssue =>
  issue.code === "VIDEO_TOO_LARGE_FOR_DECK" && issue.hint.includes("--quality")
    ? { ...issue, hint: "For a deck, export it as a smaller file." }
    : issue;

/** Copies the saved project, so that nothing that changes later gets into the videos. */
async function copyProject({ root, scene, score, timing }: ReadyVideo, target: string): Promise<void> {
  const put = async (file: string) => {
    const to = path.join(target, file);
    await fs.mkdir(path.dirname(to), { recursive: true });
    return to;
  };
  const copy = async (file: string) =>
    // Many disks can share the data of a copy, which takes no time and no room.
    fs.copyFile(await resolveInside(root, file), await put(file), fs.constants.COPYFILE_FICLONE);
  await fs.writeFile(await put(scene.file), scene.text);
  await fs.writeFile(
    await put("project.yml"),
    `version: 1\ntitle: Export\nscenes: [${JSON.stringify(scene.file)}]\n`,
  );
  for (const { src, type } of filesOf(scene.text)) if (type !== "timing") await copy(src);
  if (!score && timing) await copyTrack(root, timing, target, timing);
}

/** Copies a timing file with the sound that it names. */
async function copyTrack(from: string, timing: string, to: string, name: string): Promise<void> {
  const source = await resolveInside(from, timing);
  const { audio } = JSON.parse(await fs.readFile(source, "utf8")) as { audio?: { file?: string } };
  await fs.mkdir(path.dirname(path.join(to, name)), { recursive: true });
  await fs.copyFile(source, path.join(to, name));
  if (!audio?.file) return;
  const track = path.join(to, trackFile(name, audio.file));
  await fs.mkdir(path.dirname(track), { recursive: true });
  await fs.copyFile(
    await resolveInside(from, trackFile(timing, audio.file)),
    track,
    fs.constants.COPYFILE_FICLONE,
  );
}

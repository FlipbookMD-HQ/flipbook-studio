import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { hashBytes } from "@flipbook-md/core";
// Not from its entry for browsers, which has all of Three.js inside.
import {
  createProject,
  type FileInfo,
  filesOf,
  inspectFile,
  locate,
  MotionError,
  parseScene,
} from "@flipbook-md/motion";
import type { Score } from "@flipbook-md/score/browser";
import {
  type AddVideoFileResponse,
  type CreateVideoRequest,
  type OtherScene,
  type SaveVideoResponse,
  SONG_MAX_BYTES,
  type SongIssue,
  type VideoDetail,
  type VideoFile,
  type VideoSummary,
  type VideoText,
  type VideoTexts,
} from "../shared/api.js";
import { kindOfFile, knownOf, tooLargeFile, trackFile, VIDEO_FILES } from "../shared/video.js";
import { partUses } from "../shared/scene-parts.js";
import type { DraftKey } from "./drafts.js";
import { StudioError } from "./errors.js";
import { encodeDeckId, resolveInside } from "./paths.js";
import { ReplaceConflict, ReplaceFailed, replaceFiles } from "./replace-files.js";
import { findVideos, invalidSong, PROJECT_FILE, scoreEngine, WRITE_ERRORS } from "./songs.js";

// US-87: a Motion project with its scene and song, opened and saved as one (tech-spec D101).

type Which = "scene" | "song";
interface TextFile {
  absolute: string;
  /** Inside the project, with forward slashes. */
  file: string;
}
interface OpenVideo {
  id: string;
  relative: string;
  /** The project folder, without links. */
  root: string;
  title: string;
  otherScenes: TextFile[];
  issues: SongIssue[];
  scene: TextFile;
  song: TextFile | null;
}

/** The first problem, as one error. All of them are in its details. */
const invalidScene = (issues: SongIssue[]) =>
  new StudioError(422, "SCENE_INVALID", issues[0]?.message ?? "The scene has a mistake.", {
    ...(issues[0]?.file ? { path: issues[0].file } : {}),
    details: { issues },
  });

export async function findVideo(root: string, id: string) {
  const video = (await findVideos(root)).find((entry) => encodeDeckId(entry.relative) === id);
  if (!video) throw new StudioError(404, "VIDEO_NOT_FOUND", "This video is no longer in the workspace.");
  return video;
}

/** Finds the files of a project. Throws SCENE_INVALID when it does not lead to a scene. */
async function openVideo({
  relative,
  absolute,
  title,
}: {
  relative: string;
  absolute: string;
  title: string;
}): Promise<OpenVideo> {
  let found;
  try {
    found = await locate(absolute);
  } catch (error) {
    if (error instanceof MotionError) throw invalidScene(error.issues);
    throw error;
  }
  const { root, project, issues, scenes } = found;
  const [scene, ...more] = scenes;
  if (!scene) {
    const message = "The project has no scene.";
    const none = {
      code: "PROJECT_INVALID",
      message,
      hint: "Add a scene to the scenes list.",
      path: "scenes",
    };
    throw invalidScene(issues.length ? issues : [{ ...none, file: PROJECT_FILE }]);
  }
  const inProject = (file: string) => path.relative(root, file).split(path.sep).join("/");
  return {
    ...{ id: encodeDeckId(relative), relative, root, title, issues },
    otherScenes: more.map((absolute) => ({ absolute, file: inProject(absolute) })),
    scene: { absolute: scene, file: inProject(scene) },
    // Motion has already checked that the song is a file inside the project.
    song: project?.score ? { absolute: await resolveInside(root, project.score), file: project.score } : null,
  };
}

const checkSize = (bytes: number, which: Which) => {
  if (bytes > SONG_MAX_BYTES)
    throw new StudioError(413, "PAYLOAD_TOO_LARGE", `A ${which} can have at most 1 MB of text.`);
};
export function checkTexts({ scene, song }: VideoTexts): void {
  if (scene) checkSize(Buffer.byteLength(scene.text, "utf8"), "scene");
  if (song) checkSize(Buffer.byteLength(song.text, "utf8"), "song");
}

async function readText({ absolute, file }: TextFile, which: Which) {
  checkSize((await fs.stat(absolute)).size, which);
  const bytes = await fs.readFile(absolute);
  return { file, text: bytes.toString("utf8"), hash: hashBytes(bytes) };
}

/** Characters can be large, so each version of a file is looked at once. */
const inspected = new Map<string, { version: string; info: FileInfo }>();
const MOST_INSPECTED = 500;
/**
 * US-90: the files that this Studio has looked at for a scene that is open, saved or only kept as a
 * recovery copy. A page may show them, also while the scene on disk does not name them.
 */
const seen = new Set<string>();
const seenKey = (root: string, type: string, src: string) => JSON.stringify([root, type, src]);

async function versionOf(root: string, src: string): Promise<string> {
  try {
    const { mtimeMs, size } = await fs.stat(await resolveInside(root, src));
    return `${Math.round(mtimeMs)}-${size}`;
  } catch {
    return ""; // Missing, or outside the project: `inspectFile` explains it.
  }
}

/** The files that a scene uses. The timing file only counts when there is no song to open. */
async function filesFor(root: string, text: string, hasSong: boolean): Promise<VideoFile[]> {
  const uses = filesOf(text).filter(({ type }) => type !== "timing" || !hasSong);
  return Promise.all(
    uses.map(async (use) => {
      const version = await versionOf(root, use.src);
      const key = seenKey(root, use.type, use.src);
      if (use.type !== "timing") seen.add(key);
      const known = inspected.get(key);
      if (known && version && known.version === version) return { ...known.info, version };
      const info = await inspectFile(root, use);
      // A timing file also depends on the audio beside it.
      if (use.type !== "timing") {
        if (inspected.size >= MOST_INSPECTED) inspected.clear();
        inspected.set(key, { version, info });
      }
      return { ...info, version };
    }),
  );
}

/** US-86: the parts that a scene follows. A scene that cannot be read never keeps the first one closed. */
async function otherScene(from: TextFile): Promise<OtherScene> {
  const uses = await readText(from, "scene").then(
    ({ text }) => partUses(text),
    () => null,
  );
  return { file: from.file, parts: uses && [...new Set(uses.map(({ part }) => part))] };
}

/** Reads both files. A song with a mistake does not keep the scene from being checked. */
async function readVideo(video: OpenVideo, draft?: string) {
  const [scene, song, otherScenes] = await Promise.all([
    readText(video.scene, "scene"),
    video.song && readText(video.song, "song"),
    Promise.all(video.otherScenes.map(otherScene)),
  ]);
  const parsed = song ? (await scoreEngine()).parse(song.text, song.file) : undefined;
  const files = await filesFor(video.root, scene.text, song !== null);
  const known = knownOf(scene.file, files, parsed && parsed.score);
  // A picture that cannot be used is not a mistake in the scene: the scene opens without it.
  const checked = parseScene(scene.text, known, { skipBroken: true });
  // Work that is not saved yet can use other files.
  const more = draft === undefined ? [] : await filesFor(video.root, draft, song !== null);
  const isNew = ({ src, type }: VideoFile) => !files.some((file) => file.src === src && file.type === type);
  const detail: Omit<VideoDetail, "draft"> = {
    video: {
      ...{ id: video.id, path: video.relative, title: video.title },
      ...{ otherScenes, issues: video.issues },
    },
    scene: { ...scene, issues: checked.issues } satisfies VideoText,
    song: song && { ...song, issues: parsed!.issues },
    files: [...files, ...more.filter(isNew)],
  };
  return { detail, duration: checked.scene?.duration ?? parsed?.score?.duration ?? 0 };
}

/** GET /api/videos/:id. Mistakes are returned with their line, and nothing is changed. */
export const videoDetail = async (root: string, id: string, draft?: string) =>
  (await readVideo(await openVideo(await findVideo(root, id)), draft)).detail;

export async function listVideos(root: string): Promise<VideoSummary[]> {
  return Promise.all(
    (await findVideos(root)).map(async (entry): Promise<VideoSummary> => {
      const { relative, title } = entry;
      const base = { id: encodeDeckId(relative), path: relative, title };
      try {
        const { detail, duration } = await readVideo(await openVideo(entry));
        const { video, scene, song, files } = detail;
        const [first] = [
          ...[...video.issues, ...scene.issues, ...(song?.issues ?? [])],
          ...files.flatMap(({ problem }) => problem ?? []),
        ];
        return {
          ...base,
          duration,
          song: song?.file ?? null,
          error: first ? invalidScene([first]).toJSON() : null,
        };
      } catch (error) {
        const known = error instanceof StudioError;
        const unread = {
          code: "SCENE_INVALID",
          message: "The video cannot be read.",
          path: relative,
        } as const;
        return { ...base, duration: 0, song: null, error: known ? error.toJSON() : unread };
      }
    }),
  );
}

/** POST /api/videos: a new folder with Motion's example, which already plays. */
export async function createVideo(root: string, { name, title }: CreateVideoRequest): Promise<string> {
  const target = path.join(await fs.realpath(root), name);
  const taken = () => new StudioError(409, "VIDEO_EXISTS", `${name} already exists.`, { path: name });
  // Motion would use an empty folder. Studio always makes a new one, as it does for decks.
  if (await fs.lstat(target).catch(() => null)) throw taken();
  try {
    await createProject(target, { title });
  } catch (error) {
    if (!(error instanceof MotionError)) throw error;
    if (error.issues[0]?.code === "PROJECT_EXISTS") throw taken();
    throw new StudioError(
      500,
      "WRITE_FAILED",
      `Could not create ${name}. ${error.issues[0]?.message ?? ""}`.trim(),
      { path: name },
    );
  }
  return encodeDeckId(name);
}

/** The recovery copy of one video for one account. */
export async function videoDraftKey(root: string, id: string, user: string): Promise<DraftKey> {
  const { relative } = await findVideo(root, id);
  return { workspace: await fs.realpath(root), song: relative, user };
}

/** A saved project without mistakes, as it is exported. */
export interface ReadyVideo {
  path: string;
  /** The project folder, without links. */
  root: string;
  scene: { file: string; text: string };
  score: Score | null;
  /** The timing file that the scene names, if any. Without it, a video has no sound. */
  timing: string | null;
}
/** US-88: the versions with these fingerprints, when they can be exported. */
export async function videoForExport(
  root: string,
  id: string,
  hashes: { sceneHash: string; songHash: string | null },
): Promise<ReadyVideo> {
  const video = await openVideo(await findVideo(root, id));
  const { detail } = await readVideo(video);
  const { scene, song, files } = detail;
  const changed = [
    ...(scene.hash === hashes.sceneHash ? [] : [scene.file]),
    ...((song?.hash ?? null) === hashes.songHash ? [] : [song?.file ?? PROJECT_FILE]),
  ];
  if (changed.length) {
    const message = `${changed.join(" and ")} changed outside Studio since you opened it.`;
    throw new StudioError(409, "FILE_CONFLICT", message, { path: changed[0]! });
  }
  if (song?.issues.length) throw invalidSong(song.issues);
  const issues = [...video.issues, ...scene.issues, ...files.flatMap(({ problem }) => problem ?? [])];
  if (issues.length) throw invalidScene(issues);
  const score = song && (await scoreEngine()).parse(song.text, song.file).score;
  return {
    ...{ path: video.relative, root: video.root },
    ...{ scene: { file: scene.file, text: scene.text }, score: score ?? null },
    timing: filesOf(scene.text).find(({ type }) => type === "timing")?.src ?? null,
  };
}

/** US-74: a video that was exported from the project. */
export interface FinishedVideo {
  format: "9x16" | "16x9";
  /** Its name in the `build` folder. */
  file: string;
  absolute: string;
  bytes: number;
  /** Something that it is made of changed after it was exported. */
  isOld: boolean;
}
export async function finishedVideos(root: string, id: string) {
  const video = await openVideo(await findVideo(root, id));
  const { text } = await readText(video.scene, "scene");
  // With a song, the timing file is itself a result of the export.
  const uses = filesOf(text).filter(({ type }) => type !== "timing" || !video.song);
  const changed = async (file: string) => {
    try {
      return Math.floor((await fs.stat(await resolveInside(video.root, file))).mtimeMs);
    } catch {
      return 0;
    }
  };
  const sources = [PROJECT_FILE, video.scene.file, ...(video.song ? [video.song.file] : [])];
  const newest = Math.max(...(await Promise.all([...sources, ...uses.map(({ src }) => src)].map(changed))));
  const videos: FinishedVideo[] = [];
  for (const format of ["9x16", "16x9"] as const) {
    const file = `${path.posix.basename(video.scene.file, ".scene.yml")}-${format}.mp4`;
    const absolute = await resolveInside(video.root, `build/${file}`);
    const stat = await fs.stat(absolute).catch(() => null);
    if (stat?.isFile())
      videos.push({ format, file, absolute, bytes: stat.size, isOld: stat.mtimeMs < newest });
  }
  return { path: video.relative, title: video.title, videos };
}

/** Saves of one project go one after another, so two of them cannot mix their files. */
const saving = new Map<string, Promise<unknown>>();
async function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = saving.get(key) ?? Promise.resolve();
  const mine = before.catch(() => {}).then(work);
  saving.set(key, mine);
  try {
    return await mine;
  } finally {
    if (saving.get(key) === mine) saving.delete(key);
  }
}

/** PUT /api/videos/:id. Saves both files or none, and only over the versions they started from. */
export async function saveVideo(root: string, id: string, texts: VideoTexts): Promise<SaveVideoResponse> {
  checkTexts(texts);
  const entry = await findVideo(root, id);
  return inTurn(entry.absolute, () => save(entry, texts));
}

async function save(entry: Parameters<typeof openVideo>[0], texts: VideoTexts): Promise<SaveVideoResponse> {
  const video = await openVideo(entry);
  const { detail } = await readVideo(video);
  if (texts.song && !video.song)
    throw new StudioError(422, "SONG_INVALID", "This project has no song.", { path: PROJECT_FILE });
  const conflict = async (all: Which[]) => {
    const files = await Promise.all(
      all.map(async (which) => {
        const { file, hash } = await readText(video[which]!, which);
        return { which, file, currentHash: hash };
      }),
    );
    const names = files.map(({ file }) => file).join(" and ");
    return new StudioError(409, "FILE_CONFLICT", `${names} changed outside Studio since you opened it.`, {
      path: files[0]!.file,
      details: { files },
    });
  };
  const sent = (["scene", "song"] as const).filter((which) => texts[which]);
  const changed = sent.filter((which) => detail[which]!.hash !== texts[which]!.baseHash);
  if (changed.length) throw await conflict(changed);

  // The scene is checked against the song that comes with it, not against the last export.
  let score: Score | null | undefined;
  if (detail.song) {
    const { file, text } = detail.song;
    const parsed = (await scoreEngine()).parse(texts.song?.text ?? text, file);
    if (texts.song && parsed.issues.length) throw invalidSong(parsed.issues);
    ({ score } = parsed);
  }
  if (texts.scene) {
    const files = await filesFor(video.root, texts.scene.text, detail.song !== null);
    const known = knownOf(video.scene.file, files, score);
    const { issues } = parseScene(texts.scene.text, known, { skipBroken: true });
    if (issues.length) throw invalidScene(issues);
  }

  const whichOf = (absolute: string) => sent.find((which) => video[which]!.absolute === absolute)!;
  try {
    await replaceFiles(
      sent.map((which) => ({
        absolute: video[which]!.absolute,
        baseHash: texts[which]!.baseHash,
        data: Buffer.from(texts[which]!.text, "utf8"),
      })),
    );
  } catch (error) {
    if (error instanceof ReplaceConflict) throw await conflict([whichOf(error.absolute)]);
    if (error instanceof ReplaceFailed) {
      const { file } = video[whichOf(error.absolute)]!;
      const code = (error.cause as NodeJS.ErrnoException).code;
      if (code && WRITE_ERRORS.has(code))
        throw new StudioError(500, "WRITE_FAILED", `Could not write ${file}: ${code}. Nothing was changed.`, {
          path: file,
        });
    }
    throw error;
  }
  const hash = (which: Which) =>
    texts[which] ? hashBytes(Buffer.from(texts[which].text, "utf8")) : (detail[which]?.hash ?? null);
  return { scene: hash("scene")!, song: hash("song") };
}

const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".glb": "model/gltf-binary",
  ".json": "application/json",
  ".wav": "audio/wav",
};

/** A name that is safe in every system and in a scene. It keeps its ending. */
function safeName(name: string): string {
  const { name: stem, ext } = path.posix.parse(name.replaceAll("\\", "/"));
  const clean = stem
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "");
  return (clean.slice(0, 80) || "file") + ext.toLowerCase();
}

/** Checks a new file like the command line does, before it reaches the project. */
async function checkFile(name: string, type: "image" | "character", data: Buffer): Promise<void> {
  const place = await fs.mkdtemp(path.join(os.tmpdir(), "flipbook-file-"));
  try {
    await fs.writeFile(path.join(place, name), data);
    const { problem } = await inspectFile(place, { src: name, type });
    if (!problem) return;
    const isOther = problem.message.startsWith("The content of");
    throw new StudioError(
      isOther ? 415 : 422,
      isOther ? "ASSET_UNSUPPORTED" : "ASSET_DAMAGED",
      `${problem.message} ${problem.hint}`,
      { path: name },
    );
  } finally {
    await fs.rm(place, { recursive: true, force: true });
  }
}

/**
 * US-90, POST /api/videos/:id/files. Stores a picture or a character in `assets`. The same file is
 * stored once, and no other file is ever replaced.
 */
export async function addVideoFile(root: string, id: string, file: File): Promise<AddVideoFileResponse> {
  const entry = await findVideo(root, id);
  const type = kindOfFile(file.name);
  if (!type) {
    const all = Object.values(VIDEO_FILES).flatMap(({ endings }) => endings);
    throw new StudioError(
      415,
      "ASSET_UNSUPPORTED",
      `${path.basename(file.name)} cannot be used in a scene. Use one of these: ${all.join(", ")}.`,
    );
  }
  const large = tooLargeFile(type, file.size);
  if (large) throw new StudioError(413, "ASSET_TOO_LARGE", large);
  const name = safeName(file.name);
  const data = Buffer.from(await file.arrayBuffer());
  await checkFile(name, type, data);
  return inTurn(entry.absolute, async () => {
    const { root: project } = await openVideo(entry);
    const folder = await resolveInside(project, "assets");
    let stored: string;
    try {
      await fs.mkdir(folder, { recursive: true });
      stored = await store(folder, name, data);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code && WRITE_ERRORS.has(code))
        throw new StudioError(500, "WRITE_FAILED", `Could not write ${name}: ${code}.`, { path: name });
      throw error;
    }
    const src = `assets/${stored}`;
    const version = await versionOf(project, src);
    seen.add(seenKey(project, type, src));
    return { src, file: { ...(await inspectFile(project, { src, type })), version } };
  });
}

/** Writes a file under a free name, or finds the same one. Returns its name. */
async function store(folder: string, name: string, data: Buffer): Promise<string> {
  const { name: stem, ext } = path.parse(name);
  const others = await fs.readdir(folder);
  for (let i = 1; ; i++) {
    const wanted = i === 1 ? name : `${stem}-${i}${ext}`;
    // Some systems see "Robot.glb" and "robot.glb" as one file.
    const other = others.find((entry) => entry.toLowerCase() === wanted.toLowerCase());
    if (other) {
      const target = path.join(folder, other);
      const info = await fs.lstat(target);
      if (info.isFile() && info.size === data.length && data.equals(await fs.readFile(target))) return other;
      continue;
    }
    const target = path.join(folder, wanted);
    try {
      await fs.writeFile(target, data, { flag: "wx" });
      return wanted;
    } catch (error) {
      // Another program was faster.
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      await fs.rm(target, { force: true });
      throw error;
    }
  }
}

/**
 * GET /api/videos/:id/files/*. Only a file that the scene uses, or used while it was open here, and
 * only a whole one. Without a song, the scene also uses its timing file and the track beside it.
 */
export async function videoFile(root: string, id: string, src: string) {
  const video = await openVideo(await findVideo(root, id));
  const { text } = await readText(video.scene, "scene");
  const all = await filesFor(video.root, text, video.song !== null);
  const kind = kindOfFile(src);
  if (kind && !all.some((file) => file.src === src) && seen.has(seenKey(video.root, kind, src)))
    all.push({ ...(await inspectFile(video.root, { src, type: kind })), version: "" });
  const files = all.filter(({ problem }) => !problem);
  const isUsed = async ({ src: own, type }: VideoFile) =>
    own === src || (type === "timing" && src === (await trackOf(video.root, own)));
  const file = (await Promise.all(files.map(isUsed))).some(Boolean);
  const type = TYPES[path.extname(src).toLowerCase()];
  if (!file || !type) throw new StudioError(404, "ASSET_NOT_FOUND", "This video uses no such file.");
  return { absolute: await resolveInside(video.root, src), type };
}

/** The sound file of a timing file that Motion has checked. */
async function trackOf(root: string, timing: string): Promise<string> {
  const { audio } = JSON.parse(await fs.readFile(await resolveInside(root, timing), "utf8")) as {
    audio: { file: string };
  };
  return trackFile(timing, audio.file);
}

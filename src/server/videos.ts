import fs from "node:fs/promises";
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
  type CreateVideoRequest,
  type SaveVideoResponse,
  SONG_MAX_BYTES,
  type SongIssue,
  type VideoDetail,
  type VideoFile,
  type VideoSummary,
  type VideoText,
  type VideoTexts,
} from "../shared/api.js";
import { knownOf, trackFile } from "../shared/video.js";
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
  otherScenes: number;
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

async function findVideo(root: string, id: string) {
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
  const [scene] = scenes;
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
    otherScenes: scenes.length - 1,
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
      const key = JSON.stringify([root, use.type, use.src]);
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

/** Reads both files. A song with a mistake does not keep the scene from being checked. */
async function readVideo(video: OpenVideo) {
  const [scene, song] = await Promise.all([
    readText(video.scene, "scene"),
    video.song && readText(video.song, "song"),
  ]);
  const parsed = song ? (await scoreEngine()).parse(song.text, song.file) : undefined;
  const files = await filesFor(video.root, scene.text, song !== null);
  const known = knownOf(scene.file, files, parsed && parsed.score);
  // A picture that cannot be used is not a mistake in the scene: the scene opens without it.
  const checked = parseScene(scene.text, known, { skipBroken: true });
  const detail: Omit<VideoDetail, "draft"> = {
    video: {
      ...{ id: video.id, path: video.relative, title: video.title },
      ...{ otherScenes: video.otherScenes, issues: video.issues },
    },
    scene: { ...scene, issues: checked.issues } satisfies VideoText,
    song: song && { ...song, issues: parsed!.issues },
    files,
  };
  return { detail, duration: checked.scene?.duration ?? parsed?.score?.duration ?? 0 };
}

/** GET /api/videos/:id. Mistakes are returned with their line, and nothing is changed. */
export const videoDetail = async (root: string, id: string) =>
  (await readVideo(await openVideo(await findVideo(root, id)))).detail;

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

/**
 * GET /api/videos/:id/files/*. Only a file that the scene uses, and only a whole one. Without a song,
 * the scene also uses its timing file and the track beside it.
 */
export async function videoFile(root: string, id: string, src: string) {
  const video = await openVideo(await findVideo(root, id));
  const { text } = await readText(video.scene, "scene");
  const files = (await filesFor(video.root, text, video.song !== null)).filter(({ problem }) => !problem);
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

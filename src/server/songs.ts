import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FileConflictError, atomicWrite, hashBytes } from "@flipbook-md/core";
import { createSong, findScore, ScoreError } from "@flipbook-md/score";
import { createEngine, type Engine, type Issue } from "@flipbook-md/score/browser";
import { parse as parseYaml } from "yaml";
import {
  type ApiError,
  type CreateSongRequest,
  SONG_MAX_BYTES,
  type SongDetail,
  type SongSummary,
} from "../shared/api.js";
import { StudioError } from "./errors.js";
import { encodeDeckId, resolveInside } from "./paths.js";
import type { DraftKey } from "./song-drafts.js";
import { TMP_DIR } from "./workspace.js";

const PROJECT_FILE = "project.yml";
const SONG_FILE = ".score.yml";
const WRITE_ERRORS = new Set(["EACCES", "EPERM", "ENOSPC", "EROFS", "EDQUOT", "EISDIR", "EBUSY", "ENOENT"]);

/** A song's place in the workspace. Its ID is built like a deck's (data-model: DeckId). */
interface SongEntry {
  /** The project folder or the song file, relative to the workspace. */
  relative: string;
  /** The same place, without links. */
  absolute: string;
  kind: "project" | "single";
  title: string;
}

let engine: Promise<Engine> | undefined;
/** Score's engine, for its checks: the same ones, with the same messages, as in the CLI. */
function scoreEngine(): Promise<Engine> {
  engine ??= fs
    .readFile(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm")))
    .then((wasm) => createEngine(wasm));
  return engine;
}

/** The title and whether there is a song, from a project folder's `project.yml`. */
async function readProject(dir: string): Promise<{ title?: string; hasSong: boolean } | null> {
  const text = await fs.readFile(path.join(dir, PROJECT_FILE), "utf8").catch(() => null);
  if (text === null) return null;
  try {
    const data = parseYaml(text) as { title?: unknown; score?: unknown } | null;
    const title = typeof data?.title === "string" ? data.title.trim() : "";
    return { hasSong: data?.score != null, ...(title ? { title } : {}) };
  } catch {
    // It cannot be read, so it may have a song. Listing it shows the mistake.
    return { hasSong: true };
  }
}

/** Top-level songs only, as with decks: `*.score.yml` files, and folders whose project names one. */
async function findSongs(root: string): Promise<SongEntry[]> {
  const realRoot = await fs.realpath(root);
  const songs: SongEntry[] = [];
  for (const entry of await fs.readdir(realRoot, { withFileTypes: true })) {
    const { name } = entry;
    if (name.startsWith(".") || name === TMP_DIR) continue;
    let absolute: string;
    let stat;
    try {
      absolute = await resolveInside(realRoot, name);
      stat = await fs.stat(absolute);
    } catch {
      continue; // A broken link, or one that leaves the workspace.
    }
    if (stat.isFile() && name.endsWith(SONG_FILE)) {
      songs.push({ relative: name, absolute, kind: "single", title: name.slice(0, -SONG_FILE.length) });
    } else if (stat.isDirectory()) {
      const project = await readProject(absolute);
      if (project?.hasSong)
        songs.push({ relative: name, absolute, kind: "project", title: project.title ?? name });
    }
  }
  return songs.sort((a, b) => a.title.localeCompare(b.title));
}

export async function findSong(root: string, id: string): Promise<SongEntry> {
  const song = (await findSongs(root)).find((entry) => encodeDeckId(entry.relative) === id);
  if (!song) throw new StudioError(404, "SONG_NOT_FOUND", "This song is no longer in the workspace.");
  return song;
}

/** The first problem, as one error. All of them are in its details. */
export function invalidSong(issues: Issue[]): StudioError {
  const [first] = issues;
  return new StudioError(422, "SONG_INVALID", first?.message ?? "The song has a mistake.", {
    ...(first?.file ? { path: first.file } : {}),
    details: { issues },
  });
}

/** The song file. Throws SONG_INVALID when the project does not lead to one. */
async function songFile(root: string, song: SongEntry): Promise<{ absolute: string; relative: string }> {
  try {
    const { absolute } = await findScore(song.absolute);
    const realRoot = await fs.realpath(root);
    // Score keeps the file inside its project. This keeps it inside the workspace too.
    const relative = path.relative(realRoot, absolute).split(path.sep).join("/");
    return { absolute: await resolveInside(realRoot, relative), relative };
  } catch (error) {
    if (error instanceof ScoreError) throw invalidSong(error.issues);
    throw error;
  }
}

async function readBytes(file: { absolute: string; relative: string }): Promise<Buffer> {
  if ((await fs.stat(file.absolute)).size > SONG_MAX_BYTES) throw tooLarge();
  return fs.readFile(file.absolute);
}

/** The recovery copy (US-62) of one song for one account. */
export async function draftKey(root: string, id: string, user: string): Promise<DraftKey> {
  const { relative } = await findSong(root, id);
  return { workspace: await fs.realpath(root), song: relative, user };
}

export function checkSize(text: string): void {
  if (Buffer.byteLength(text, "utf8") > SONG_MAX_BYTES) throw tooLarge();
}

const tooLarge = () => new StudioError(413, "PAYLOAD_TOO_LARGE", "A song can have at most 1 MB of text.");

async function summarize(root: string, song: SongEntry): Promise<SongSummary> {
  const { relative, kind, title } = song;
  const base = { id: encodeDeckId(relative), path: relative, kind, title };
  const broken = (error: ApiError) => ({ ...base, duration: 0, parts: 0, error });
  try {
    const file = await songFile(root, song);
    const parsed = (await scoreEngine()).parse((await readBytes(file)).toString("utf8"), file.relative);
    if (!parsed.score) return broken(invalidSong(parsed.issues).toJSON());
    return { ...base, duration: parsed.score.duration, parts: parsed.score.parts.length, error: null };
  } catch (error) {
    if (error instanceof StudioError) return broken(error.toJSON());
    return broken({ code: "SONG_INVALID", message: "The song cannot be read.", path: relative });
  }
}

export async function listSongs(root: string): Promise<SongSummary[]> {
  return Promise.all((await findSongs(root)).map((song) => summarize(root, song)));
}

/** A song as it is on disk now. With a mistake in it, `score` is null and `issues` explains it. */
export async function readSong(root: string, id: string) {
  const { relative, kind, title, absolute } = await findSong(root, id);
  const file = await songFile(root, { relative, kind, title, absolute });
  const bytes = await readBytes(file);
  const text = bytes.toString("utf8");
  const { score, issues } = (await scoreEngine()).parse(text, file.relative);
  return { path: relative, kind, title, file: file.relative, text, hash: hashBytes(bytes), score, issues };
}

/** GET /api/songs/:id. A song with mistakes is returned with them, and is not changed. */
export async function songDetail(root: string, id: string): Promise<Omit<SongDetail, "draft">> {
  const { text, hash, issues, path, kind, title, file } = await readSong(root, id);
  return { song: { id, path, kind, title, file }, text, hash, issues };
}

/** POST /api/songs: a new folder with a song that already plays. */
export async function createWorkspaceSong(root: string, { name, title }: CreateSongRequest): Promise<string> {
  const realRoot = await fs.realpath(root);
  const target = path.join(realRoot, name);
  // Score would use an empty folder. Studio always makes a new one, as it does for decks.
  if (await fs.lstat(target).catch(() => null))
    throw new StudioError(409, "SONG_EXISTS", `${name} already exists.`, { path: name });
  try {
    await createSong(target, { title });
  } catch (error) {
    if (!(error instanceof ScoreError)) throw error;
    const [issue] = error.issues;
    if (issue?.code === "PROJECT_EXISTS")
      throw new StudioError(409, "SONG_EXISTS", `${name} already exists.`, { path: name });
    throw new StudioError(500, "WRITE_FAILED", `Could not create ${name}.`, { path: name });
  }
  return encodeDeckId(name);
}

/** PUT /api/songs/:id. Saves only a valid song, and only over the version it started from. */
export async function saveSong(root: string, id: string, baseHash: string, text: string): Promise<string> {
  checkSize(text);
  const bytes = Buffer.from(text, "utf8");
  const file = await songFile(root, await findSong(root, id));
  const { issues } = (await scoreEngine()).parse(text, file.relative);
  if (issues.length) throw invalidSong(issues);
  try {
    await atomicWrite(file.absolute, bytes, { baseHash, roots: [await fs.realpath(root)] });
  } catch (error) {
    if (error instanceof FileConflictError) {
      throw new StudioError(409, "FILE_CONFLICT", "This song changed outside Studio since you opened it.", {
        path: file.relative,
        details: { currentHash: error.currentHash },
      });
    }
    const code = (error as NodeJS.ErrnoException).code;
    if (code && WRITE_ERRORS.has(code)) {
      const message = `Could not write ${file.relative}: ${code}.`;
      throw new StudioError(500, "WRITE_FAILED", message, { path: file.relative });
    }
    throw error;
  }
  return hashBytes(bytes);
}

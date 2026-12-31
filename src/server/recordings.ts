import fs from "node:fs/promises";
import path from "node:path";
import { findScore, ScoreError } from "@flipbook-md/score";
import { readWav, type Score } from "@flipbook-md/score/browser";
import type { AddRecordingResponse } from "../shared/api.js";
import { isRecording, tooLargeRecording } from "../shared/recording.js";
import { StudioError } from "./errors.js";
import { resolveInside } from "./paths.js";
import { safeName, storeAsset } from "./project-files.js";
import { findSong, invalidSong, readSong, scoreEngine } from "./songs.js";

// US-66: the recordings of a song, for a song alone and for the song of a video. Both have the same
// ID and project folder.

/** The folder that the song's files are named from, without links. */
async function projectOf(workspace: string, id: string): Promise<string> {
  try {
    const { root } = await findScore((await findSong(workspace, id)).absolute);
    const inside = await fs.realpath(workspace);
    return await resolveInside(inside, path.relative(inside, root) || ".");
  } catch (error) {
    if (error instanceof ScoreError) throw invalidSong(error.issues);
    throw error;
  }
}

/**
 * The recordings that a page may read although the saved song does not name them: one that was just
 * added, one that only a recovery copy names, and one that Undo can bring back.
 */
const seen = new Set<string>();
const keyOf = (project: string, src: string) => JSON.stringify([project, src]);
export const recordingsOf = (score: Pick<Score, "parts"> | null | undefined): string[] => [
  ...new Set(score?.parts.flatMap(({ audio }) => audio?.src ?? []) ?? []),
];

/** Lets a page read the recordings of a song that is not saved yet. */
export async function allowRecordings(workspace: string, id: string, text: string): Promise<void> {
  const all = recordingsOf((await scoreEngine()).parse(text).score);
  if (!all.length) return;
  const project = await projectOf(workspace, id);
  for (const src of all) seen.add(keyOf(project, src));
}

/** Stores a WAV file in `assets`. The same file is stored once, and no other file is ever replaced. */
export async function addRecording(workspace: string, id: string, file: File): Promise<AddRecordingResponse> {
  const project = await projectOf(workspace, id);
  if (!isRecording(file.name))
    throw new StudioError(415, "ASSET_UNSUPPORTED", `${path.basename(file.name)} is not a WAV file.`);
  const large = tooLargeRecording(file.size);
  if (large) throw new StudioError(413, "ASSET_TOO_LARGE", large);
  const data = Buffer.from(await file.arrayBuffer());
  const { problem } = readWav(data);
  if (problem) throw new StudioError(422, "ASSET_DAMAGED", `${problem.message} ${problem.hint}`);
  const src = await storeAsset(project, safeName(file.name), data);
  seen.add(keyOf(project, src));
  return { src };
}

/** A recording that the song uses. Its content is checked where it is played. */
export async function recordingFile(workspace: string, id: string, src: string): Promise<string> {
  const none = () => new StudioError(404, "ASSET_NOT_FOUND", "This song uses no such file.");
  if (!isRecording(src)) throw none();
  const project = await projectOf(workspace, id);
  const key = keyOf(project, src);
  if (!seen.has(key) && !recordingsOf((await readSong(workspace, id)).score).includes(src)) throw none();
  const absolute = await resolveInside(project, src).catch(() => {
    throw none();
  });
  if (!(await fs.stat(absolute).catch(() => null))?.isFile()) throw none();
  seen.add(key);
  return absolute;
}

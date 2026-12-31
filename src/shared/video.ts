import type { Score } from "@flipbook-md/score/browser";
import type { FileInfo, Known, Track } from "@flipbook-md/motion/browser";
import type { VideoFile } from "./api.js";

/**
 * What a scene can follow in the open song. Every part counts, also one that is muted for a moment:
 * the exact notes are only known after an export.
 */
export const trackOf = ({ duration, parts }: Pick<Score, "duration" | "parts">): Track => {
  // US-66: a recording has loudness, but no notes.
  const notes = parts.filter((part) => !part.audio).map((part) => part.id);
  return { duration, notes, energy: parts.map((part) => part.id) };
};

/**
 * What Motion needs to know to check a scene, in the page and on the server. The open song counts
 * instead of its last export. `score` is null when the song has a mistake, and undefined when the
 * project has no song: then the scene follows its timing file.
 */
export const knownOf = (
  file: string,
  files: readonly VideoFile[],
  score: Pick<Score, "duration" | "parts"> | null | undefined,
): Known => ({
  file,
  // The same data: only the codes of the problems have a wider type on the way to the page.
  files: files as readonly FileInfo[],
  track:
    score === undefined
      ? (files.find(({ type }) => type === "timing")?.track ?? null)
      : score && trackOf(score),
});

/** Where the sound of a timing file is in the project. The timing file names it from its own folder. */
export function trackFile(timing: string, audio: string): string {
  const parts: string[] = [];
  for (const part of [...timing.split("/").slice(0, -1), ...audio.split("/")]) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

/** US-90: what can be added to a scene. The limits are the ones of Motion, in megabytes. */
export const VIDEO_FILES = {
  image: { endings: [".png", ".jpg", ".jpeg", ".webp"], limit: 20 },
  character: { endings: [".glb"], limit: 100 },
} as const;
export type VideoFileKind = keyof typeof VIDEO_FILES;
export const MB = 1024 * 1024;

/** The kind of a file by its name, or null when a scene cannot use it. */
export function kindOfFile(name: string): VideoFileKind | null {
  const ending = /\.[^.]*$/.exec(name)?.[0].toLowerCase() ?? "";
  const kinds = Object.entries(VIDEO_FILES) as [VideoFileKind, { endings: readonly string[] }][];
  return kinds.find(([, { endings }]) => endings.includes(ending))?.[0] ?? null;
}
/** Why a file is too large, or null. */
export function tooLargeFile(kind: VideoFileKind, bytes: number): string | null {
  const { limit } = VIDEO_FILES[kind];
  if (bytes <= limit * MB) return null;
  const what = kind === "image" ? "A picture" : "A character";
  return `${what} can have at most ${limit} MB. This file has ${Math.ceil(bytes / MB)} MB.`;
}

/** US-74: whether a file of a deck is this video, sent earlier. `name` is its name in a deck. */
export function isSentVideo(path: string, name: string): boolean {
  const stem = name.replace(/\.mp4$/, "");
  const file = path.replace(/^assets\//, "");
  return file.startsWith(stem) && /^(?:-[1-9]\d*)?\.mp4$/.test(file.slice(stem.length));
}

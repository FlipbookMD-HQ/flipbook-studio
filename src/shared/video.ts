import type { Score } from "@flipbook-md/score/browser";
import type { FileInfo, Known, Track } from "@flipbook-md/motion/browser";
import type { VideoFile } from "./api.js";

/**
 * What a scene can follow in the open song. Every part counts, also one that is muted for a moment:
 * the exact notes are only known after an export.
 */
export const trackOf = ({ duration, parts }: Pick<Score, "duration" | "parts">): Track => {
  const ids = parts.map((part) => part.id);
  return { duration, notes: ids, energy: ids };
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

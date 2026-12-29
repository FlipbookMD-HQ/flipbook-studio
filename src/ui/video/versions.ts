import type { VideoDetail, VideoTexts } from "../../shared/api";
import type { Saved } from "../song/saving";
import type { ProjectTexts, Which } from "./document";

export interface ProjectHashes {
  scene: string;
  song: string | null;
}
export type SavedProject = Saved<ProjectTexts, ProjectHashes>;

/** What a video has in its files. */
export const savedOf = ({ scene, song }: Pick<VideoDetail, "scene" | "song">): SavedProject => ({
  text: { scene: scene.text, song: song?.text ?? null },
  hash: { scene: scene.hash, song: song?.hash ?? null },
});

/** Only the texts that differ from the files, each with the version it started from. */
export function changesOf({ text: saved, hash }: SavedProject, texts: ProjectTexts): VideoTexts {
  const change = (which: Which) =>
    texts[which] !== null && hash[which] !== null && texts[which] !== saved[which]
      ? { baseHash: hash[which], text: texts[which] }
      : null;
  return { scene: change("scene"), song: change("song") };
}

/** The files that are not the ones that the page started from. */
export const changedFiles = (mine: SavedProject, disk: SavedProject): Which[] =>
  (["scene", "song"] as const).filter((which) => mine.hash[which] !== disk.hash[which]);

/** The same, but with this file as it is on disk. */
export const withFile = (mine: SavedProject, disk: SavedProject, which: Which): SavedProject => ({
  text: { ...mine.text, [which]: disk.text[which] },
  hash: { ...mine.hash, [which]: disk.hash[which] },
});

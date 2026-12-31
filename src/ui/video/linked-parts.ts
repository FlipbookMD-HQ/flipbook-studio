import type { OtherScene } from "../../shared/api";
import { partUses } from "../../shared/scene-parts";
import type { PartLinks } from "../song/LinkedPart";
import { renamePart, removePart } from "../song/parts";
import { setInSong } from "../song/edit";
import { GOAL_NAMES, type Property, removeAnimation } from "./animations";
import type { ProjectDocument } from "./document";

// US-86: a part of the song gets another name or goes away, and the scene follows in the same step.

const usesOf = (text: string, part: string) => (partUses(text) ?? []).filter((use) => use.part === part);

export function renameInScene(text: string, from: string, to: string): string {
  const uses = usesOf(text, from);
  if (to === "mix" && uses.some(({ on }) => on === "energy"))
    throw new Error('In a scene, "mix" is the loudness of the whole song. Use another name.');
  return uses.reduce((text, { index }) => setInSong(text, ["animations", index, "part"], to), text);
}

export const removeFromScene = (text: string, part: string): string =>
  usesOf(text, part)
    .toReversed() // From the last one, so that the places of the others stay the same.
    .reduce((text, { index }) => removeAnimation(text, index), text);

/** For example "bar: Visibility, with its notes". */
function describe({ target, on }: { target: string; on: "note" | "energy" }): string {
  const dot = target.lastIndexOf(".");
  const [object, what] =
    dot < 0
      ? [target, GOAL_NAMES.clip]
      : [target.slice(0, dot), GOAL_NAMES[target.slice(dot + 1) as Property] ?? target.slice(dot + 1)];
  return `${object}: ${what}, with ${on === "note" ? "its notes" : "how loud it is"}`;
}

/** What the song tools need to know about the scenes of the project. */
export function linksOf(doc: ProjectDocument, others: readonly OtherScene[]): PartLinks {
  const indexOf = (id: string) => {
    const index = doc.song.score.parts.findIndex((part) => part.id === id);
    if (index < 0) throw new Error(`The song has no part called "${id}" any more.`);
    return index;
  };
  return {
    usesOf(id) {
      const { texts, scene } = doc.getState();
      const animations = usesOf(texts.scene, id).map(describe);
      const otherScenes = others.filter(({ parts }) => parts?.includes(id)).map(({ file }) => file);
      if (!animations.length && !otherScenes.length) return null;
      const unread = others.filter(({ parts }) => parts === null).map(({ file }) => file);
      return { animations, otherScenes, unread, canChange: scene.scene !== null };
    },
    rename: (id, to) =>
      doc.editBoth(({ scene, song }, _, score) => ({
        scene: renameInScene(scene, id, to),
        song: renamePart(song, score, indexOf(id), to),
      })),
    remove: (id) =>
      doc.editBoth(({ scene, song }) => ({
        scene: removeFromScene(scene, id),
        song: removePart(song, indexOf(id)),
      })),
  };
}

import { parseScore, type Score } from "@flipbook-md/score/browser";
import { copyInSong, insertInSong, removeFromSong, removeItemFromSong, setInSong, valueAt } from "./edit";
import { firstFree } from "./sounds";

// US-65: changes to the list of parts, as text in and text out (see SongDocument.edit).

const isTaken = (score: Score) => (id: string) => score.parts.some((part) => part.id === id);
export const freeId = (score: Score, wanted: string): string => firstFree(wanted, isTaken(score));

/** Adds a simple part after the last one. */
export function addPart(text: string, score: Score, id: string): string {
  const rhythm = { rule: "euclidean", pulses: 4, steps: 16 };
  const melody = { rule: "markov" };
  return insertInSong(text, ["parts", score.parts.length], { id, rhythm, melody });
}

/** Gives a part another name. Its random notes come from the name, so the old one is kept for them. */
function rename(text: string, index: number, to: string): string {
  const { id, seedName } = valueAt(text, ["parts", index]) as { id: string; seedName?: string };
  const next = setInSong(text, ["parts", index, "id"], to);
  // A recording has no random notes.
  if ("audio" in (valueAt(text, ["parts", index]) as object)) return next;
  if (seedName === undefined) return setInSong(next, ["parts", index, "seedName"], id);
  return seedName === to ? removeFromSong(next, ["parts", index, "seedName"]) : next;
}

export function renamePart(text: string, score: Score, index: number, to: string): string {
  if (score.parts[index]!.id === to) return text;
  if (isTaken(score)(to)) {
    throw new Error(`There is already a part called "${to}". "${freeId(score, to)}" is free.`);
  }
  return rename(text, index, to);
}

/** Why a part cannot get this name, or null. Changes nothing. */
export function renameProblem(text: string, score: Score, index: number, to: string): string | null {
  try {
    const { score: renamed, issues } = parseScore(renamePart(text, score, index, to));
    return renamed ? null : issues[0]!.hint;
  } catch (error) {
    return (error as Error).message;
  }
}

/** Copies a part with its music. The copy comes right after it. */
export const copyPart = (text: string, index: number, to: string): string =>
  rename(copyInSong(text, ["parts", index]), index + 1, to);

export function removePart(text: string, index: number): string {
  if ((valueAt(text, ["parts"]) as unknown[]).length < 2)
    throw new Error(`parts.${index} cannot be removed from this file.`);
  return removeItemFromSong(text, ["parts", index]);
}

import type { Part, Score } from "@flipbook-md/score/browser";
import { removeFromSong, setInSong, type SongValue, valueAt } from "./edit";

// US-65: where a part plays. Every change gives a new list, or the same one when there is no room.

export interface Block {
  /** Beats from the start of the song. */
  from: number;
  /** Null plays until the song ends, also when the song gets longer. Only the last block can. */
  to: number | null;
}
export type Edge = "from" | "to";

/** The last beat that a block can reach: whole, also when the song stops in the middle of a beat. */
export const lastBeat = (endBeat: number) => Math.max(1, Math.ceil(endBeat - 1e-6));

/** The beat where a song ends, for as long as the engine has not said it exactly. */
export function guessEnd({ tempo, duration }: Score): number {
  let time = 0;
  for (const [i, { beat, bpm }] of tempo.entries()) {
    const next = tempo[i + 1];
    const speed = next?.curve === "linear" ? (bpm + next.bpm) / 2 : bpm;
    const length = next ? ((next.beat - beat) * 60) / speed : Infinity;
    if (time + length >= duration) return beat + ((duration - time) * speed) / 60;
    time += length;
  }
  return 0;
}

export const blocksOf = ({ from, to, blocks }: Part): Block[] => blocks ?? [{ from, to: to ?? null }];

/** How many blocks reach past the end of the song, or start after it. */
export const blocksPast = (parts: readonly Part[], endBeat: number): number =>
  parts.flatMap(blocksOf).filter(({ from, to }) => from > endBeat - 1e-6 || (to ?? 0) > endBeat + 1e-6)
    .length;

/** How far a block can go without touching another one. */
function room(blocks: Block[], index: number, last: number): { from: number; to: number } {
  const block = blocks[index]!;
  return {
    from: index ? (blocks[index - 1]!.to ?? last) : 0,
    // A block that is already past the end stays where it is.
    to: blocks[index + 1]?.from ?? Math.max(last, block.to ?? last),
  };
}
const fit = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Moves a whole block. It starts on a beat, or at the edge that stops it. */
export function moveBlock(blocks: Block[], index: number, from: number, last: number): Block[] {
  const block = blocks[index]!;
  const free = room(blocks, index, last);
  const length = (block.to ?? last) - block.from;
  const start = fit(Math.round(from), free.from, free.to - length);
  return start === block.from ? blocks : blocks.with(index, { from: start, to: start + length });
}

/** Moves one edge. A block keeps at least one beat, unless it was shorter already. */
export function resizeBlock(blocks: Block[], index: number, edge: Edge, beat: number, last: number): Block[] {
  const block = blocks[index]!;
  const free = room(blocks, index, last);
  const to = block.to ?? last;
  const least = Math.min(1, to - block.from);
  if (edge === "from") {
    const from = fit(Math.round(beat), free.from, to - least);
    return from === block.from ? blocks : blocks.with(index, { ...block, from });
  }
  const end = fit(Math.round(beat), block.from + least, free.to);
  if (end === to) return blocks;
  return blocks.with(index, { ...block, to: end === last && index === blocks.length - 1 ? null : end });
}

/** A new block in the first place with room after beat `after`, or else anywhere before it. */
export function addBlock(
  blocks: Block[],
  length: number,
  after: number,
  last: number,
): { blocks: Block[]; index: number } | null {
  const gaps = [...blocks, null].map((next, index) => ({
    index,
    from: index ? (blocks[index - 1]!.to ?? last) : 0,
    to: next?.from ?? last,
  }));
  const late = gaps.map((gap) => ({ ...gap, from: Math.max(gap.from, after) }));
  const hasRoom = (gap: { from: number; to: number }) => gap.to - gap.from >= 1;
  const found =
    late.find((gap) => gap.to - gap.from >= length) ??
    late.find(hasRoom) ??
    gaps.find((gap) => gap.to - gap.from >= length) ??
    gaps.find(hasRoom);
  if (!found) return null;
  const to = Math.min(found.to, found.from + length);
  return { blocks: blocks.toSpliced(found.index, 0, { from: found.from, to }), index: found.index };
}

/** Writes one block as `from` and `to`, and more as `blocks`. Only what is different changes. */
export function setBlocks(text: string, part: number, blocks: Block[], last: number): string {
  const at = ["parts", part] as const;
  type Written = { [key: string]: SongValue } & { blocks?: { from: number; to: number }[] };
  const old = valueAt(text, at) as Written;
  const drop = (text: string, key: string) =>
    Object.hasOwn(old, key) ? removeFromSong(text, [...at, key]) : text;
  if (blocks.length === 1) {
    const { from, to } = blocks[0]!;
    let next = drop(text, "blocks");
    if ((old.from ?? 0) !== from) next = setInSong(next, [...at, "from"], from);
    if (to === null) return drop(next, "to");
    return old.to === to ? next : setInSong(next, [...at, "to"], to);
  }
  const wanted = blocks.map(({ from, to }) => ({ from, to: to ?? Math.max(last, from + 1) }));
  let next = drop(drop(text, "from"), "to");
  if (old.blocks?.length !== wanted.length) return setInSong(next, [...at, "blocks"], wanted);
  for (const [i, block] of wanted.entries()) {
    for (const edge of ["from", "to"] as const) {
      if (old.blocks[i]![edge] !== block[edge])
        next = setInSong(next, [...at, "blocks", i, edge], block[edge]);
    }
  }
  return next;
}

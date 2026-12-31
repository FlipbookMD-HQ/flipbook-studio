import { MAX_WRITTEN, type Part, type PlannedNote, type WrittenNote } from "@flipbook-md/score/browser";
import { changedList, editListInSong, removeFromSong, setInSong, setListInSong, valueAt } from "./edit";
import type { SongValue } from "./edit";
import { noteName } from "./pitch";

// US-64: notes that are written by hand. Text in and text out, and what a move does to many notes.
// A note keeps its place in the list when it changes, so a place is a note's name.

/** The longest note, and the last beat of a song. */
const MOST_BEATS = 1500;
const HIGHEST = 127;
/** Beats without the tail of a sum, so that three thirds of a beat are a beat. */
export const tidy = (beats: number) => Math.round(beats * 1e6) / 1e6;
export const snap = (beat: number, grid: number) => tidy(Math.round(beat / grid) * grid);
const near = 1e-5;
/** The next line of the grid in a direction, also from a place between two lines. */
export const nextLine = (beat: number, grid: number, step: number) =>
  tidy((step < 0 ? Math.ceil(beat / grid - near) - 1 : Math.floor(beat / grid + near) + 1) * grid);

export type Notes = readonly WrittenNote[];
export type Chosen = ReadonlySet<number>;
export interface NoteChange {
  change?: ReadonlyMap<number, WrittenNote>;
  remove?: Chosen;
  add?: Notes;
}
export const changedNotes = (notes: Notes, change: NoteChange): WrittenNote[] => changedList(notes, change);

type Fields = Record<string, SongValue>;
/** What the file says about a note. What did not change stays as it is written, such as Bb3. */
function written(note: WrittenNote, old?: { note: WrittenNote; fields: Fields }): Fields {
  const { beat, pitch, length, strength } = note;
  const name = old?.note.pitch === pitch ? old.fields.note! : noteName(pitch);
  const isPlain = strength === 0.8 && old?.fields.strength === undefined;
  return { beat, note: name, length, ...(isPlain ? {} : { strength }) };
}

/** Changes notes of a part, as one step. */
export function editNotes(
  text: string,
  part: number,
  notes: Notes,
  { change, remove, add }: NoteChange,
): string {
  const path = ["parts", part, "notes"] as const;
  const old = valueAt(text, path) as Fields[];
  return editListInSong(text, path, {
    change: new Map(
      [...(change ?? [])].map(([i, note]) => [i, written(note, { note: notes[i]!, fields: old[i]! })]),
    ),
    ...(remove ? { remove } : {}),
    add: (add ?? []).map((note) => written(note)),
  });
}

/** Writes down what the rules of a part play now. The rules stay in the file. */
export function writeByHand(text: string, part: number, planned: readonly PlannedNote[]): string {
  if (planned.length > MAX_WRITTEN) {
    const [count, most] = [planned.length, MAX_WRITTEN].map((n) => n.toLocaleString("en"));
    throw new Error(
      `This part plays ${count} notes, and up to ${most} can be written by hand. Let it play in fewer bars or with longer steps first.`,
    );
  }
  const notes = planned.map(({ beat, pitch, length, velocity }) =>
    // Nobody hears a thousandth, and the file is easier to read.
    written({ beat: tidy(beat), pitch, length: tidy(length), strength: Math.round(velocity * 1000) / 1000 }),
  );
  return setListInSong(text, ["parts", part, "notes"], notes);
}

/** Removes the written notes. A part without rules gets those of a new part. */
export function backToRules(text: string, part: number): string {
  let next = removeFromSong(text, ["parts", part, "notes"]);
  const { rhythm, melody } = valueAt(next, ["parts", part]) as Fields;
  if (rhythm == null)
    next = setInSong(next, ["parts", part, "rhythm"], { rule: "euclidean", pulses: 4, steps: 16 });
  return melody == null ? setInSong(next, ["parts", part, "melody"], { rule: "markov" }) : next;
}

const those = (notes: Notes, chosen: Chosen) => notes.filter((_, i) => chosen.has(i));
const mapped = (notes: Notes, chosen: Chosen, change: (note: WrittenNote) => WrittenNote) =>
  new Map(notes.flatMap((note, i) => (chosen.has(i) ? [[i, change(note)] as const] : [])));

/** Moves notes together, as far as all of them have room. New places start before `end`. */
export function moveNotes(
  notes: Notes,
  chosen: Chosen,
  by: { beats: number; pitch: number },
  grid: number,
  end: number,
): Map<number, WrittenNote> {
  const own = those(notes, chosen);
  const least = (of: (note: WrittenNote) => number) => own.reduce((a, n) => Math.min(a, of(n)), Infinity);
  const room = Math.max(0, Math.ceil((end + least((n) => -n.beat)) / grid - near) - 1) * grid;
  const beats = Math.max(-least((n) => n.beat), Math.min(by.beats, room));
  const pitch = Math.max(-least((n) => n.pitch), Math.min(by.pitch, HIGHEST + least((n) => -n.pitch)));
  return mapped(notes, chosen, (note) => ({
    ...note,
    beat: tidy(note.beat + beats),
    pitch: note.pitch + pitch,
  }));
}

/** Makes notes longer or shorter. A note keeps one step of the grid, unless it was shorter already. */
export const stretchNotes = (notes: Notes, chosen: Chosen, beats: number, grid: number) =>
  mapped(notes, chosen, (note) => ({
    ...note,
    length: tidy(Math.min(MOST_BEATS, Math.max(Math.min(grid, note.length), note.length + beats))),
  }));

export const strengthen = (notes: Notes, chosen: Chosen, strength: number) =>
  mapped(notes, chosen, (note) => ({ ...note, strength }));

/** Copies of notes, from the first whole beat after them. Null when the song ends before that. */
export function copiesOf(notes: Notes, chosen: Chosen, end: number): WrittenNote[] | null {
  const own = those(notes, chosen);
  const first = own.reduce((a, note) => Math.min(a, note.beat), Infinity);
  const last = own.reduce((a, note) => Math.max(a, note.beat + note.length), 0);
  const by = Math.max(1, Math.ceil(last - first - near));
  const copies = own.map((note) => ({ ...note, beat: tidy(note.beat + by) }));
  return copies.some((note) => note.beat >= end - near) ? null : copies;
}

/** The note that starts first among some, and the lowest of those. Undefined without notes. */
export function leadOf(notes: Notes, chosen: Chosen): WrittenNote | undefined {
  return those(notes, chosen).sort((a, b) => a.beat - b.beat || a.pitch - b.pitch)[0];
}

/** The places of the notes in the order that they are heard. */
export const inOrder = (notes: Notes): number[] =>
  notes.map((_, i) => i).sort((a, b) => notes[a]!.beat - notes[b]!.beat || notes[a]!.pitch - notes[b]!.pitch);

/** How many notes start when the song has ended. */
export const notesPast = ({ notes = [] }: Part, endBeat: number): number =>
  notes.filter((note) => note.beat >= endBeat - 1e-6).length;

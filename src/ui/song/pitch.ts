import type { Mode, Score } from "@flipbook-md/score/browser";

const LETTERS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
/** The notes of each scale, in semitones above its main note. The engine has the same list. */
const SCALES: Record<Mode, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  major_pentatonic: [0, 2, 4, 7, 9],
  minor_pentatonic: [0, 3, 5, 7, 10],
  blues: [0, 3, 5, 6, 7, 10],
  whole_tone: [0, 2, 4, 6, 8, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};
/** US-64: whether a note belongs to the song's scale, in any octave. */
export const inScale = (pitch: number, { root, mode }: Score["scale"]): boolean =>
  SCALES[mode].includes((((pitch - root) % 12) + 12) % 12);

/** 69 is "A4". */
export const noteName = (pitch: number) => `${LETTERS[pitch % 12]}${Math.floor(pitch / 12) - 1}`;

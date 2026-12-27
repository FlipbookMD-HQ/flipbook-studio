const LETTERS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
/** 69 is "A4". */
export const noteName = (pitch: number) => `${LETTERS[pitch % 12]}${Math.floor(pitch / 12) - 1}`;

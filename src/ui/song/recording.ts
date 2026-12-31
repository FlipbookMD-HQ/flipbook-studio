import type { Part, PartAudio, Score } from "@flipbook-md/score/browser";
import type { RecordingInfo } from "./audio-files";
import type { Edge } from "./blocks";
import { insertInSong, removeFromSong, setInSong, type SongValue } from "./edit";
import { freeId } from "./parts";
import { clockOf } from "./tempo";

// US-66: where a recording plays. It starts on a beat, but is as long as it was recorded, so a tempo
// changes how many beats it takes.

/** By `src`. A recording that is still being read is missing. */
export type Recordings = ReadonlyMap<string, RecordingInfo>;
export const recordedPart = (part: Part): part is Part & { audio: PartAudio } => part.audio !== undefined;

const tidy = (value: number, digits = 4) => Number(value.toFixed(digits));
/** The least that is left of a recording, in seconds. */
const LEAST = 0.05;

/** The same without a cut at its end. */
export const toItsEnd = ({ src, at, from }: PartAudio): PartAudio => ({ src, at, from });

/** Seconds of the whole file, or null while nobody knows. */
export function lengthOf(audio: PartAudio, recordings: Recordings): number | null {
  const info = recordings.get(audio.src);
  return info && !info.problem ? info.duration : null;
}
/** The second of the file where it stops. Null while nobody knows. */
const stopOf = ({ to }: PartAudio, length: number | null) =>
  length === null ? (to ?? null) : Math.min(to ?? length, length);

/** The beats that it covers. What lies past the end of the song is not shown. */
export function spanOf(audio: PartAudio, tempo: Score["tempo"], length: number | null, last: number) {
  const clock = clockOf(tempo);
  const stop = stopOf(audio, length);
  const most = Math.max(last, audio.at + 1);
  const end = stop === null ? most : clock.beatAt(clock.timeAt(audio.at) + Math.max(0, stop - audio.from));
  return { from: audio.at, to: Math.min(end, most) };
}

/** Moves the start to a whole beat. The piece that plays stays the same. */
export function moveRecording(audio: PartAudio, beat: number, last: number): PartAudio {
  const at = Math.max(0, Math.min(Math.max(last - 1, audio.at), Math.round(beat)));
  return at === audio.at ? audio : { ...audio, at };
}

/** Cuts it at a whole beat, or makes it longer again. What still plays stays at its time. */
export function trimRecording(
  audio: PartAudio,
  edge: Edge,
  beat: number,
  tempo: Score["tempo"],
  length: number | null,
): PartAudio {
  const { timeAt, beatAt } = clockOf(tempo);
  const start = timeAt(audio.at);
  const wanted = timeAt(Math.max(0, Math.round(beat)));
  const stop = stopOf(audio, length);
  if (edge === "to") {
    const to = Math.max(audio.from + LEAST, audio.from + wanted - start);
    if (length !== null && to >= length - 1e-6) {
      return audio.to === undefined ? audio : toItsEnd(audio);
    }
    return { ...audio, to: tidy(to) };
  }
  const from = audio.from + wanted - start;
  if (stop !== null && from > stop - LEAST) return audio;
  // Nothing comes before the start of the file, so there it can start between two beats.
  if (from < 0) return { ...audio, from: 0, at: tidy(Math.max(0, beatAt(Math.max(0, start - audio.from)))) };
  return { ...audio, from: tidy(from), at: Math.max(0, Math.round(beat)) };
}

/** Writes only what is different. */
export function setRecording(text: string, part: number, old: PartAudio, next: PartAudio): string {
  const at = ["parts", part, "audio"] as const;
  let result = text;
  for (const key of ["at", "from", "to"] as const) {
    if (old[key] === next[key]) continue;
    const isDefault = next[key] === undefined || (key === "from" && next.from === 0);
    result = isDefault ? removeFromSong(result, [...at, key]) : setInSong(result, [...at, key], next[key]!);
  }
  return result;
}

/** A name for a part that fits the file: "My Voice (2).mp3" is "my-voice-2". */
export function partName(file: string): string {
  const plain = file
    .replace(/\.[^.]*$/, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return /^[a-z]/.test(plain) ? plain : plain ? `recording-${plain}` : "recording";
}

/** A new part with a recording after the last one. */
export function addRecordingPart(
  text: string,
  score: Score,
  { id, src, at, gain }: { id: string; src: string; at: number; gain: number },
): string {
  const part: SongValue = { id, ...(gain === 1 ? {} : { gain }), audio: { src, at } };
  return insertInSong(text, ["parts", score.parts.length], part);
}
export const recordingId = (score: Score, file: string) => freeId(score, partName(file));

/** A loud recording would cover the other parts, and one is never made louder than it is. */
export const startGain = (peak: number) => (peak > 0.5 ? tidy(0.5 / peak, 2) : 1);

import type { TempoPoint } from "@flipbook-md/score/browser";
import { insertInSong, removeFromSong, removeItemFromSong, setInSong, valueAt } from "./edit";

// US-83: the tempo line. Beats decide where everything is, so every part follows it by itself.

export const SLOWEST = 20;
export const FASTEST = 300;
export const TEMPO_LIMIT = `Use a tempo from ${SLOWEST} to ${FASTEST} beats per minute.`;
const MOST_POINTS = 64;
export const FIRST_STAYS =
  "The first tempo stays at the start, because a song needs a tempo from its first beat.";

type Points = readonly TempoPoint[];

/** The engine's own clock: the time of a beat is the integral of 60 / tempo, without rounding. */
export function clockOf(points: Points): {
  timeAt: (beat: number) => number;
  beatAt: (time: number) => number;
} {
  const pieces: { beat: number; time: number; bpm: number; slope: number }[] = [];
  const timeIn = (piece: (typeof pieces)[number], at: number) => {
    const beats = at - piece.beat;
    const x = (piece.slope * beats) / piece.bpm;
    return piece.time + ((60 * beats) / piece.bpm) * (x === 0 ? 1 : Math.log1p(x) / x);
  };
  for (const [i, { beat, bpm }] of points.entries()) {
    const [before, next] = [pieces.at(-1), points[i + 1]];
    const slope = next?.curve === "linear" ? (next.bpm - bpm) / (next.beat - beat) : 0;
    pieces.push({ beat, bpm, slope, time: before ? timeIn(before, beat) : 0 });
  }
  return {
    timeAt: (beat) => timeIn(pieces.findLast((piece) => piece.beat <= beat) ?? pieces[0]!, beat),
    beatAt: (time) => {
      const { slope, bpm, ...start } = pieces.findLast((piece) => piece.time <= time) ?? pieces[0]!;
      const minutes = (time - start.time) / 60;
      const x = slope * minutes;
      return start.beat + bpm * minutes * (x === 0 ? 1 : Math.expm1(x) / x);
    },
  };
}

/** How fast the song is at a beat. */
export function bpmAt(points: Points, beat: number): number {
  const i = Math.max(
    0,
    points.findLastIndex((point) => point.beat <= beat),
  );
  const [from, to] = [points[i]!, points[i + 1]];
  if (to?.curve !== "linear") return from.bpm;
  return from.bpm + ((to.bpm - from.bpm) * (beat - from.beat)) / (to.beat - from.beat);
}

/** Where a point can go: a whole beat between its neighbours. A point past the end can stay there. */
export function placeFor(points: Points, i: number, wanted: number, last: number): number {
  const now = points[i]!.beat;
  if (i === 0) return now;
  const low = Math.floor(points[i - 1]!.beat) + 1;
  const next = points[i + 1];
  const high = next ? Math.ceil(next.beat) - 1 : Math.max(last - 1, now);
  return low > high ? now : Math.max(low, Math.min(high, Math.round(wanted)));
}

/** The first free beat for a new point: the wanted one, or else the start of a later bar. */
export function freeBeat(points: Points, wanted: number, beatsPerBar: number, last: number): number | null {
  const isFree = (beat: number) => beat < last && points.every((point) => Math.abs(point.beat - beat) > 1e-6);
  if (isFree(wanted)) return wanted;
  for (let beat = (Math.floor(wanted / beatsPerBar) + 1) * beatsPerBar; beat < last; beat += beatsPerBar)
    if (isFree(beat)) return beat;
  return null;
}

/** A song can leave out its tempo. It gets the usual one before it is changed. */
function withTempo(text: string, points: Points): string {
  const own = valueAt(text, ["tempo"]);
  if (Array.isArray(own) && own.length) return text;
  return setInSong(text, ["tempo"], [{ beat: 0, bpm: points[0]!.bpm }]);
}

/** Adds a point that changes nothing yet: it has the tempo that the song has there. */
export function addPoint(text: string, points: Points, beat: number): { text: string; index: number } {
  if (points.length >= MOST_POINTS)
    throw new Error(`A song can have at most ${MOST_POINTS} tempos. Remove one first.`);
  const found = points.findIndex((point) => point.beat > beat);
  const index = found < 0 ? points.length : found;
  const point = { beat, bpm: Math.round(bpmAt(points, beat) * 100) / 100 };
  // On the way to another tempo, both halves stay gradual.
  const isOnTheWay = points[index]?.curve === "linear";
  const value = isOnTheWay ? { ...point, curve: "linear" } : point;
  return { text: insertInSong(withTempo(text, points), ["tempo", index], value), index };
}

/** Changes one point. Only what is different changes in the file. */
export function setPoint(text: string, points: Points, i: number, change: Partial<TempoPoint>): string {
  const now = points[i]!;
  const { beat = now.beat, bpm = now.bpm, curve = now.curve } = change;
  if (i === 0 && beat !== now.beat) throw new Error(FIRST_STAYS);
  if (beat === now.beat && bpm === now.bpm && curve === now.curve) return text;
  let next = withTempo(text, points);
  if (beat !== now.beat) next = setInSong(next, ["tempo", i, "beat"], beat);
  if (bpm !== now.bpm) next = setInSong(next, ["tempo", i, "bpm"], bpm);
  if (curve === now.curve) return next;
  return curve === "linear"
    ? setInSong(next, ["tempo", i, "curve"], curve)
    : removeFromSong(next, ["tempo", i, "curve"]);
}

export function removePoint(text: string, i: number): string {
  if (i === 0) throw new Error(FIRST_STAYS);
  return removeItemFromSong(text, ["tempo", i]);
}

export interface TempoRange {
  low: number;
  high: number;
}
/** The tempos that the line shows: a bit more than the song has. */
export function rangeOf(points: Points): TempoRange {
  const all = points.map(({ bpm }) => bpm);
  const [low, high] = [Math.min(...all), Math.max(...all)];
  const around = Math.max(20, (high - low) * 0.25);
  return { low: Math.max(0, low - around), high: high + around };
}

import type { Part, Score } from "@flipbook-md/score/browser";

// US-67: how loud each part is on each side, and how loud all of them are together.

/** The engine turns a mix down to this level when it is louder. */
export const LOUDEST = 0.98;

/** A part's volume and position, as they are heard: a silent part has no volume. */
export interface Place {
  id: string;
  gain: number;
  pan: number;
}

/** Without solo, all parts that are not muted. With solo, only the chosen ones. Mute always wins. */
export const placesOf = (
  parts: readonly Pick<Part, "id" | "gain" | "pan" | "mute">[],
  solo: readonly string[] = [],
): Place[] => {
  const only = solo.filter((id) => parts.some((part) => part.id === id));
  return parts.map(({ id, gain, pan, mute }) => ({
    id,
    gain: mute || (only.length && !only.includes(id)) ? 0 : gain,
    pan,
  }));
};

/** How strong a part is left and right, with the engine's own way of placing it. */
export function sidesOf({ gain, pan }: Pick<Place, "gain" | "pan">): readonly [number, number] {
  const angle = ((pan + 1) * Math.PI) / 4;
  return [gain * Math.SQRT2 * Math.cos(angle), gain * Math.SQRT2 * Math.sin(angle)];
}

/** Samples that one energy value describes: 60 values a second, as in `beats.json`. */
export const STEP = 800;

/** The loudest moment of a mix, where 1 is the most that can be played, and the strength of each step. */
export function measureMix(parts: { gain: number; pan: number; samples: Float32Array }[]): {
  peak: number;
  power: Float64Array;
} {
  const heard = parts.filter((part) => part.gain);
  const length = Math.max(0, ...parts.map((part) => part.samples.length));
  const levels = heard.map(sidesOf);
  const left = new Float64Array(STEP);
  const right = new Float64Array(STEP);
  const power = new Float64Array(Math.ceil(length / STEP));
  let peak = 0;
  for (let step = 0; heard.length && step < power.length; step++) {
    const start = step * STEP;
    const size = Math.min(STEP, length - start);
    left.fill(0);
    right.fill(0);
    heard.forEach(({ samples }, p) => {
      const [toLeft, toRight] = levels[p]!;
      for (let i = 0; i < size; i++) {
        const value = samples[start + i]!;
        left[i]! += value * toLeft;
        right[i]! += value * toRight;
      }
    });
    let sum = 0;
    for (let i = 0; i < size; i++) {
      const [l, r] = [left[i]!, right[i]!];
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
      sum += l * l + r * r;
    }
    power[step] = Math.sqrt(sum / size);
  }
  return { peak, power };
}
export const loudest = (parts: Parameters<typeof measureMix>[0]): number => measureMix(parts).peak;

/**
 * What a mix can reach, worked out from one whose loudest moment is known, so that a change can be
 * heard before it was measured. Every part that got louder counts in full, as if all of them were
 * at their loudest together. One that got quieter changes nothing yet, so muting never causes a dip.
 */
export function atMost(
  now: readonly Place[],
  known: readonly Place[],
  peak: number,
  /** The loudest moment of each part alone, before its volume. */
  alone: ReadonlyMap<string, number>,
): number {
  const more = [0, 0];
  const all = [0, 0];
  for (const part of now) {
    const before = sidesOf(known.find(({ id }) => id === part.id) ?? { gain: 0, pan: 0 });
    const own = alone.get(part.id) ?? 0;
    sidesOf(part).forEach((level, side) => {
      more[side]! += own * Math.max(0, level - before[side]!);
      all[side]! += own * level;
    });
  }
  const most = Math.max(...more);
  return most ? Math.min(peak + most, Math.max(...all)) : peak;
}

export const toDb = (level: number) => 20 * Math.log10(level);
/** By how much a mix is turned down, in decibels, or 0. */
export const tooLoudBy = (peak: number) => (peak > LOUDEST ? toDb(peak / LOUDEST) : 0);

/** Solo stays on a part that gets another name. */
export function followNames(
  solo: readonly string[],
  before: Readonly<Score["parts"]>,
  after: Readonly<Score["parts"]>,
) {
  if (before.length !== after.length) return solo;
  const has = (parts: Readonly<Score["parts"]>, id: string) => parts.some((part) => part.id === id);
  return solo.map((id) => {
    const next = after[before.findIndex((part) => part.id === id)]?.id;
    return next && !has(after, id) && !has(before, next) ? next : id;
  });
}

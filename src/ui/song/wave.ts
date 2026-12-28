// US-63: turns the engine's samples of one note into drawings.

const RATE = 48_000;
/** So many waves show the form of a sound and are still easy to see. */
const WAVES = 4;

export interface Outline {
  /** The lowest and highest value of each column. */
  columns: { low: number; high: number }[];
  /** The loudest moment; 1 is the most that can be played. */
  peak: number;
}

export function outline(samples: Float32Array, count: number): Outline {
  const length = Math.min(count, samples.length);
  const edge = (column: number) => Math.floor((column * samples.length) / length);
  const columns = Array.from({ length }, (_, i) => {
    let [low, high] = [0, 0];
    for (let at = edge(i); at < edge(i + 1); at++) {
      low = Math.min(low, samples[at]!);
      high = Math.max(high, samples[at]!);
    }
    return { low, high };
  });
  const peak = columns.reduce((most, { low, high }) => Math.max(most, -low, high), 0);
  return { columns, peak };
}

/** A few waves from the loudest moment of the note, from -1 to 1. */
export function closeUp(samples: Float32Array, pitch: number): number[] {
  const size = Math.round((WAVES * RATE) / (440 * 2 ** ((pitch - 69) / 12)));
  let loudest = 0;
  samples.forEach((value, at) => {
    if (Math.abs(value) > Math.abs(samples[loudest]!)) loudest = at;
  });
  let from = Math.max(0, Math.min(loudest, samples.length - size));
  // Starting where the wave rises keeps the drawing still while a setting moves.
  for (let at = from; at >= Math.max(1, from - size / WAVES); at--) {
    if (samples[at - 1]! <= 0 && samples[at]! > 0) {
      from = at;
      break;
    }
  }
  const part = Array.from(samples.subarray(from, from + size));
  const peak = part.reduce((most, value) => Math.max(most, Math.abs(value)), 0) || 1;
  return part.map((value) => value / peak);
}

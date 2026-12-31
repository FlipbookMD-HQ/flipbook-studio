import type { TimingMap } from "@flipbook-md/motion/browser";
import { type Energy, type Level, RATE, SECTION, type SongSound } from "../song/sound";

// US-89: what a scene follows. For an open song, this is the song that is heard now, so nothing has to
// be exported while it is edited. Otherwise it is the exported track.

/** As exact as `beats.json`. */
const round = (seconds: number) => Math.round(seconds * 1e6) / 1e6;

/** The same values as in `beats.json`, as far as the song was measured. */
export function timingOf(sound: SongSound, energy: Energy | null, beatsPerBar: number): TimingMap {
  const isMuted = new Set(sound.parts.filter((part) => !part.gain).map((part) => part.id));
  return {
    version: 1,
    duration: sound.duration,
    // The scene never reads these: they describe the exported sound file.
    audio: { file: "", sampleRate: RATE, sha256: "" },
    beats: sound.beatTimes.map((time, index) => ({
      index,
      time: round(time),
      bar: Math.floor(index / beatsPerBar),
      beat: index % beatsPerBar,
    })),
    notes: sound.notes
      .filter(({ part }) => !isMuted.has(part))
      .map(({ part, time, duration, pitch, velocity }) => ({
        ...{ part, pitch },
        time: round(time),
        duration: round(duration),
        velocity: round(velocity),
      })),
    energy: {
      rate: 60,
      mix: energy ? [...energy.mix] : [],
      parts: Object.fromEntries(Object.entries(energy?.parts ?? {}).map(([id, values]) => [id, [...values]])),
    },
  };
}

/** Something for the player that is not made by the sound worker. */
export interface Track {
  sound: SongSound;
  level: Level;
  /** Its samples, for each part. */
  sides: Map<string, Float32Array<ArrayBuffer>>;
}
const QUIET: Level = { peak: 0, soloPeak: 0, alone: [], exact: true };

/** A scene without music. It counts seconds instead of beats. */
export const silence = (duration: number): Track => ({
  sound: {
    ...{ version: 0, duration, notes: [], parts: [], solo: [] },
    beatTimes: Array.from({ length: Math.ceil(duration) }, (_, second) => second),
    endBeat: duration,
  },
  level: QUIET,
  sides: new Map(),
});

/** An exported track. The player only knows parts with one channel, so each side becomes one. */
export function trackOf(timing: TimingMap, channels: Float32Array<ArrayBuffer>[]): Track {
  const { duration } = timing;
  const [left, right = left] = channels;
  const times = timing.beats.map(({ time }) => time);
  const [last = 0, before = last - 0.5] = [times.at(-1), times.at(-2)];
  // One side alone is this much louder in the player than a part in the middle.
  const gain = Math.SQRT1_2;
  return {
    sound: {
      ...{ version: 0, duration, solo: [], notes: timing.notes as SongSound["notes"] },
      beatTimes: times.length ? times : [0],
      endBeat: times.length ? times.length - 1 + (duration - last) / (last - before || 0.5) : duration,
      parts: [
        { id: "left", piece: "left", gain, pan: -1 },
        { id: "right", piece: "right", gain, pan: 1 },
      ],
    },
    // The export already turned it down where it was too loud.
    level: QUIET,
    sides: new Map([
      ["left", left!],
      ["right", right!],
    ]),
  };
}

/** One section of a track, as the worker would send it. */
export const sectionOf = (track: Track, index: number, pieces: readonly string[]) => ({
  index,
  pieces: pieces.flatMap((piece) => {
    const samples = track.sides.get(piece)?.slice(index * SECTION, (index + 1) * SECTION);
    return samples ? [{ piece, samples }] : [];
  }),
});

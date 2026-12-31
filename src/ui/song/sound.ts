import {
  type Engine,
  type Issue,
  type PlannedNote,
  type Score,
  ScoreError,
  type Sound,
} from "@flipbook-md/score/browser";
import {
  type AudioFile,
  AudioFiles,
  type LoadFile,
  type RecordingInfo,
  RecordingProblem,
} from "./audio-files";
import { atMost, measureMix, type Place, placesOf, sidesOf, STEP } from "./mix";

// US-80: turns a song into one sound per part, and makes only the parts that changed.
// US-82: it does so in sections of 4 seconds, first the ones that the page asks for. When there is
// time, it goes through the rest once to measure how loud and strong the song is.
// US-84: a part with effects also keeps its own sound without them, so that a changed effect does not
// make it again. The effects go on from one section to the next; only after a jump or a change they
// start some sections earlier.
// It runs in sound.worker.ts, because the engine's calls take a while and block.

/**
 * What the page sends. `version` rises with every change to the song. `files` is the address where the
 * recordings of the project are (US-66).
 */
export type SoundRequest =
  | { type: "load"; version: number; text: string; solo?: readonly string[]; files?: string }
  /** The sections that the page misses, the most urgent first. It replaces an earlier wish. */
  | { type: "want"; sections: Wanted[] }
  | ({ type: "note"; id: number } & NoteRequest);

export interface Wanted {
  index: number;
  pieces: string[];
}

/** US-63: one note, to try and to draw a sound that may not be in the song yet. */
export interface NoteRequest {
  /** The name that problems use for the sound. */
  name: string;
  /** Its formulas may still have mistakes. */
  sound: Sound;
  pitch: number;
  /** Seconds until the key is released. */
  hold: number;
  /** How hard it is played, from 0 to 1. */
  velocity?: number;
  /** The song around it: the tempo, for example, decides what `beat` is. */
  score: Score;
}
/** Without samples, `issues` says why. It is empty when the engine itself could not answer. */
export interface NoteAnswer {
  samples: Float32Array<ArrayBuffer> | null;
  issues: Issue[];
}

/**
 * Samples of one section: 4 seconds. A whole number of steps, so that measurements fit together.
 * Shorter ones are heard sooner after a change; longer ones are a little less work in total.
 */
export const SECTION = 240 * STEP;
export const RATE = 48_000;
const STEPS = SECTION / STEP;
export const sectionsIn = (duration: number) => Math.ceil(Math.round(duration * RATE) / SECTION);

/** A part's place in the mix. A muted part is kept ready, but has no volume. */
export interface SongPart extends Place {
  /**
   * Names the part's own sound, before its volume and position. Two versions of a song that share
   * this name share the sound too.
   */
  piece: string;
}

/** Everything about a song except its samples. */
export interface SongSound {
  version: number;
  /** Seconds. */
  duration: number;
  /** Seconds of every whole beat. */
  beatTimes: number[];
  /** The beat where the song ends. */
  endBeat: number;
  /** The notes of every part, also of muted ones, sorted by time. */
  notes: PlannedNote[];
  parts: SongPart[];
  /** US-67: the parts that were heard alone. */
  solo: readonly string[];
}

/** How loud a song is. It gets better while the worker goes through the song. */
export interface Level {
  /** The loudest moment of the whole mix; 1 is the most that can be played. */
  peak: number;
  /** The same for only the parts that were heard alone. */
  soloPeak: number;
  /** The loudest moment of each part alone, before its volume and position. */
  alone: number[];
  /** Whether both peaks are final. Before that, they are the most that is known or expected. */
  exact: boolean;
}

/** Values from 0 to 1, 60 times a second, as in `beats.json`. What is not known yet is 0. */
export interface Energy {
  mix: Float64Array;
  parts: Record<string, Float64Array>;
}

/** One stretch of some parts. */
export interface Section {
  index: number;
  pieces: { piece: string; samples: Float32Array<ArrayBuffer> }[];
}

export type SoundAnswer =
  /** Work on this part starts. If nothing follows, this part is the one that is stuck. */
  | { type: "making"; version: number; part: string }
  | { type: "plan"; version: number; sound: SongSound; level: Level }
  | { type: "section"; version: number; section: Section; level: Level }
  /** `complete` means that nothing gets better any more. */
  | { type: "measured"; version: number; level: Level; energy: Energy; complete: boolean }
  | { type: "problem"; version: number; issues: Issue[] }
  /** US-66: a recording was read, or cannot be. */
  | ({ type: "recording" } & RecordingInfo)
  | ({ type: "note"; id: number } & NoteAnswer);

type Post = (answer: SoundAnswer, transfer?: Transferable[]) => void;

/** Lets waiting messages in, so that a newer change can replace the one being worked on. */
function otherMessages(): Promise<void> {
  // A timer would wait at least 4 ms each time.
  const { port1, port2 } = new MessageChannel();
  return new Promise((resolve) => {
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** A part's own piece of the song. Volume and position are the player's work. */
function alone(score: Score, index: number): { own: Score; whole: Score } {
  const { effects = [], ...part } = score.parts[index]!;
  const own = {
    ...score,
    sounds: { [part.sound]: score.sounds[part.sound]! },
    parts: [{ ...part, gain: 1, pan: 0, mute: false }],
  };
  // One that is bypassed does not change the sound, so it does not make another piece.
  const active = effects.filter((effect) => !effect.bypass);
  return { own, whole: active.length ? { ...own, parts: [{ ...own.parts[0]!, effects: active }] } : own };
}

/** One note of a sound, or what is wrong with that sound. Other sounds do not matter. */
function tryNote(
  engine: Engine,
  { name, sound, pitch, hold, velocity = 0.8, score }: NoteRequest,
): NoteAnswer {
  try {
    const part = { ...score.parts[0]!, sound: name };
    delete part.audio;
    const samples = engine.renderNote({ ...score, sounds: { [name]: sound }, parts: [part] }, name, {
      pitch,
      velocity,
      duration: hold,
    });
    if (!isDamaged(samples)) return { samples, issues: [] };
    const message = "This makes a sound that cannot be played.";
    return { samples: null, issues: [{ code: "SCORE_INVALID", message, hint: "Undo the last change." }] };
  } catch (error) {
    if (!(error instanceof ScoreError)) throw error;
    return { samples: null, issues: error.issues };
  }
}

/** US-66: a piece of a recording is not here yet. The work goes on when it is. */
class Waiting {
  constructor(readonly ready: Promise<void>) {}
}
/** Milliseconds between two signs that a slow file is not a stuck engine. */
const STILL_HERE_MS = 2_000;
/** Pieces of recordings that are kept. Each is a section long at most. */
const KEEP_READ = 4;
const addressOf = (files: string, src: string) => files + src.split("/").map(encodeURIComponent).join("/");

/** Damaged audio could be very loud, so it must never reach the speakers. */
function isDamaged(samples: Float32Array): boolean {
  let sum = 0;
  for (const value of samples) sum += value; // Infinity and NaN stay in the sum.
  return !Number.isFinite(sum);
}

/** One part's own sound: how to make it, and what is known about it. */
interface Piece {
  name: string;
  /** Everything that its sound depends on. */
  key: string;
  part: string;
  score: Score;
  /** US-84: the part without its effects, or null when it has none. */
  own: { key: string; score: Score } | null;
  /** What the effects still hold at the start of a section. */
  memories: Map<number, Uint8Array>;
  /** The loudest moment of every step, and its strength. */
  peaks: Float32Array;
  power: Float64Array;
  /** The sections that were measured. */
  known: Set<number>;
}
/** What is known about one mix of pieces. */
interface Mix {
  parts: { piece: Piece; gain: number; pan: number }[];
  /** By section. */
  peaks: Map<number, number>;
  power: Float64Array;
}
/** How strong the mix and each part are at every step, not yet compared with their strongest moment. */
interface Strength {
  mix: Float64Array;
  parts: Map<string, Float64Array>;
}
interface Song {
  version: number;
  places: SongPart[];
  pieces: Piece[];
  count: number;
  mix: Mix;
  solo: Mix;
  /** US-89: the strength of the version before this one, until this one is measured there. */
  before: Strength | null;
  /** What to expect until everything was measured. */
  guess: { peak: number; soloPeak: number };
  /** Whether the page knows that nothing gets better. */
  finished: boolean;
  /** Whether a part of it cannot be played. */
  broken: boolean;
}

/** Pieces and mixes of earlier versions that are remembered, for example for Undo. They are small. */
const REMEMBER = { pieces: 200, mixes: 12 };
/** Sections of each part that are kept, so that a change needs only what changed. */
const KEEP = 8;
/** At least this many sections without effects are kept: a whole song of one part. Long echoes need them. */
const KEEP_OWN = 80;
/** Places where the effects of one part can go on: where the song plays, and where it is measured. */
const KEEP_MEMORIES = 3;
/** Milliseconds between two messages that only improve the energy. */
const REPORT_MS = 500;

/** Gets a value and makes it the newest one, or creates it. The oldest ones go when there are too many. */
function remember<K, T>(all: Map<K, T>, key: K, most: number, create: () => T): T {
  const value = all.get(key) ?? create();
  all.delete(key);
  all.set(key, value);
  for (const old of all.keys()) {
    if (all.size <= most) break;
    all.delete(old);
  }
  return value;
}

/** The most that a mix can reach in a section: as if its parts were at their loudest together. */
function boundOf(mix: Mix, index: number): number {
  const levels = mix.parts.map(sidesOf);
  let most = 0;
  for (let step = index * STEPS; step < Math.min((index + 1) * STEPS, mix.power.length); step++) {
    let [left, right] = [0, 0];
    for (const [p, { piece }] of mix.parts.entries()) {
      left += piece.peaks[step]! * levels[p]![0];
      right += piece.peaks[step]! * levels[p]![1];
    }
    most = Math.max(most, left, right);
  }
  return most;
}

/** The loudest moment so far, and the section that may be louder, if there is one. */
function peakOf(mix: Mix, count: number): { peak: number; next: number | null } {
  const peak = Math.max(0, ...mix.peaks.values());
  let next: number | null = null;
  let most = peak;
  for (let index = 0; index < count; index++) {
    if (mix.peaks.has(index)) continue;
    // Not every part is known here, so it could be anything.
    if (mix.parts.some(({ piece }) => !piece.known.has(index))) return { peak, next: index };
    const bound = boundOf(mix, index);
    if (bound > most) [most, next] = [bound, index];
  }
  return { peak, next };
}

/** What is known, and otherwise what the version before it had there. */
function filled(power: Float64Array, isKnown: (index: number) => boolean, before?: Float64Array) {
  const all = power.slice();
  if (!before) return all;
  for (let start = 0; start < all.length; start += STEPS) {
    if (!isKnown(start / STEPS)) all.set(before.subarray(start, Math.min(start + STEPS, all.length)), start);
  }
  return all;
}

/** Without this, the picture would stand still, or jump, after every change to the song. */
function strengthOf({ mix, places, pieces, before }: Song): Strength {
  return {
    mix: filled(mix.power, (index) => mix.peaks.has(index), before?.mix),
    parts: new Map(
      places.map(({ id }, i) => {
        const { power, known } = pieces[i]!;
        return [id, filled(power, (index) => known.has(index), before?.parts.get(id))];
      }),
    ),
  };
}

/** Compares every value with the strongest one, as the engine does. */
function relative(power: Float64Array): Float64Array {
  const most = power.reduce((max, value) => Math.max(max, value), 0);
  return most ? power.map((value) => Math.round((value / most) * 1000) / 1000) : power.slice();
}

/** Answers the page's requests. */
export function createSoundMaker(
  engine: Engine,
  post: Post,
  loadFile: LoadFile,
): (request: SoundRequest) => Promise<void> {
  // The page may still have pieces from a worker that stopped, so names must not repeat.
  const here = Math.random().toString(36).slice(2);
  let lastPiece = 0;
  const pieces = new Map<string, Piece>();
  const byName = new Map<string, Piece>();
  const mixes = new Map<string, Mix>();
  /** Sections that the page asked for, by piece and index. The page has its own copies. */
  const made = new Map<string, Float32Array<ArrayBuffer>>();
  /** US-84: sections of parts without their effects, by the key of that sound and index. */
  const plain = new Map<string, Float32Array<ArrayBuffer>>();
  /** US-66: the recordings, and the pieces of them that were read last. */
  let files = "";
  const audio = new AudioFiles(loadFile, (info) => post({ type: "recording", ...info }));
  const read = new Map<string, Float32Array<ArrayBuffer>>();
  /** The section that is being measured. */
  let measuring = { index: -1, made: new Map<string, Float32Array<ArrayBuffer>>() };
  let song: Song | null = null;
  let wanted: Wanted[] = [];
  let latest = 0;
  let working: Promise<void> | null = null;
  let reported = { at: 0, peaks: "" };

  function mixFor(places: SongPart[], own: Piece[], steps: number): Mix {
    const parts = places.flatMap(({ gain, pan }, i) => (gain ? [{ piece: own[i]!, gain, pan }] : []));
    const key = JSON.stringify([steps, parts.map(({ piece, gain, pan }) => [piece.name, gain, pan])]);
    return remember(mixes, key, REMEMBER.mixes, () => ({
      ...{ parts, peaks: new Map<number, number>(), power: new Float64Array(steps) },
    }));
  }

  function load(version: number, text: string, solo: readonly string[]) {
    const parsed = engine.parse(text);
    if (!parsed.score) return post({ type: "problem", version, issues: parsed.issues });
    const { score } = parsed;
    const { duration } = score;
    // All at once, so that the page can draw them. What goes wrong is told where it is played.
    for (const { audio: own } of score.parts)
      if (own) audio.open(addressOf(files, own.src), own.src).catch(() => {});
    // Checks the song as a whole: together, its parts may be too much work.
    const { notes, beatTimes, endBeat } = engine.plan(score);
    const steps = Math.ceil(Math.round(duration * RATE) / STEP);
    const own = score.parts.map((part, i) => {
      const { own, whole } = alone(score, i);
      const key = JSON.stringify(whole);
      const piece = remember(pieces, key, REMEMBER.pieces, () => ({
        ...{ name: `${here}-${++lastPiece}`, key, part: part.id, score: whole, known: new Set<number>() },
        own: whole === own ? null : { key: JSON.stringify(own), score: own },
        memories: new Map<number, Uint8Array>(),
        ...{ peaks: new Float32Array(steps), power: new Float64Array(steps) },
      }));
      byName.set(piece.name, piece);
      return piece;
    });
    // They can be large, and a drag of a slider makes many versions.
    for (const piece of pieces.values()) if (!own.includes(piece)) piece.memories.clear();
    const current = new Set([...pieces.values()].map((piece) => piece.name));
    for (const name of byName.keys()) if (!current.has(name)) byName.delete(name);

    const named = (places: Place[]) => places.map((place, i) => ({ ...place, piece: own[i]!.name }));
    const places = named(placesOf(score.parts));
    const heard = solo.length ? named(placesOf(score.parts, solo)) : places;
    // Without this, a song that is turned down would get louder for a moment after every change.
    const before = song;
    const peaks = new Map(own.map((piece, i) => [places[i]!.id, aloneOf(piece)]));
    const last = before && levelOf(before);
    const expect = (now: Place[]) => (before ? atMost(now, before.places, last!.peak, peaks) : 0);
    song = {
      ...{ version, places, pieces: own, count: sectionsIn(duration), finished: false, broken: false },
      mix: mixFor(places, own, steps),
      solo: mixFor(heard, own, steps),
      before: before && strengthOf(before),
      guess: { peak: expect(places), soloPeak: expect(heard) },
    };
    post({
      ...{ type: "plan", version, level: levelOf(song) },
      sound: { version, duration, beatTimes, endBeat, notes, parts: places, solo },
    });
  }

  const aloneOf = (piece: Piece) => piece.peaks.reduce((most, value) => Math.max(most, value), 0);

  function levelOf({ mix, solo, guess, count, pieces }: Song): Level {
    const [all, only] = [peakOf(mix, count), peakOf(solo, count)];
    return {
      peak: all.next === null ? all.peak : Math.max(all.peak, guess.peak),
      soloPeak: only.next === null ? only.peak : Math.max(only.peak, guess.soloPeak),
      alone: pieces.map(aloneOf),
      exact: all.next === null && only.next === null,
    };
  }

  const render = (score: Score, part: string, index: number) => {
    const [from, to] = [index * SECTION, (index + 1) * SECTION];
    return engine.renderSection(score, part, from, to, recorded(score, part, from, to));
  };

  /** US-66: the samples of a recording that a section needs. Throws Waiting until they are here. */
  function recorded(score: Score, id: string, from: number, to: number) {
    const src = score.parts.find((part) => part.id === id)!.audio?.src;
    if (src === undefined) return undefined;
    const range = engine.audioRange(score, id, from, to);
    if (range.from >= range.to) return new Float32Array();
    const key = JSON.stringify([src, range.from, range.to]);
    const known = read.get(key);
    if (known) return known;
    const keep = (samples: Float32Array<ArrayBuffer>) => void remember(read, key, KEEP_READ, () => samples);
    const problem = (error: unknown) => {
      if (!(error instanceof RecordingProblem)) throw error;
      const { message, hint } = error.problem;
      throw new ScoreError([{ code: "AUDIO_INVALID", message: `${src}: ${message}`, hint }]);
    };
    const get = (file: AudioFile) => file.read(range.from, range.to);
    throw new Waiting(audio.open(addressOf(files, src), src).then(get).then(keep).catch(problem));
  }

  /** The page thinks that a worker without a sign for long is stuck. */
  async function wait({ ready }: Waiting) {
    const now = song!;
    const sign = setInterval(
      () => post({ type: "making", version: latest, part: now.pieces[0]!.part }),
      STILL_HERE_MS,
    );
    try {
      await ready;
    } catch (error) {
      // A newer song may not need the file any more.
      if (song === now) throw error;
    } finally {
      clearInterval(sign);
    }
  }

  /** The first section to play through the effects, so that they sound right in this one. */
  function startOf(piece: Piece, index: number): number {
    const start = Math.floor(engine.effectsStart(piece.score, piece.part, index * SECTION) / SECTION);
    // Going on from what they hold is exact, and less work.
    return Math.max(start, ...[...piece.memories.keys()].filter((at) => at <= index));
  }

  /**
   * US-84: makes one section that the effects need and that is missing. Returns false when all are
   * there. A long echo needs many, and a newer change must not wait for all of them.
   */
  function prepare(piece: Piece, index: number): boolean {
    const { own, part } = piece;
    if (!own) return false;
    for (let at = startOf(piece, index); at <= index; at++) {
      const name = `${own.key} ${at}`;
      const known = plain.get(name) ?? made.get(`${pieces.get(own.key)?.name} ${at}`);
      if (!known) post({ type: "making", version: latest, part });
      const most = Math.max(KEEP_OWN, (song?.pieces.length ?? 1) * KEEP);
      remember(plain, name, most, () => known ?? render(own.score, part, at).samples);
      if (!known) return true;
    }
    return false;
  }

  /** The sections that it needs must be there. */
  function withEffects(piece: Piece, { key }: { key: string }, index: number) {
    const start = startOf(piece, index);
    let memory = piece.memories.get(start);
    for (let at = start; ; at++) {
      const samples = plain.get(`${key} ${at}`)!;
      const section = engine.renderEffects(piece.score, piece.part, at * SECTION, samples, memory);
      memory = section.memory;
      if (at < index) continue;
      remember(piece.memories, index + 1, KEEP_MEMORIES, () => section.memory);
      return section;
    }
  }

  /** Makes a section of one piece and measures it. */
  function make(piece: Piece, index: number): Float32Array<ArrayBuffer> {
    post({ type: "making", version: latest, part: piece.part });
    const from = index * SECTION;
    const { samples, power } = piece.own
      ? withEffects(piece, piece.own, index)
      : render(piece.score, piece.part, index);
    if (isDamaged(samples)) {
      const message = `The part "${piece.part}" makes a sound that cannot be played.`;
      const hint = "Undo the last change to this part or to its sound.";
      throw new ScoreError([{ code: "SCORE_INVALID", message, hint }]);
    }
    piece.power.set(power, index * STEPS);
    for (let i = 0; i < samples.length; i++) {
      const step = Math.floor((from + i) / STEP);
      const value = Math.abs(samples[i]!);
      if (value > piece.peaks[step]!) piece.peaks[step] = value;
    }
    piece.known.add(index);
    return samples;
  }

  /** Measures the mix in a section whose pieces are all there. */
  function measure({ mix, solo }: Song, index: number, samplesOf: (piece: Piece) => Float32Array) {
    for (const one of new Set([mix, solo])) {
      if (one.peaks.has(index)) continue;
      const parts = one.parts.map(({ piece, gain, pan }) => ({ gain, pan, samples: samplesOf(piece) }));
      const { peak, power } = measureMix(parts);
      one.power.set(power, index * STEPS);
      one.peaks.set(index, peak);
    }
  }

  const isMeasured = ({ mix, solo, pieces }: Song, index: number) =>
    mix.peaks.has(index) && solo.peaks.has(index) && pieces.every((piece) => piece.known.has(index));

  function report(song: Song, complete: boolean) {
    const level = levelOf(song);
    const peaks = JSON.stringify([song.version, level.peak, level.soloPeak, level.exact]);
    const now = performance.now();
    if (!complete && peaks === reported.peaks && now - reported.at < REPORT_MS) return;
    reported = { at: now, peaks };
    const strength = strengthOf(song);
    const parts = song.places.map(({ id, gain }) => {
      const power = strength.parts.get(id)!;
      return [id, gain ? relative(power) : new Float64Array(power.length)];
    });
    const energy = { mix: relative(strength.mix), parts: Object.fromEntries(parts) };
    post({ type: "measured", version: song.version, level, energy, complete });
  }

  /** Does one small piece of work. Returns false when there is nothing left to do. */
  function step(): boolean {
    const [next] = wanted;
    const now = song!;
    if (next) {
      const own = next.pieces.flatMap((name) => byName.get(name) ?? []);
      // An earlier version may still play, and a broken one must not get in its way.
      const isNow = !now.broken && own.every((piece) => now.pieces.includes(piece));
      // The level of a section is known before it is played, so that it is never too loud.
      const needed = isNow && !isMeasured(now, next.index) ? new Set([...own, ...now.pieces]) : own;
      const nameOf = (piece: Piece) => `${piece.name} ${next.index}`;
      for (const piece of needed) {
        if (made.has(nameOf(piece))) continue;
        const known = measuring.index === next.index ? measuring.made.get(piece.name) : undefined;
        if (!known && prepare(piece, next.index)) return true;
        const samples = known ?? make(piece, next.index);
        remember(made, nameOf(piece), Math.max(1, now.pieces.length) * KEEP, () => samples);
        return true;
      }
      if (isNow) measure(now, next.index, (piece) => made.get(nameOf(piece))!);
      wanted.shift();
      const found = own.map((piece) => ({
        piece: piece.name,
        // A copy, because this side keeps its own to work out the next mix.
        samples: remember(made, nameOf(piece), Infinity, () => new Float32Array()).slice(),
      }));
      post(
        {
          ...{ type: "section", version: now.version, level: levelOf(now) },
          section: { index: next.index, pieces: found },
        },
        found.map(({ samples }) => samples.buffer),
      );
      if (isNow) report(now, false);
      return true;
    }
    if (now.finished) return false;
    const index = nextToMeasure(now);
    if (index === null) {
      now.finished = true;
      report(now, true);
      return false;
    }
    if (measuring.index !== index) measuring = { index, made: new Map() };
    const kept = (piece: Piece) => made.get(`${piece.name} ${index}`) ?? measuring.made.get(piece.name);
    const missing = now.pieces.find((piece) => !kept(piece));
    if (missing) {
      if (prepare(missing, index)) return true;
      measuring.made.set(missing.name, make(missing, index));
      return true;
    }
    measure(now, index, (piece) => kept(piece)!);
    report(now, false);
    return true;
  }

  /** First what needs no new sound, then what may be the loudest moment, then the rest. */
  function nextToMeasure(song: Song): number | null {
    const open = Array.from({ length: song.count }, (_, i) => i).filter((i) => !isMeasured(song, i));
    const ready = open.find((i) => song.pieces.every((piece) => made.has(`${piece.name} ${i}`)));
    const louder = () => peakOf(song.mix, song.count).next ?? peakOf(song.solo, song.count).next;
    if (measuring.made.size && open.includes(measuring.index)) return measuring.index;
    return ready ?? louder() ?? open[0] ?? null;
  }

  async function work() {
    for (;;) {
      await otherMessages();
      if (!song) return;
      try {
        try {
          if (!step()) return;
        } catch (error) {
          if (!(error instanceof Waiting)) throw error;
          await wait(error);
        }
      } catch (error) {
        if (!(error instanceof ScoreError)) throw error;
        // The page goes back to an earlier version, and asks for what it needs of that one.
        wanted = [];
        song.finished = song.broken = true;
        post({ type: "problem", version: song.version, issues: error.issues });
      }
    }
  }
  /** Resolves when all work is done. */
  const goOn = () => (working ??= work().finally(() => (working = null)));

  return async (request) => {
    if (request.type === "note") {
      const answer = tryNote(engine, request);
      const transfer = answer.samples ? [answer.samples.buffer] : [];
      return post({ type: "note", id: request.id, ...answer }, transfer);
    }
    if (request.type === "want") {
      wanted = [...request.sections];
      // What the page still plays stays known, also after many changes.
      for (const { pieces: names } of wanted) {
        for (const piece of names.flatMap((name) => byName.get(name) ?? []))
          remember(pieces, piece.key, Infinity, () => piece);
      }
      return goOn();
    }
    latest = request.version;
    await otherMessages();
    if (request.version !== latest) return;
    try {
      files = request.files ?? "";
      load(request.version, request.text, request.solo ?? []);
    } catch (error) {
      if (!(error instanceof ScoreError)) throw error;
      return post({ type: "problem", version: request.version, issues: error.issues });
    }
    // Its answers go to the newest version, so an older wish may no longer matter.
    await goOn();
  };
}

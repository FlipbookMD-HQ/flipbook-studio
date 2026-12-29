import { atMost, LOUDEST, type Place, placesOf } from "./mix";
import { type Energy, type Level, RATE, SECTION, type Section, sectionsIn } from "./sound";
import type { SongSound, Wanted } from "./sound";

// US-80: plays a song's parts together with Web Audio (tech-spec D79).
//
// Playing is a row of "passes". A pass plays every part from one place in the song to another.
// Jumping, repeating and changing the song all start a new pass and fade the old one out at the
// same moment, so there is never a gap or a click.
//
// US-82: the sound comes in sections of 4 seconds. A pass places each one at its exact sample. Only
// the sections near the marker are kept, and a song plays only when all its parts are there.

/** Seconds in which one pass takes over from another. It ends where the new one begins. */
const FADE = 0.006;
/** Seconds between a request and its sound: enough for the browser to prepare it in time. */
const LEAD = 0.03;
/** Repeats are planned this many seconds ahead. */
const AHEAD = 2;
const TICK_MS = 200;
/** Volume and position glide to a new value: this many seconds for two thirds of the way. */
const GLIDE = 0.003;
const START_MS = 3000;
/** Seconds of sound that must be ready before a pass starts, and below which it pauses. */
const MARGIN = 0.3;
/** Sections after the marker that are kept ready. */
const NEXT = 5;
/** The longest repeated range that is kept whole, in seconds. */
const MOST_REPEATED = 60;

/** Whole samples, so that the browser never has to guess values between them. */
const whole = (seconds: number) => Math.round(seconds * RATE) / RATE;

const SILENT: Level = { peak: 0, soloPeak: 0, alone: [], exact: false };

/** While it is "waiting", the song goes on by itself as soon as its sound is ready. */
export type PlayerState = "stopped" | "waiting" | "playing";
export interface Range {
  from: number;
  to: number;
}

interface Voice {
  source: AudioBufferSourceNode;
  fade: GainNode;
}
/** One part in a pass: its sections share one fade. */
interface PassPart {
  piece: string;
  fade: GainNode;
  /** Sections that have not ended yet. */
  sources: Set<AudioBufferSourceNode>;
}
interface Pass extends Range {
  /** The time on the audio clock when `from` is heard. */
  at: number;
  /** Seconds before `at` in which the pass fades in. */
  lead: number;
  /** Whether another pass follows. */
  repeats: boolean;
  /** Whether it ends before the song does, so that it has to fade out. */
  fades: boolean;
  parts: PassPart[];
  /** The next section to place, and the last one that it needs. */
  next: number;
  last: number;
}
interface Channel {
  gain: GainNode;
  pan: StereoPannerNode;
}

const endOf = (pass: Pass) => pass.at + pass.to - pass.from;

/** How loud a pass is at a time on the audio clock. */
function levelAt(pass: Pass, time: number): number {
  const rise = pass.lead ? (time - pass.at + pass.lead) / pass.lead : 1;
  const fall = pass.fades ? (endOf(pass) - time) / FADE : 1;
  return Math.min(1, Math.max(0, Math.min(rise, fall)));
}

const sectionAt = (sound: SongSound, seconds: number) =>
  Math.min(sectionsIn(sound.duration) - 1, Math.max(0, Math.floor(Math.round(seconds * RATE) / SECTION)));
/** The last section that is needed to play up to a time. */
const sectionBefore = (sound: SongSound, seconds: number) => sectionAt(sound, seconds - 1 / RATE);

/** The sections to have for a place in a song, the most urgent first. */
export function sectionsFor(sound: SongSound, place: number, range: Range | null): number[] {
  const inside = range && place < range.to ? range : null;
  const here = sectionAt(sound, place);
  const end = sectionBefore(sound, inside?.to ?? sound.duration);
  const upTo = (from: number, to: number) =>
    Array.from({ length: Math.max(0, Math.min(to, end) - from + 1) }, (_, i) => from + i);
  // A pass fades in just before its place.
  const all = [here, sectionAt(sound, place - FADE), ...upTo(here + 1, here + NEXT)];
  if (inside) {
    const first = sectionAt(sound, inside.from);
    all.push(first, sectionAt(sound, inside.from - FADE), first + 1);
    if (inside.to - inside.from <= MOST_REPEATED) all.push(...upTo(first, end));
  }
  all.push(here - 1);
  return [...new Set(all)].filter((index) => index >= 0 && index <= Math.max(end, here));
}

/** Where a time is in the song, in beats, and back. Between two beats the tempo is taken as steady. */
function beatPoints({ beatTimes, endBeat, duration }: SongSound): { beat: number; time: number }[] {
  const points = beatTimes.map((time, beat) => ({ beat, time }));
  return [...points.filter((point) => point.beat < endBeat), { beat: endBeat, time: duration }];
}
function convert(points: { beat: number; time: number }[], from: "beat" | "time", value: number): number {
  const to = from === "beat" ? "time" : "beat";
  const found = points.findIndex((point) => point[from] >= value);
  const next = found < 0 ? points.length - 1 : Math.max(1, found);
  const a = points[next - 1]!;
  const b = points[next]!;
  const size = b[from] - a[from];
  return size > 0 ? a[to] + ((value - a[from]) / size) * (b[to] - a[to]) : a[to];
}
export const beatAt = (sound: SongSound, time: number) => convert(beatPoints(sound), "time", time);
/** The same as `beatAt`, for many times. */
export function beatsOf(sound: SongSound): (time: number) => number {
  const points = beatPoints(sound);
  return (time) => convert(points, "time", time);
}
export const timeAt = (sound: SongSound, beat: number) =>
  beat >= sound.endBeat ? sound.duration : convert(beatPoints(sound), "beat", beat);

export class Player {
  #context: BaseAudioContext | null = null;
  /** US-67: what is heard now, left and right, before a mix that is too loud is turned down. */
  #meters: AnalyserNode[] = [];
  /** The volumes of the open song. They are newer than those of `sound`, which takes a moment. */
  #wanted: { song: Place[]; heard: Place[] } | null = null;
  /** Turns down a whole mix that is too loud, as the engine does in an export. */
  #limit: GainNode | null = null;
  #sides: ChannelSplitterNode | null = null;
  #channels = new Map<string, Channel>();
  /** The sections near the marker, by piece and then by index. */
  #buffers = new Map<string, Map<number, AudioBuffer>>();
  #sound: SongSound | null = null;
  #level: Level = SILENT;
  #energy: Energy | null = null;
  /** A newer version that takes over once its first sections are there. */
  #next: { sound: SongSound; level: Level; energy?: Energy; complete?: boolean } | null = null;
  /** The last version that worked, for when a newer one turns out not to. */
  #good: { sound: SongSound; level: Level; measured: boolean } | null = null;
  #worked = false;
  #measured = false;
  /** What the worker was asked for. */
  #asked = new Set<string>();
  #passes: Pass[] = [];
  #state: PlayerState = "stopped";
  /** The position while nothing plays. */
  #rest = 0;
  /** US-89: seconds to play instead of the song's own length: less of it, or silence after it. */
  #length: number | null = null;
  /** The repeated range, in beats, so it stays on the same music when the tempo changes. */
  #range: Range | null = null;
  #timer: ReturnType<typeof setInterval> | undefined;
  /** Wall clock minus audio clock. It jumps when the computer slept or the sound was held up. */
  #drift = 0;
  #listeners = new Set<() => void>();
  /** US-63: the note that is being tried. */
  #note: (Voice & { gain: number }) | null = null;

  constructor(
    private readonly createContext: () => BaseAudioContext = () => new AudioContext({ sampleRate: RATE }),
    /** Asks for sections. They come back through `add`. */
    private readonly want: (sections: Wanted[]) => void = () => {},
  ) {}

  get state(): PlayerState {
    return this.#state;
  }
  get sound(): SongSound | null {
    return this.#sound;
  }

  /** How loud the song is, as far as is known. */
  get level(): Level {
    return this.#level;
  }
  /** How strong the song is over time, as far as is known. */
  get energy(): Energy | null {
    return this.#energy;
  }
  /** US-89: where playing ends, in seconds. */
  get end(): number {
    return this.#length ?? this.#sound?.duration ?? 0;
  }
  /** Whether the song can start at the current position. */
  get isReady(): boolean {
    return this.#sound !== null && this.#isReady(this.#sound, this.#startPlace());
  }

  /** Whether the worker still has to send sections that were asked for. */
  get isMissing(): boolean {
    return this.#asked.size > 0;
  }

  /** Seconds from the start of the song, as heard now. */
  get position(): number {
    if (this.#state !== "playing" || !this.#context) return this.#rest;
    // The clock is ahead of what the speakers play, most of all with wireless headphones.
    const delay = (this.#context as AudioContext).outputLatency || 0;
    return this.#positionAt(this.#context.currentTime - delay);
  }

  /** Calls back when `state` or `sound` changes, or the position jumps. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #changed() {
    for (const listener of this.#listeners) listener();
  }

  /** US-89: a scene can be longer or shorter than its song. Null plays the song as it is. */
  setLength(seconds: number | null) {
    if (seconds === this.#length) return;
    const before = this.end;
    this.#length = seconds;
    if (!this.#sound || this.end === before) return;
    if (this.#state === "playing") {
      const at = this.#soon();
      const place = this.#positionAt(at);
      if (place < this.end) this.#go(place, at);
      else this.seek(this.end);
    } else this.#rest = Math.min(this.#rest, this.end);
    this.#changed();
    this.#ask();
  }

  /** Uses a new version of the song. While playing, it takes over at the same beat, once it is ready. */
  load(sound: SongSound, level: Level) {
    // It may come from a new worker, which knows nothing about what was asked before.
    this.#asked.clear();
    if (this.#state === "playing" && this.#sound) {
      this.#next = { sound, level };
      this.#advance();
    } else this.#adopt(sound, level);
    this.#ask();
  }

  /** Takes sections in. Those that are not needed any more are dropped. */
  add({ index, pieces }: Section, version: number, level: Level) {
    for (const { piece, samples } of pieces) {
      const buffer = new AudioBuffer({
        length: Math.max(1, samples.length),
        numberOfChannels: 1,
        sampleRate: RATE,
      });
      buffer.copyToChannel(samples, 0);
      let own = this.#buffers.get(piece);
      if (!own) this.#buffers.set(piece, (own = new Map()));
      own.set(index, buffer);
      this.#asked.delete(`${piece} ${index}`);
    }
    this.measure(version, level);
    if (this.#state === "playing") {
      // Too late for its place: everything waits, and then goes on together.
      if (!this.#pauseBefore(0.02)) for (const pass of this.#passes) this.#place(pass);
      this.#advance();
    }
    this.#resume();
    this.#ask();
  }

  /** Uses what the worker found out about the level and the strength of a version. */
  measure(version: number, level: Level, energy?: Energy, complete = false) {
    // What is known before a version takes over must not be lost: nothing may come after it.
    if (this.#next?.sound.version === version)
      this.#next = { ...this.#next, level, ...(energy ? { energy, complete } : {}) };
    if (this.#sound?.version !== version) return;
    const isNew = JSON.stringify(level) !== JSON.stringify(this.#level);
    this.#level = level;
    if (energy) this.#energy = energy;
    if (complete) this.#measured = true;
    if (isNew && this.#state === "playing") this.#mix(this.#context!.currentTime);
    if (isNew || energy) this.#changed();
  }

  /** This version cannot be played after all, so the one before it comes back. */
  giveUp(version: number) {
    // The worker forgets what was asked when a version fails.
    this.#asked.clear();
    if (this.#next?.sound.version === version) this.#next = null;
    if (this.#sound?.version !== version) {
      // Nothing better will come for a song that waits.
      if (this.#state === "waiting" && !this.isReady) this.stop();
      return this.#ask();
    }
    const good = this.#good;
    this.#good = null;
    this.#worked = false;
    if (good) return this.load(good.sound, good.level);
    this.stop();
    this.#sound = null;
    this.#energy = null;
    this.#level = SILENT;
    this.#buffers.clear();
    this.#changed();
  }

  /** Switches to a version of the song: at once, and at the same beat. */
  #adopt(sound: SongSound, level: Level) {
    const before = this.#sound;
    const measured = this.#next?.sound === sound ? this.#next : null;
    // A version that was measured to its end is known to work everywhere.
    const worked = this.#worked || this.#measured || this.isReady;
    if (before && worked && (this.#measured || !this.#good?.measured))
      this.#good = { sound: before, level: this.#level, measured: this.#measured };
    this.#sound = sound;
    this.#level = level;
    this.#next = null;
    if (measured?.energy) this.#energy = measured.energy;
    this.#worked = false;
    this.#measured = measured?.complete ?? false;
    if (this.#state === "playing" && this.#context) {
      const at = this.#soon();
      const place = this.#sameBeat(before, sound, this.#positionAt(at));
      this.#mix(at - 5 * GLIDE);
      if (!before || !sameMusic(before, sound)) this.#restart(place, at);
    } else {
      this.#rest = this.#sameBeat(before, sound, this.#rest);
      this.#resume();
    }
    this.#changed();
  }

  #sameBeat(before: SongSound | null, sound: SongSound, time: number): number {
    // After the end of the song, there are no beats.
    const steady =
      !before ||
      time > before.duration ||
      before.beatTimes.every((at, i) => i >= sound.beatTimes.length || at === sound.beatTimes[i]);
    const place = steady ? time : timeAt(sound, Math.min(beatAt(before, time), sound.endBeat));
    return Math.min(place, this.#length ?? sound.duration);
  }

  /** Lets a newer version take over when it is ready where the song plays. */
  #advance() {
    if (!this.#next || this.#state !== "playing") return;
    const { sound, level } = this.#next;
    const place = this.#sameBeat(this.#sound, sound, this.#positionAt(this.#soon()));
    if (this.#isReady(sound, place)) this.#adopt(sound, level);
  }

  #has = (sound: SongSound, index: number) =>
    sound.parts.every(({ piece }) => this.#buffers.get(piece)?.has(index));

  /** Whether there is enough sound to play from a place, with all its parts. */
  #isReady(sound: SongSound, place: number): boolean {
    const range = this.#repeated(sound);
    const inside = range && place < range.to ? range : null;
    if (place - FADE >= sound.duration && !inside) return true; // Only silence.
    const until = place + MARGIN;
    const needed = [
      sectionAt(sound, place - FADE),
      sectionAt(sound, place),
      sectionBefore(sound, Math.min(until, inside?.to ?? sound.duration)),
    ];
    if (inside && until > inside.to)
      needed.push(sectionAt(sound, inside.from - FADE), sectionAt(sound, inside.from));
    return needed.every((index) => this.#has(sound, index));
  }

  /** Asks for what is missing near the marker, and lets go of what is far from it. */
  #ask() {
    const sound = this.#sound;
    if (!sound) return;
    const place = this.#state === "playing" ? this.position : this.#startPlace();
    const own = sectionsFor(sound, place, this.#repeated(sound)).map((index) => ({ sound, index }));
    const next = this.#next?.sound;
    const newer = next
      ? sectionsFor(next, this.#sameBeat(sound, next, place), this.#repeated(next)).map((index) => ({
          ...{ sound: next, index },
        }))
      : [];
    // What plays now must not run out while the newer version is made.
    const all = [...own.slice(0, 3), ...newer, ...own.slice(3)];
    const keep = new Map<string, Set<number>>();
    const missing: Wanted[] = [];
    for (const { sound, index } of all) {
      const pieces = [...new Set(sound.parts.map(({ piece }) => piece))].filter((piece) => {
        const own = keep.get(piece) ?? new Set();
        keep.set(piece, own);
        const isNew = !own.has(index);
        own.add(index);
        return isNew && !this.#buffers.get(piece)?.has(index);
      });
      if (pieces.length) missing.push({ index, pieces });
    }
    for (const [piece, sections] of this.#buffers) {
      for (const index of sections.keys()) if (!keep.get(piece)?.has(index)) sections.delete(index);
      if (!sections.size) this.#buffers.delete(piece);
    }
    const names = missing.flatMap(({ index, pieces }) => pieces.map((piece) => `${piece} ${index}`));
    if (names.every((name) => this.#asked.has(name))) return;
    this.#asked = new Set(names);
    this.want(missing);
  }

  /** US-67: volume, position, mute and solo. They are heard at once, and no sound is made again. */
  mix(parts: Parameters<typeof placesOf>[0], solo: readonly string[] = []) {
    this.#wanted = { song: placesOf(parts), heard: placesOf(parts, solo) };
    if (this.#state === "playing" && this.#context) this.#mix(this.#context.currentTime);
  }

  /** The loudest value of the last moment, before a mix that is too loud is turned down. */
  get loudnessNow(): number {
    if (this.#state !== "playing") return 0;
    let most = 0;
    for (const meter of this.#meters) {
      meter.getFloatTimeDomainData(this.#moment);
      for (const value of this.#moment) most = Math.max(most, Math.abs(value));
    }
    return most;
  }
  /** 43 ms: longer than the time between two pictures on the screen. */
  #moment = new Float32Array(2048);

  /** Starts from the current position, or waits for the song's sound. Throws if there is no audio. */
  async play(): Promise<void> {
    if (this.#state !== "stopped") return;
    this.#state = "waiting";
    this.#changed();
    try {
      this.#context ??= this.#open();
      await wake(this.#context);
    } catch (error) {
      this.stop();
      throw error;
    }
    this.#resume();
  }

  /** Starts a song that waits, if its sound is there. */
  #resume() {
    if (this.#state === "waiting" && this.#context && isAwake(this.#context) && this.isReady) this.#begin();
  }

  /** Stops, and stays at the current position. */
  stop() {
    if (this.#state === "stopped") return;
    this.#rest = this.position;
    this.#halt();
  }

  /** US-63: plays one note at once, also over the song. A new one replaces the one before it. */
  async audition(samples: Float32Array<ArrayBuffer>): Promise<void> {
    const context = (this.#context ??= this.#open());
    await wake(context);
    if (this.#context !== context) return; // The song was closed meanwhile.
    const at = this.#soon();
    this.#hush(at);
    const buffer = new AudioBuffer({
      length: Math.max(1, samples.length),
      numberOfChannels: 1,
      sampleRate: RATE,
    });
    buffer.copyToChannel(samples, 0);
    const peak = samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
    const gain = peak > LOUDEST ? LOUDEST / peak : 1;
    const source = new AudioBufferSourceNode(context, { buffer });
    const fade = new GainNode(context, { gain });
    source.connect(fade).connect(context.destination);
    const note = { source, fade, gain };
    source.onended = () => {
      fade.disconnect();
      if (this.#note === note) this.#note = null;
    };
    source.start(at);
    this.#note = note;
  }

  /** Fades out the note that is being tried. */
  #hush(at: number) {
    if (!this.#note) return;
    const { source, fade, gain } = this.#note;
    fade.gain.setValueAtTime(gain, at - FADE);
    fade.gain.linearRampToValueAtTime(0, at);
    source.stop(at);
    this.#note = null;
  }

  seek(seconds: number) {
    const place = whole(Math.min(Math.max(0, seconds), this.end));
    if (this.#state === "playing") this.#go(place, this.#soon());
    this.#rest = place;
    this.#resume();
    this.#changed();
    this.#ask();
  }

  /** Plays from another place, or waits there until its sound is ready. */
  #go(place: number, at: number) {
    if (this.#isReady(this.#sound!, place)) return this.#restart(place, at);
    this.#pause(place);
  }

  /** Falls silent until the sound for this place is ready. */
  #pause(place: number) {
    this.#cut(this.#soon());
    clearInterval(this.#timer);
    this.#rest = place;
    this.#state = "waiting";
    // Without its next section, the song cannot go on. A newer version is as good.
    if (this.#next) this.#adopt(this.#next.sound, this.#next.level);
    this.#changed();
    this.#ask();
  }

  /** Pauses when a section is still missing this many seconds before it is heard. */
  #pauseBefore(seconds: number): boolean {
    const pass = this.#passes.find((pass) => pass.next <= pass.last);
    if (!pass) return false;
    const starts = (pass.next * SECTION) / RATE;
    const time = pass.at + Math.max(starts, pass.from - pass.lead) - pass.from;
    if (time > this.#context!.currentTime + seconds) return false;
    this.#pause(this.#positionAt(Math.min(time, this.#soon())));
    return true;
  }

  /** Repeats a range given in beats: at least one beat, and never past the end. */
  repeat(range: Range | null) {
    const from = range && Math.max(0, range.from);
    this.#range = range && from !== null ? { from, to: Math.max(from + 1, range.to) } : null;
    const seconds = this.#repeated();
    const { position } = this;
    if (seconds && (position < seconds.from || position >= seconds.to)) this.seek(seconds.from);
    else if (this.#state === "playing") {
      const at = this.#soon();
      this.#go(this.#positionAt(at), at);
    }
    this.#ask();
  }

  /** Stops for good and gives the audio device back. `play` would open it again. */
  close() {
    this.stop();
    const context = this.#context;
    if (context && isLive(context)) void context.close().catch(() => {});
    this.#context = null;
    this.#note = null;
    this.#limit = null;
    this.#meters = [];
    this.#sides = null;
    this.#channels.clear();
  }

  #open(): BaseAudioContext {
    const context = this.createContext();
    this.#limit = new GainNode(context);
    this.#limit.connect(context.destination);
    if (isLive(context)) {
      const sides = new ChannelSplitterNode(context, { numberOfOutputs: 2 });
      this.#meters = [0, 1].map((side) => {
        const meter = new AnalyserNode(context, { fftSize: 2048 });
        sides.connect(meter, side);
        return meter;
      });
      this.#sides = sides;
    }
    // For example, the output device went away, or another app took it.
    const onState = () => {
      if (this.#context === context && context.state !== "running" && this.#state === "playing") this.stop();
    };
    if (isLive(context)) context.addEventListener("statechange", onState);
    return context;
  }

  #soon = () => whole(this.#context!.currentTime + LEAD);

  #repeated(sound = this.#sound): Range | null {
    if (!sound || !this.#range) return null;
    const from = whole(timeAt(sound, this.#range.from));
    const to = whole(Math.min(timeAt(sound, this.#range.to), this.#length ?? Infinity));
    // Nothing is left to repeat when the song became shorter than the range.
    return to - from > 2 * FADE ? { from, to } : null;
  }

  #positionAt(time: number): number {
    const pass = this.#passes.findLast((pass) => pass.at <= time) ?? this.#passes[0];
    if (!pass) return this.#rest;
    return Math.min(Math.max(pass.from, pass.from + time - pass.at), pass.to);
  }

  /** Where the song starts when it is played now. */
  #startPlace(): number {
    const range = this.#repeated();
    if (range && (this.#rest < range.from || this.#rest >= range.to)) return range.from;
    return this.#sound && this.#rest >= this.end ? 0 : this.#rest;
  }

  #begin() {
    const context = this.#context!;
    this.#rest = this.#startPlace();
    this.#worked = true;
    this.#state = "playing";
    this.#drift = Date.now() / 1000 - context.currentTime;
    const at = this.#soon();
    this.#mix(null);
    this.#restart(this.#rest, at);
    clearInterval(this.#timer);
    if (isLive(context)) this.#timer = setInterval(this.#tick, TICK_MS);
    this.#changed();
  }

  #halt() {
    if (this.#context) this.#cut(this.#soon());
    clearInterval(this.#timer);
    this.#state = "stopped";
    // Nothing plays, so a newer version does not have to wait any more.
    if (this.#next) this.#adopt(this.#next.sound, this.#next.level);
    this.#changed();
    this.#ask();
  }

  #tick = () => {
    const context = this.#context!;
    const drift = Date.now() / 1000 - context.currentTime;
    // The computer slept. Do not start making sound by itself when it wakes up.
    if (Math.abs(drift - this.#drift) > 1.5) return this.stop();
    this.#drift = drift; // It grows slowly while, for example, wireless headphones start.
    const last = this.#passes.at(-1);
    if (last && !last.repeats && context.currentTime >= endOf(last)) {
      this.#rest = 0;
      return this.#halt();
    }
    this.#passes = this.#passes.filter((pass) => pass === last || endOf(pass) > context.currentTime - 1);
    this.#plan();
    if (this.#pauseBefore(MARGIN)) return;
    this.#advance();
    this.#ask();
  };

  /** Replaces everything that plays with a pass that starts at `from`, at the time `at`. */
  #restart(from: number, at: number) {
    this.#cut(at);
    this.#start(whole(from), at);
    this.#plan();
  }

  /** Plans the next repeats. */
  #plan() {
    const range = this.#repeated();
    const now = this.#context!.currentTime;
    const until = now + AHEAD;
    // The browser held the timer up for too long, so the repeats ran out.
    if (range && this.#passes.at(-1)?.repeats && endOf(this.#passes.at(-1)!) < now) {
      this.#cut(this.#soon());
      this.#start(range.from, this.#soon());
    }
    for (let last = this.#passes.at(-1); range && last?.repeats && endOf(last) < until;) {
      last = this.#start(range.from, whole(endOf(last)));
    }
  }

  #start(from: number, at: number): Pass {
    const range = this.#repeated();
    const repeats = range !== null && from < range.to;
    // Start a little early and quietly, so the first beat is already at full strength.
    const lead = whole(Math.min(FADE, from));
    const sound = this.#sound!;
    const to = repeats ? range.to : this.end;
    const fades = repeats || to < sound.duration;
    const begin = from - lead;
    const pass: Pass = {
      ...{ at, from, to, lead, repeats, fades, parts: [] },
      ...{ next: sectionAt(sound, begin), last: sectionBefore(sound, Math.min(to, sound.duration)) },
    };
    const context = this.#context!;
    const end = endOf(pass);
    // After the song, the pass only counts the time.
    if (begin >= sound.duration) pass.next = pass.last + 1;
    for (const { id, piece } of begin < sound.duration ? sound.parts : []) {
      const fade = new GainNode(context);
      fade.gain.setValueAtTime(lead ? 0 : 1, at - lead);
      if (lead) fade.gain.linearRampToValueAtTime(1, at);
      if (fades) {
        fade.gain.setValueAtTime(1, Math.max(at, end - FADE));
        fade.gain.linearRampToValueAtTime(0, end);
      }
      fade.connect(this.#channel(id).gain);
      pass.parts.push({ piece, fade, sources: new Set() });
    }
    this.#passes.push(pass);
    this.#place(pass);
    return pass;
  }

  /** Places the next sections of a pass that are ready, each at its exact sample. */
  #place(pass: Pass) {
    const begin = pass.from - pass.lead;
    for (; pass.next <= pass.last; pass.next++) {
      const buffers = pass.parts.map(({ piece }) => this.#buffers.get(piece)?.get(pass.next));
      if (!buffers.every((buffer) => buffer !== undefined)) return;
      const starts = (pass.next * SECTION) / RATE;
      const first = Math.max(starts, begin);
      const isLast = pass.next === pass.last;
      for (const [i, { fade, sources }] of pass.parts.entries()) {
        const source = new AudioBufferSourceNode(this.#context!, { buffer: buffers[i]! });
        source.connect(fade);
        source.onended = () => {
          sources.delete(source);
          if (isLast || !this.#passes.includes(pass)) if (!sources.size) fade.disconnect();
        };
        source.start(whole(pass.at + first - pass.from), whole(first - starts));
        if (pass.fades && isLast) source.stop(endOf(pass)); // Only allowed once it has a start.
        sources.add(source);
      }
    }
  }

  /** Fades everything out so that it is silent at `at`. */
  #cut(at: number) {
    const from = at - FADE;
    for (const pass of this.#passes) {
      const begins = pass.at - pass.lead;
      for (const { fade, sources } of pass.parts) {
        if (begins >= from) {
          fade.disconnect();
        } else if (endOf(pass) > from) {
          const level = levelAt(pass, from);
          fade.gain.cancelScheduledValues(from);
          // A ramp, because the time may fall inside one that was just cancelled.
          fade.gain.linearRampToValueAtTime(level, from);
          fade.gain.linearRampToValueAtTime(0, at);
        }
        for (const source of sources) source.stop(Math.max(0, at));
      }
    }
    this.#passes = [];
  }

  #channel(id: string): Channel {
    let channel = this.#channels.get(id);
    if (!channel) {
      const context = this.#context!;
      channel = { gain: new GainNode(context), pan: new StereoPannerNode(context) };
      channel.gain.connect(channel.pan).connect(this.#limit!);
      if (this.#sides) channel.pan.connect(this.#sides);
      this.#channels.set(id, channel);
    }
    return channel;
  }

  /** Sets volume, position and the level limit: at once, or gliding from `at`. */
  #mix(at: number | null) {
    const sound = this.#sound!;
    const set = (param: AudioParam, value: number) => {
      param.cancelScheduledValues(at ?? 0);
      if (at === null) param.value = value;
      // It starts from wherever an earlier glide is by then, so many quick changes stay smooth.
      else param.setTargetAtTime(value, Math.max(0, at), GLIDE);
    };
    // A part that was just renamed or removed plays on as it was until its new sound is ready.
    const newest = (wanted: Place[] | undefined, own: Place[]) =>
      own.map((part) => wanted?.find(({ id }) => id === part.id) ?? part);
    const song = newest(this.#wanted?.song, sound.parts);
    const heard = newest(this.#wanted?.heard, sound.parts);
    for (const { id, gain, pan } of heard) {
      const channel = this.#channel(id);
      // The browser places a mono sound 3 dB lower in the middle than the engine does.
      set(channel.gain.gain, gain * Math.SQRT2);
      set(channel.pan.pan, pan);
    }
    for (const [id, { pan }] of this.#channels) {
      if (sound.parts.some((part) => part.id === id)) continue;
      this.#channels.delete(id);
      // Its last sound still fades out.
      setTimeout(() => pan.disconnect(), 1000 * (LEAD + 1));
    }
    const level = this.#level;
    const alone = new Map(sound.parts.map((part, i) => [part.id, level.alone[i] ?? 0]));
    // A part that is heard alone stays as loud as it is in the song. In rare cases it is louder
    // without the others, which counts once the worker has measured these same parts.
    const measured = placesOf(sound.parts, sound.solo);
    const same = heard.every(({ gain }, i) => gain > 0 === measured[i]!.gain > 0);
    const peak = Math.max(
      atMost(song, sound.parts, level.peak, alone),
      same ? atMost(heard, measured, level.soloPeak, alone) : 0,
    );
    set(this.#limit!.gain, peak > LOUDEST ? LOUDEST / peak : 1);
  }
}

/** Whether only volumes and positions differ, so that everything can go on playing. */
const sameMusic = (before: SongSound, { parts, duration, beatTimes, endBeat }: SongSound) =>
  parts.every((part, i) => part.piece === before.parts[i]?.piece && part.id === before.parts[i]?.id) &&
  parts.length === before.parts.length &&
  duration === before.duration &&
  endBeat === before.endBeat &&
  beatTimes.length === before.beatTimes.length &&
  beatTimes.every((time, i) => time === before.beatTimes[i]);

/** False for the tests, which work out the sound without playing it. */
const isLive = (context: BaseAudioContext): context is AudioContext =>
  !(context instanceof OfflineAudioContext);

const isAwake = (context: BaseAudioContext) => !isLive(context) || context.state === "running";

/** Browsers keep audio off until the user does something on the page, such as pressing Play. */
async function wake(context: BaseAudioContext) {
  if (!isLive(context) || context.state === "running") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The browser did not start the sound.")), START_MS);
  });
  try {
    await Promise.race([context.resume(), late]);
  } finally {
    clearTimeout(timer);
  }
}

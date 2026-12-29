import { atMost, LOUDEST, type Place, placesOf } from "./mix";
import type { SongSound } from "./sound";

// US-80: plays a song's parts together with Web Audio (tech-spec D79).
//
// Playing is a row of "passes". A pass plays every part from one place in the song to another.
// Jumping, repeating and changing the song all start a new pass and fade the old one out at the
// same moment, so there is never a gap or a click.

const RATE = 48_000;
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

/** Whole samples, so that the browser never has to guess values between them. */
const whole = (seconds: number) => Math.round(seconds * RATE) / RATE;

export type PlayerState = "stopped" | "waiting" | "playing";
export interface Range {
  from: number;
  to: number;
}

interface Voice {
  source: AudioBufferSourceNode;
  fade: GainNode;
}
interface Pass extends Range {
  /** The time on the audio clock when `from` is heard. */
  at: number;
  /** Seconds before `at` in which the pass fades in. */
  lead: number;
  /** Whether another pass follows, so that this one has to fade out. */
  repeats: boolean;
  voices: Voice[];
}
interface Channel {
  gain: GainNode;
  pan: StereoPannerNode;
}

const endOf = (pass: Pass) => pass.at + pass.to - pass.from;

/** How loud a pass is at a time on the audio clock. */
function levelAt(pass: Pass, time: number): number {
  const rise = pass.lead ? (time - pass.at + pass.lead) / pass.lead : 1;
  const fall = pass.repeats ? (endOf(pass) - time) / FADE : 1;
  return Math.min(1, Math.max(0, Math.min(rise, fall)));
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
  #buffers = new Map<string, AudioBuffer>();
  #sound: SongSound | null = null;
  #passes: Pass[] = [];
  #state: PlayerState = "stopped";
  /** The position while nothing plays. */
  #rest = 0;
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
  ) {}

  get state(): PlayerState {
    return this.#state;
  }
  get sound(): SongSound | null {
    return this.#sound;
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

  /** Uses a new version of the song. While playing, it takes over at the same beat. */
  load(sound: SongSound) {
    const before = this.#sound;
    for (const { id, samples } of sound.parts) {
      if (!samples) continue;
      const buffer = new AudioBuffer({
        length: Math.max(1, samples.length),
        numberOfChannels: 1,
        sampleRate: RATE,
      });
      buffer.copyToChannel(samples, 0);
      this.#buffers.set(id, buffer);
    }
    // The buffers have the samples now, so this copy can go.
    const parts = sound.parts.map(({ id, gain, pan, peak }) => ({ id, gain, pan, peak }));
    const ids = new Set(parts.map((part) => part.id));
    for (const id of this.#buffers.keys()) if (!ids.has(id)) this.#buffers.delete(id);
    this.#sound = { ...sound, parts };

    const samePlace = (time: number) => {
      const steady =
        !before ||
        before.beatTimes.every((at, i) => i >= sound.beatTimes.length || at === sound.beatTimes[i]);
      const place = steady ? time : timeAt(sound, Math.min(beatAt(before, time), sound.endBeat));
      return Math.min(place, sound.duration);
    };
    if (this.#state === "playing" && this.#context) {
      const at = this.#soon();
      const place = samePlace(this.#positionAt(at));
      this.#mix(at - 5 * GLIDE);
      if (!before || !sameMusic(before, sound)) this.#restart(place, at);
    } else {
      this.#rest = samePlace(this.#rest);
      if (this.#state === "waiting" && this.#context) this.#begin();
    }
    this.#changed();
  }

  /** US-67: volume, position, mute and solo. They are heard at once, and no sound is made again. */
  mix(parts: Parameters<typeof placesOf>[0], solo: readonly string[] = []) {
    this.#wanted = { song: placesOf(parts), heard: placesOf(parts, solo) };
    if (this.#state === "playing" && this.#context) this.#mix(this.#context.currentTime);
  }

  /** The loudest value of the last moment, before a mix that is too loud is turned down. */
  get level(): number {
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
    if ((this.#state as PlayerState) === "waiting" && this.#sound) this.#begin();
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
    const place = whole(Math.min(Math.max(0, seconds), this.#sound?.duration ?? 0));
    this.#rest = place;
    if (this.#state === "playing") this.#restart(place, this.#soon());
    this.#changed();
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
      this.#restart(this.#positionAt(at), at);
    }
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

  #repeated(): Range | null {
    const sound = this.#sound;
    if (!sound || !this.#range) return null;
    const from = whole(timeAt(sound, this.#range.from));
    const to = whole(timeAt(sound, this.#range.to));
    // Nothing is left to repeat when the song became shorter than the range.
    return to - from > 2 * FADE ? { from, to } : null;
  }

  #positionAt(time: number): number {
    const pass = this.#passes.findLast((pass) => pass.at <= time) ?? this.#passes[0];
    if (!pass) return this.#rest;
    return Math.min(Math.max(pass.from, pass.from + time - pass.at), pass.to);
  }

  #begin() {
    const context = this.#context!;
    const range = this.#repeated();
    if (range && (this.#rest < range.from || this.#rest >= range.to)) this.#rest = range.from;
    if (this.#rest >= this.#sound!.duration) this.#rest = 0;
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
    this.#changed();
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
    const { duration } = this.#sound!;
    const range = this.#repeated();
    const repeats = range !== null && from < range.to;
    // Start a little early and quietly, so the first beat is already at full strength.
    const lead = whole(Math.min(FADE, from));
    const pass: Pass = { at, from, to: repeats ? range.to : duration, lead, repeats, voices: [] };
    const context = this.#context!;
    const end = endOf(pass);
    for (const [id, buffer] of this.#buffers) {
      const source = new AudioBufferSourceNode(context, { buffer });
      const fade = new GainNode(context);
      fade.gain.setValueAtTime(lead ? 0 : 1, at - lead);
      if (lead) fade.gain.linearRampToValueAtTime(1, at);
      if (repeats) {
        fade.gain.setValueAtTime(1, Math.max(at, end - FADE));
        fade.gain.linearRampToValueAtTime(0, end);
      }
      source.connect(fade).connect(this.#channel(id).gain);
      source.onended = () => fade.disconnect();
      source.start(at - lead, from - lead);
      if (repeats) source.stop(end); // Only allowed once it has a start.
      pass.voices.push({ source, fade });
    }
    this.#passes.push(pass);
    return pass;
  }

  /** Fades everything out so that it is silent at `at`. */
  #cut(at: number) {
    const from = at - FADE;
    for (const pass of this.#passes) {
      const begins = pass.at - pass.lead;
      for (const { source, fade } of pass.voices) {
        if (begins >= from) {
          fade.disconnect();
        } else if (endOf(pass) > from) {
          const level = levelAt(pass, from);
          fade.gain.cancelScheduledValues(from);
          // A ramp, because the time may fall inside one that was just cancelled.
          fade.gain.linearRampToValueAtTime(level, from);
          fade.gain.linearRampToValueAtTime(0, at);
        }
        source.stop(Math.max(0, at));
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
      if (this.#buffers.has(id)) continue;
      this.#channels.delete(id);
      // Its last sound still fades out.
      setTimeout(() => pan.disconnect(), 1000 * (LEAD + 1));
    }
    const alone = new Map(sound.parts.map((part) => [part.id, part.peak]));
    // A part that is heard alone stays as loud as it is in the song. In rare cases it is louder
    // without the others, which counts once the worker has measured these same parts.
    const measured = placesOf(sound.parts, sound.solo);
    const same = heard.every(({ gain }, i) => gain > 0 === measured[i]!.gain > 0);
    const peak = Math.max(
      atMost(song, sound.parts, sound.peak, alone),
      same ? atMost(heard, measured, sound.soloPeak, alone) : 0,
    );
    set(this.#limit!.gain, peak > LOUDEST ? LOUDEST / peak : 1);
  }
}

/** Whether only volumes and positions differ, so that everything can go on playing. */
const sameMusic = (before: SongSound, { parts, duration, beatTimes, endBeat }: SongSound) =>
  parts.every((part, i) => !part.samples && part.id === before.parts[i]?.id) &&
  parts.length === before.parts.length &&
  duration === before.duration &&
  endBeat === before.endBeat &&
  beatTimes.length === before.beatTimes.length &&
  beatTimes.every((time, i) => time === before.beatTimes[i]);

/** False for the tests, which work out the sound without playing it. */
const isLive = (context: BaseAudioContext): context is AudioContext =>
  !(context instanceof OfflineAudioContext);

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

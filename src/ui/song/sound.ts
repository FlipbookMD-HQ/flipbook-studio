import {
  type Engine,
  type Issue,
  type Note,
  type Part,
  type Score,
  ScoreError,
  type Sound,
} from "@flipbook-md/score/browser";

// US-80: turns a song into one sound per part, and makes only the parts that changed.
// It runs in sound.worker.ts, because the engine's calls take a while and block.

/** What the page sends. `version` rises with every change to the song. */
export type SoundRequest =
  { type: "load"; version: number; text: string } | ({ type: "note"; id: number } & NoteRequest);

/** US-63: one note, to try and to draw a sound that may not be in the song yet. */
export interface NoteRequest {
  /** The name that problems use for the sound. */
  name: string;
  /** Its formulas may still have mistakes. */
  sound: Sound;
  pitch: number;
  /** Seconds until the key is released. */
  hold: number;
  /** The song around it: the tempo, for example, decides what `beat` is. */
  score: Score;
}
/** Without samples, `issues` says why. It is empty when the engine itself could not answer. */
export interface NoteAnswer {
  samples: Float32Array<ArrayBuffer> | null;
  issues: Issue[];
}

export interface SongPart {
  id: string;
  gain: number;
  pan: number;
  /** The part alone, in mono, before its volume and position. Missing when it did not change. */
  samples?: Float32Array<ArrayBuffer>;
}

/** A whole song that is ready to play. */
export interface SongSound {
  /** Seconds. */
  duration: number;
  /** Seconds of every whole beat. */
  beatTimes: number[];
  /** The beat where the song ends. */
  endBeat: number;
  /** The notes of every part, also of muted ones, sorted by time. */
  notes: Note[];
  parts: SongPart[];
  /** The loudest moment of the whole mix; 1 is the most that can be played. */
  peak: number;
}

export type SoundAnswer =
  /** Work on this part starts. If nothing follows, this part is the one that is stuck. */
  | { type: "making"; version: number; part: string }
  | { type: "sound"; version: number; sound: SongSound }
  | { type: "problem"; version: number; issues: Issue[] }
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
function alone(score: Score, index: number): Score {
  const part = score.parts[index]!;
  return {
    ...score,
    sounds: { [part.sound]: score.sounds[part.sound]! },
    parts: [{ ...part, gain: 1, pan: 0, mute: false }],
  };
}

/** A muted part is kept ready, but not heard. */
const placeOf = ({ id, gain, pan, mute }: Part) => ({ id, gain: mute ? 0 : gain, pan });

/** The loudest moment of the mix, with the engine's own way of placing a part left and right. */
export function loudest(parts: { gain: number; pan: number; samples: Float32Array }[]): number {
  const BLOCK = 4096;
  const length = Math.max(0, ...parts.map((part) => part.samples.length));
  const levels = parts.map(({ gain, pan }) => {
    const angle = ((pan + 1) * Math.PI) / 4;
    return [gain * Math.SQRT2 * Math.cos(angle), gain * Math.SQRT2 * Math.sin(angle)] as const;
  });
  const left = new Float64Array(BLOCK);
  const right = new Float64Array(BLOCK);
  let peak = 0;
  for (let start = 0; start < length; start += BLOCK) {
    left.fill(0);
    right.fill(0);
    parts.forEach(({ samples }, p) => {
      const [toLeft, toRight] = levels[p]!;
      const size = Math.min(BLOCK, samples.length - start);
      for (let i = 0; i < size; i++) {
        const value = samples[start + i]!;
        left[i]! += value * toLeft;
        right[i]! += value * toRight;
      }
    });
    for (let i = 0; i < BLOCK; i++) peak = Math.max(peak, Math.abs(left[i]!), Math.abs(right[i]!));
  }
  return peak;
}

/** One note of a sound, or what is wrong with that sound. Other sounds do not matter. */
function tryNote(engine: Engine, { name, sound, pitch, hold, score }: NoteRequest): NoteAnswer {
  try {
    const part = { ...score.parts[0]!, sound: name };
    const samples = engine.renderNote({ ...score, sounds: { [name]: sound }, parts: [part] }, name, {
      pitch,
      velocity: 0.8,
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

/** Damaged audio could be very loud, so it must never reach the speakers. */
function isDamaged(samples: Float32Array): boolean {
  let sum = 0;
  for (const value of samples) sum += value; // Infinity and NaN stay in the sum.
  return !Number.isFinite(sum);
}

/** Answers the page's requests. */
export function createSoundMaker(engine: Engine, post: Post): (request: SoundRequest) => Promise<void> {
  /** Finished sounds by everything that they depend on. */
  const made = new Map<string, Float32Array<ArrayBuffer>>();
  /** What the page already has for each part. */
  let sent = new Map<string, string>();
  let latest = 0;

  async function load(version: number, text: string) {
    latest = version;
    const parsed = engine.parse(text);
    if (!parsed.score) return post({ type: "problem", version, issues: parsed.issues });
    const { score } = parsed;
    // Checks the song as a whole: together, its parts may be too much work.
    const { notes, beatTimes, endBeat } = engine.plan(score);

    const wanted = new Map(score.parts.map((part, i) => [part.id, JSON.stringify(alone(score, i))]));
    const keep = new Set([...wanted.values(), ...sent.values()]);
    for (const key of made.keys()) if (!keep.has(key)) made.delete(key);

    for (const [index, { id }] of score.parts.entries()) {
      const key = wanted.get(id)!;
      if (made.has(key)) continue;
      await otherMessages();
      if (version !== latest) return;
      post({ type: "making", version, part: id });
      const samples = engine.renderPart(alone(score, index), id);
      if (isDamaged(samples)) {
        const message = `The part "${id}" makes a sound that cannot be played.`;
        const hint = "Undo the last change to this part or to its sound.";
        return post({ type: "problem", version, issues: [{ code: "SCORE_INVALID", message, hint }] });
      }
      made.set(key, samples);
    }
    await otherMessages();
    if (version !== latest) return;

    const peak = loudest(
      score.parts.map((part) => ({ ...placeOf(part), samples: made.get(wanted.get(part.id)!)! })),
    );
    // Copies, because this side keeps its own to work out the next mix.
    const parts = score.parts.map((part): SongPart => {
      const key = wanted.get(part.id)!;
      return sent.get(part.id) === key
        ? placeOf(part)
        : { ...placeOf(part), samples: made.get(key)!.slice() };
    });
    sent = wanted;
    const { duration } = score;
    post(
      { type: "sound", version, sound: { duration, beatTimes, endBeat, notes, parts, peak } },
      parts.flatMap(({ samples }) => (samples ? [samples.buffer] : [])),
    );
  }

  return async (request) => {
    if (request.type === "note") {
      const answer = tryNote(engine, request);
      const transfer = answer.samples ? [answer.samples.buffer] : [];
      return post({ type: "note", id: request.id, ...answer }, transfer);
    }
    try {
      await load(request.version, request.text);
    } catch (error) {
      if (!(error instanceof ScoreError)) throw error;
      post({ type: "problem", version: request.version, issues: error.issues });
    }
  };
}

import type { SongIssue } from "../../shared/api";
import type { RecordingInfo } from "./audio-files";
import type {
  Energy,
  Level,
  NoteAnswer,
  NoteRequest,
  Section,
  SongSound,
  SoundAnswer,
  SoundRequest,
  Wanted,
} from "./sound";

/** A worker that says nothing for this long is stuck. */
const STUCK_MS = 10_000;

interface Loaded {
  text: string;
  solo: readonly string[];
}

/** The part of `Worker` that is used here, so tests can do without a browser. */
export interface WorkerLike {
  postMessage(message: SoundRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<SoundAnswer>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

const start = (): WorkerLike =>
  new Worker(new URL("./sound.worker.ts", import.meta.url), { type: "module" }) as WorkerLike;

/** What the page does with the worker's answers. */
export interface SoundListener {
  /** Everything about the newest text except its samples. */
  plan(sound: SongSound, level: Level): void;
  /** Samples that were asked for. The level belongs to this version of the song. */
  section(section: Section, version: number, level: Level): void;
  measured(version: number, level: Level, energy: Energy, complete: boolean): void;
  /** The newest text cannot be played. */
  problem(issues: SongIssue[], version: number): void;
  /** The newest text can be played, as far as is known. */
  fine?(): void;
  /** US-66: a recording was read, or cannot be. */
  recording?(info: RecordingInfo): void;
}

/**
 * The page's side of the sound worker. It passes on only problems of the newest text, and
 * replaces a worker that is stuck or broken when the song changes again.
 */
export class SoundClient {
  #worker: WorkerLike | null = null;
  #version = 0;
  #part: string | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #notes = new Map<number, (answer: NoteAnswer) => void>();
  #lastNote = 0;

  /** The newest song, and the last one that was measured from start to end. */
  #text: Loaded | null = null;
  #good: Loaded | null = null;
  /** After a problem, the worker may make an earlier song again. That does not solve the problem. */
  #failed = false;

  constructor(
    private readonly on: SoundListener,
    private readonly startWorker = start,
    /** US-66: where the recordings of the project are. */
    private readonly files = "",
  ) {}

  /** `solo` names the parts that are heard alone, so that their level is measured too. */
  load(text: string, solo: readonly string[] = []) {
    this.#failed = false;
    this.#send({ text, solo });
  }

  /** US-64: whether a plan belongs to this text, and not to an earlier one. */
  isNewest(sound: SongSound | null, text: string): boolean {
    return sound?.version === this.#version && this.#text?.text === text;
  }

  /** Asks for sections, the most urgent first. It replaces what was asked before. */
  want(sections: Wanted[]) {
    if (!this.#worker) return;
    this.#wait();
    this.#worker.postMessage({ type: "want", sections });
  }

  #send(song: Loaded) {
    this.#worker ??= this.#start();
    this.#version++;
    this.#text = song;
    this.#wait();
    this.#worker.postMessage({
      type: "load",
      version: this.#version,
      ...song,
      ...(this.files ? { files: this.files } : {}),
    });
  }

  /** US-63: makes one note. A worker that stops meanwhile gives neither samples nor issues. */
  note(request: NoteRequest): Promise<NoteAnswer> {
    this.#worker ??= this.#start();
    const id = ++this.#lastNote;
    const answer = new Promise<NoteAnswer>((resolve) => this.#notes.set(id, resolve));
    this.#worker.postMessage({ type: "note", id, ...request });
    return answer;
  }

  /** Calls back when every note was answered: at once when there are none. */
  whenAnswered(then: () => void) {
    if (!this.#notes.size) return then();
    // A new note may be asked for because of an answer, but nobody should wait for that one.
    // The timer lets everyone who waits for a note use it first.
    const all = [...this.#notes.keys()];
    const look = () => (all.some((id) => this.#notes.has(id)) ? setTimeout(look, 10) : setTimeout(then));
    look();
  }

  /** Stops the work. The next request starts it again. */
  close() {
    clearTimeout(this.#timer);
    this.#worker?.terminate();
    this.#worker = null;
    this.#part = null;
    for (const resolve of this.#notes.values()) resolve({ samples: null, issues: [] });
    this.#notes.clear();
  }

  #start(): WorkerLike {
    const worker = this.startWorker();
    worker.onmessage = ({ data }) => this.#answer(data);
    worker.onerror = (event) => {
      event.preventDefault?.();
      this.#broken("The sound stopped working");
    };
    return worker;
  }

  #wait() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#broken("Making the sound took too long"), STUCK_MS);
  }

  #answer(answer: SoundAnswer) {
    if (answer.type === "note") {
      this.#notes.get(answer.id)?.({ samples: answer.samples, issues: answer.issues });
      this.#notes.delete(answer.id);
      return;
    }
    // It says nothing about the work on the song.
    if (answer.type === "recording") return this.on.recording?.(answer);
    if (answer.type === "making") {
      this.#part = answer.part;
      return this.#wait();
    }
    this.#part = null;
    const { version } = answer;
    const newest = version === this.#version;
    // Every piece of work is announced, so nothing is stuck until the next one.
    if (newest) clearTimeout(this.#timer);
    // An older section still counts, because parts that did not change use it.
    if (answer.type === "section") this.on.section(answer.section, version, answer.level);
    if (!newest) return;
    if (answer.type === "plan") this.on.plan(answer.sound, answer.level);
    if (answer.type === "measured") {
      this.on.measured(version, answer.level, answer.energy, answer.complete);
      if (answer.complete) this.#good = this.#text;
    }
    if (answer.type === "problem") {
      this.#failed = true;
      this.on.problem(answer.issues, version);
    } else if (answer.type !== "plan" && !this.#failed) this.on.fine?.();
  }

  #broken(what: string) {
    const message = this.#part ? `${what} in the part "${this.#part}".` : `${what}.`;
    const [good, broken, version] = [this.#good, this.#text, this.#version];
    this.close();
    this.#failed = true;
    const hint = "Undo the last change, or change the song to try again.";
    this.on.problem([{ code: "ENGINE_FAILED", message, hint }], version);
    // The page has only a piece of the earlier song, so a new worker has to make the rest.
    this.#good = null;
    if (!good || good.text === broken?.text) return;
    this.#send(good);
  }
}

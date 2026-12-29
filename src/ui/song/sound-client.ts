import type { SongIssue } from "../../shared/api";
import type { NoteAnswer, NoteRequest, SongSound, SoundAnswer, SoundRequest } from "./sound";

/** A worker that says nothing for this long is stuck. */
const STUCK_MS = 10_000;

/** The part of `Worker` that is used here, so tests can do without a browser. */
export interface WorkerLike {
  postMessage(message: SoundRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<SoundAnswer>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

const start = (): WorkerLike =>
  new Worker(new URL("./sound.worker.ts", import.meta.url), { type: "module" }) as WorkerLike;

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

  constructor(
    private readonly on: { sound: (sound: SongSound) => void; problem: (issues: SongIssue[]) => void },
    private readonly startWorker = start,
  ) {}

  /** `solo` names the parts that are heard alone, so that their level is measured too. */
  load(text: string, solo: readonly string[] = []) {
    this.#worker ??= this.#start();
    this.#version++;
    this.#wait();
    this.#worker.postMessage({ type: "load", version: this.#version, text, solo });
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
    if (answer.type === "making") {
      this.#part = answer.part;
      return this.#wait();
    }
    this.#part = null;
    const newest = answer.version === this.#version;
    if (newest) clearTimeout(this.#timer);
    // An older sound still counts: the worker will not send its parts again.
    if (answer.type === "sound") this.on.sound(answer.sound);
    else if (newest) this.on.problem(answer.issues);
  }

  #broken(what: string) {
    const message = this.#part ? `${what} in the part "${this.#part}".` : `${what}.`;
    this.close();
    const hint = "Undo the last change, or change the song to try again.";
    this.on.problem([{ code: "ENGINE_FAILED", message, hint }]);
  }
}

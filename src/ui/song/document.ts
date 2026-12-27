import { parseScore, type Score } from "@flipbook-md/score/browser";
import { setInSong, type SongPath, type SongValue } from "./edit";

/** Steps that can be undone. A song is a few kilobytes of text, so they are kept whole. */
const MOST_STEPS = 200;

export interface SongState {
  /** Always a song without mistakes. */
  text: string;
  score: Score;
  canUndo: boolean;
  canRedo: boolean;
}

/** US-62: the open song, with every earlier text to go back to. */
export class SongDocument {
  #undo: string[] = [];
  #redo: string[] = [];
  /** The drag that made the last step, so its next change replaces it. */
  #drag: string | null = null;
  #state: SongState;
  #listeners = new Set<() => void>();

  constructor(text: string) {
    const { score } = parseScore(text);
    if (!score) throw new Error("A song with a mistake cannot be edited.");
    this.#state = { text, score, canUndo: false, canRedo: false };
  }

  readonly getState = (): SongState => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * Changes one value, or returns why it cannot. All changes with the same `drag` are one step:
   * give every new drag of a control its own name.
   */
  set(path: SongPath, value: SongValue, drag: string | null = null): string | null {
    try {
      return this.replace(setInSong(this.#state.text, path, value), drag);
    } catch (error) {
      return (error as Error).message;
    }
  }

  /** Uses another text, as one step. Returns why it cannot, or null. */
  replace(text: string, drag: string | null = null): string | null {
    if (text === this.#state.text) return null;
    const { score, issues } = parseScore(text);
    if (!score) return issues[0]!.hint;
    if (drag === null || drag !== this.#drag) {
      this.#undo.push(this.#state.text);
      if (this.#undo.length > MOST_STEPS) this.#undo.shift();
    }
    this.#drag = drag;
    this.#redo = [];
    this.#show(text, score);
    return null;
  }

  undo() {
    this.#step(this.#undo, this.#redo);
  }
  redo() {
    this.#step(this.#redo, this.#undo);
  }

  #step(from: string[], to: string[]) {
    const text = from.pop();
    if (text === undefined) return;
    to.push(this.#state.text);
    this.#drag = null;
    this.#show(text, parseScore(text).score!);
  }

  #show(text: string, score: Score) {
    this.#state = { text, score, canUndo: this.#undo.length > 0, canRedo: this.#redo.length > 0 };
    for (const listener of this.#listeners) listener();
  }
}

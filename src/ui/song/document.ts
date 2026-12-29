import { parseScore, type Score } from "@flipbook-md/score/browser";
import { removeFromSong, setInSong, type SongPath, type SongValue } from "./edit";

/** Steps that can be undone. A song is a few kilobytes of text, so they are kept whole. */
const MOST_STEPS = 200;

export interface SongState {
  /** Always a song without mistakes. */
  text: string;
  score: Score;
  canUndo: boolean;
  canRedo: boolean;
  /** Every seed that each part had since the song was opened, the newest first. */
  tried: ReadonlyMap<string, readonly number[]>;
}

/** US-81: a seed that was tried stays within reach, also after Undo and other changes. */
function addSeeds(tried: SongState["tried"], { parts, seed }: Score): SongState["tried"] {
  const missing = parts.filter((part) => !tried.get(part.id)?.includes(part.seed ?? seed));
  if (!missing.length) return tried;
  const next = new Map(tried);
  for (const part of missing) next.set(part.id, [part.seed ?? seed, ...(tried.get(part.id) ?? [])]);
  return next;
}

/** US-65: a part keeps its list of seeds when it gets another name. */
function renamed(tried: SongState["tried"], before: Score, after: Score): SongState["tried"] {
  if (before.parts.length !== after.parts.length) return tried;
  const next = new Map(tried);
  for (const [i, { id }] of after.parts.entries()) {
    const old = before.parts[i]!.id;
    if (old !== id && !before.parts.some((part) => part.id === id)) next.set(id, tried.get(old) ?? []);
  }
  return next;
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
    this.#state = { text, score, canUndo: false, canRedo: false, tried: addSeeds(new Map(), score) };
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
    return this.#edit(() => setInSong(this.#state.text, path, value), drag);
  }

  /** Removes a field, so its default counts again. Returns why it cannot, or null. */
  remove(path: SongPath): string | null {
    return this.#edit(() => removeFromSong(this.#state.text, path), null);
  }

  /** Makes several changes to the text as one step. Returns why it cannot, or null. */
  edit(change: (text: string, score: Score) => string, drag: string | null = null): string | null {
    return this.#edit(() => change(this.#state.text, this.#state.score), drag);
  }

  #edit(next: () => string, drag: string | null): string | null {
    try {
      return this.replace(next(), drag);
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
    this.#state = {
      text,
      score,
      canUndo: this.#undo.length > 0,
      canRedo: this.#redo.length > 0,
      tried: addSeeds(renamed(this.#state.tried, this.#state.score, score), score),
    };
    for (const listener of this.#listeners) listener();
  }
}

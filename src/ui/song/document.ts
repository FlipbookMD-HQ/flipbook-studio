import { parseScore, type Score } from "@flipbook-md/score/browser";
import { removeFromSong, setInSong, type SongPath, type SongValue } from "./edit";
import { History } from "./history";

type Tried = ReadonlyMap<string, readonly number[]>;

export interface SongState {
  /** Always a song without mistakes. */
  text: string;
  score: Score;
  canUndo: boolean;
  canRedo: boolean;
  /** Every seed that each part had since the song was opened, the newest first. */
  tried: Tried;
}

/** US-81: a seed that was tried stays within reach, also after Undo and other changes. */
export function addSeeds(tried: Tried, { parts, seed }: Score): Tried {
  const missing = parts.filter((part) => !tried.get(part.id)?.includes(part.seed ?? seed));
  if (!missing.length) return tried;
  const next = new Map(tried);
  for (const part of missing) next.set(part.id, [part.seed ?? seed, ...(tried.get(part.id) ?? [])]);
  return next;
}

/** US-65: a part keeps its list of seeds when it gets another name. */
export function renamed(tried: Tried, before: Score, after: Score): Tried {
  if (before.parts.length !== after.parts.length) return tried;
  const next = new Map(tried);
  for (const [i, { id }] of after.parts.entries()) {
    const old = before.parts[i]!.id;
    if (old !== id && !before.parts.some((part) => part.id === id)) next.set(id, tried.get(old) ?? []);
  }
  return next;
}

/** What the song tools do to a song, whether it is open by itself or as a part of a video. */
export abstract class SongEdits {
  /** The song now. During a drag it may be newer than what the page shows. */
  abstract readonly score: Score;

  /**
   * Makes changes to the text as one step. Returns why it cannot, or null. All changes with the same
   * `drag` are one step: give every new drag of a control its own name.
   */
  abstract edit(change: (text: string, score: Score) => string, drag?: string | null): string | null;

  /** Changes one value. */
  set(path: SongPath, value: SongValue, drag: string | null = null): string | null {
    return this.edit((text) => setInSong(text, path, value), drag);
  }
  /** Removes a field, so its default counts again. */
  remove(path: SongPath): string | null {
    return this.edit((text) => removeFromSong(text, path));
  }
}

/** US-62: the open song, with every earlier text to go back to. */
export class SongDocument extends SongEdits {
  #history = new History<string>();
  #state: SongState;
  #listeners = new Set<() => void>();

  constructor(text: string) {
    super();
    const { score } = parseScore(text);
    if (!score) throw new Error("A song with a mistake cannot be edited.");
    this.#state = { text, score, canUndo: false, canRedo: false, tried: addSeeds(new Map(), score) };
  }

  get score() {
    return this.#state.score;
  }
  readonly getState = (): SongState => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  edit(change: (text: string, score: Score) => string, drag: string | null = null): string | null {
    try {
      return this.replace(change(this.#state.text, this.#state.score), drag);
    } catch (error) {
      return (error as Error).message;
    }
  }

  /** Uses another text, as one step. Returns why it cannot, or null. */
  replace(text: string, drag: string | null = null): string | null {
    if (text === this.#state.text) return null;
    const { score, issues } = parseScore(text);
    if (!score) return issues[0]!.hint;
    this.#history.add(this.#state.text, drag);
    this.#show(text, score);
    return null;
  }

  undo() {
    this.#history.undo(this.#swap);
    this.#show();
  }
  redo() {
    this.#history.redo(this.#swap);
    this.#show();
  }
  #swap = (text: string): string => {
    const before = this.#state.text;
    this.#show(text, parseScore(text).score!);
    return before;
  };

  #show(text = this.#state.text, score = this.#state.score) {
    this.#state = {
      text,
      score,
      canUndo: this.#history.canUndo,
      canRedo: this.#history.canRedo,
      tried: addSeeds(renamed(this.#state.tried, this.#state.score, score), score),
    };
    for (const listener of this.#listeners) listener();
  }
}

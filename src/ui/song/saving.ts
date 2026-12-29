import type { ApiError } from "../../shared/api";

/** A change is copied this long after the last one. */
const COPY_MS = 1000;
const RETRY_MS = 3000;

/** What the server knows about the song. */
export interface SavedSong {
  text: string;
  hash: string;
}

export interface SavingState {
  saved: SavedSong;
  saving: boolean;
  /** Studio's server does not answer. It is tried again until it does. */
  away: boolean;
  /** The file changed outside this page since it was opened, so saving needs a decision. */
  conflict: boolean;
  error: ApiError | null;
}

export interface SongServer {
  save(baseHash: string, text: string): Promise<{ hash: string }>;
  putCopy(baseHash: string, text: string): Promise<unknown>;
  deleteCopy(): Promise<unknown>;
  /** The server's answer to a failed request, or null when there was no answer. */
  explain(error: unknown): ApiError | null;
}

/**
 * US-62: saves the song, and keeps a recovery copy of what is not saved. Requests go one after
 * another, so an old copy can never arrive after a save.
 */
export class SongSaver {
  #state: SavingState;
  #text: string;
  /** What the recovery copy holds, or null when there is none. */
  #copied: string | null;
  /** The text to save, once the server answers. */
  #wanted: string | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #busy: Promise<void> | null = null;
  #closed = false;
  #listeners = new Set<() => void>();

  constructor(
    private readonly server: SongServer,
    saved: SavedSong,
    { text = saved.text, copied = null }: { text?: string; copied?: string | null } = {},
  ) {
    this.#state = { saved, saving: false, away: false, conflict: false, error: null };
    this.#text = text;
    this.#copied = copied;
  }

  readonly getState = (): SavingState => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  #set(change: Partial<SavingState>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** Tells the saver what the song is now. */
  edit(text: string) {
    if (text === this.#text) return;
    this.#text = text;
    this.#later(COPY_MS);
  }

  save() {
    this.#wanted = this.#text;
    this.#set({ error: null, conflict: false });
    void this.#work();
  }

  /**
   * US-73: saves this text, and waits until it is safe or the save was refused. While Studio does
   * not answer, it keeps trying. Aborting stops the waiting, not the save.
   */
  saveNow(text: string, signal: AbortSignal): Promise<SavingState> {
    this.edit(text);
    this.save();
    return new Promise((resolve, reject) => {
      const look = () => {
        const { saved, saving, conflict, error } = this.#state;
        if (!saving && (saved.text === text || conflict || error)) end(() => resolve(this.#state));
      };
      const abort = () => end(() => reject(signal.reason as Error));
      const unsubscribe = this.subscribe(look);
      const end = (then: () => void) => {
        unsubscribe();
        signal.removeEventListener("abort", abort);
        then();
      };
      signal.addEventListener("abort", abort);
      look();
    });
  }

  /** Another request found out that the file is not the one that was opened. */
  changedOutside() {
    this.#set({ conflict: true });
  }

  /** The user has seen this version of the file and decided. The next save starts from it. */
  accept(saved: SavedSong) {
    this.#set({ saved, conflict: false, error: null });
    this.#later(COPY_MS);
  }

  dismiss() {
    this.#set({ conflict: false, error: null });
  }

  /** Writes the recovery copy now, for example because the page is about to close. */
  flush() {
    if (this.#timer !== undefined) void this.#work();
  }

  /** React's development mode closes and opens a page again right after it appears. */
  open() {
    this.#closed = false;
  }

  close() {
    this.flush();
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #later(ms: number) {
    clearTimeout(this.#timer);
    this.#timer = this.#closed ? undefined : setTimeout(() => void this.#work(), ms);
  }

  /** Does whatever is needed to bring the server up to date, one request at a time. */
  async #work(): Promise<void> {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    while (this.#busy) await this.#busy;
    this.#busy = this.#wanted !== null ? this.#save(this.#wanted) : this.#copy();
    await this.#busy;
    this.#busy = null;
  }

  async #save(text: string) {
    const { hash: base } = this.#state.saved;
    this.#set({ saving: true });
    try {
      const { hash } = await this.server.save(base, text);
      this.#wanted = null;
      this.#copied = null; // The server removes it.
      this.#set({ saved: { text, hash }, saving: false, away: false });
      if (this.#text !== text) this.#later(COPY_MS);
    } catch (failure) {
      const error = this.server.explain(failure);
      this.#set({ saving: false });
      if (!error) return this.#lost();
      this.#wanted = null;
      this.#set({ away: false, ...(error.code === "FILE_CONFLICT" ? { conflict: true } : { error }) });
      this.#later(COPY_MS);
    }
  }

  async #copy() {
    const text = this.#text;
    const { saved } = this.#state;
    const needed = text !== saved.text;
    try {
      if (needed) await this.server.putCopy(saved.hash, text);
      else if (this.#copied !== null) await this.server.deleteCopy();
      this.#copied = needed ? text : null;
      if (this.#state.away) this.#set({ away: false });
    } catch (failure) {
      const error = this.server.explain(failure);
      if (error) this.#set({ away: false, error });
      else this.#lost();
    }
  }

  #lost() {
    this.#set({ away: true });
    this.#later(RETRY_MS);
  }
}

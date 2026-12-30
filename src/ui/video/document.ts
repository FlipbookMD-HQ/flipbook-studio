import { type ParsedScene, parseScene, type Scene } from "@flipbook-md/motion/browser";
import { parseScore, type Score } from "@flipbook-md/score/browser";
import type { SongIssue, VideoFile } from "../../shared/api";
import { knownOf } from "../../shared/video";
import { addSeeds, renamed, SongEdits, type SongState } from "../song/document";
import { removeFromSong, setInSong, type SongPath, type SongValue } from "../song/edit";
import { History } from "../song/history";
import { hasKeys, stretchKeys } from "./animations";

export type Which = "scene" | "song";
export interface ProjectTexts {
  scene: string;
  /** Null for a scene without a song. */
  song: string | null;
}
export const sameTexts = (a: ProjectTexts, b: ProjectTexts) => a.scene === b.scene && a.song === b.song;

export interface ProjectState {
  /** The same object until a text changes. */
  texts: ProjectTexts;
  /**
   * The scene, checked against the open song. It has a mistake when the file had one, or when the
   * song lost something that the scene follows.
   */
  scene: ParsedScene;
  /** Null when the song has a mistake, or when there is no song. */
  score: Score | null;
  songIssues: readonly SongIssue[];
  tried: SongState["tried"];
  /** US-68: the last step changed the tempo, and the keyframes kept their seconds. */
  newTempo: NewTempo | null;
  canUndo: boolean;
  canRedo: boolean;
}

export interface NewTempo {
  from: number;
  to: number;
}

export interface ProjectSource {
  texts: ProjectTexts;
  /** Their names in the project, for messages. */
  names: { scene: string; song: string | null };
  files: readonly VideoFile[];
}

type Read = Pick<ProjectState, "scene" | "score" | "songIssues">;

/** US-87 (tech-spec D95): the open scene and song, with one history for both. */
export class ProjectDocument {
  /** The texts that a step changed, as they were before it. */
  #history = new History<Partial<ProjectTexts>>();
  readonly #names: ProjectSource["names"];
  #files: readonly VideoFile[];
  #newTempo: NewTempo | null = null;
  #lastDrag: string | null = null;
  #state: ProjectState;
  #listeners = new Set<() => void>();

  constructor({ texts, names, files }: ProjectSource) {
    this.#names = names;
    this.#files = files;
    const read = this.#read(texts);
    const tried = read.score ? addSeeds(new Map(), read.score) : new Map<string, number[]>();
    this.#state = { texts, ...read, tried, newTempo: null, canUndo: false, canRedo: false };
  }

  readonly getState = (): ProjectState => this.#state;
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** For the song tools. */
  readonly song: SongEdits = new (class extends SongEdits {
    constructor(private readonly project: ProjectDocument) {
      super();
    }
    /** The tools are only shown while the song has no mistake. */
    get score() {
      return this.project.getState().score!;
    }
    edit(change: (text: string, score: Score) => string, drag?: string | null) {
      return this.project.editSong(change, drag);
    }
  })(this);

  /** Every edit returns why it cannot be done, or null. The same `drag` is one step. */
  editScene(change: (text: string, scene: Scene) => string, drag: string | null = null): string | null {
    const { scene } = this.#state.scene;
    if (!scene) return "The scene has a mistake, so it cannot be changed.";
    return this.#edit(({ scene: text }) => ({ scene: change(text, scene) }), drag);
  }
  editSong(change: (text: string, score: Score) => string, drag: string | null = null): string | null {
    const { score } = this.#state;
    if (!score) return "The song has a mistake, so it cannot be changed.";
    return this.#edit(({ song }) => ({ song: change(song!, score) }), drag);
  }
  /** Changes both as one step, for example when a part gets another name. */
  editBoth(
    change: (texts: { scene: string; song: string }, scene: Scene | null, score: Score) => ProjectTexts,
  ): string | null {
    const { score, scene } = this.#state;
    if (!score) return "The song has a mistake, so it cannot be changed.";
    return this.#edit(
      ({ scene: text, song }) => change({ scene: text, song: song! }, scene.scene, score),
      null,
    );
  }
  setInScene(path: SongPath, value: SongValue, drag: string | null = null): string | null {
    return this.editScene((text) => setInSong(text, path, value), drag);
  }
  removeFromScene(path: SongPath): string | null {
    return this.editScene((text) => removeFromSong(text, path));
  }

  #edit(change: (texts: ProjectTexts) => Partial<ProjectTexts>, drag: string | null): string | null {
    try {
      return this.replace(change(this.#state.texts), drag);
    } catch (error) {
      return (error as Error).message;
    }
  }

  /** Uses other texts, as one step. A text that is changed must have no mistake. */
  replace(change: Partial<ProjectTexts>, drag: string | null = null): string | null {
    const { texts } = this.#state;
    const next = { ...texts, ...change };
    if (sameTexts(texts, next)) return null;
    const read = this.#read(next);
    if (next.song !== texts.song && !read.score) return read.songIssues[0]!.hint;
    if (next.scene !== texts.scene && !read.scene.scene) return read.scene.issues[0]!.hint;
    this.#history.add(
      {
        ...(next.scene !== texts.scene ? { scene: texts.scene } : {}),
        ...(next.song !== texts.song ? { song: texts.song } : {}),
      },
      drag,
    );
    this.#newTempo = this.#tempoAfter(read, drag);
    this.#lastDrag = drag;
    this.#show(next, read);
    return null;
  }

  #tempoAfter({ score, scene: { scene } }: Read, drag: string | null): NewTempo | null {
    const before = this.#state.score?.tempo;
    if (!score || !before || !scene || !hasKeys(scene)) return null;
    // Several tempos in one song cannot be changed here yet (US-83).
    if (before.length !== 1 || score.tempo.length !== 1) return null;
    const isSame = drag !== null && drag === this.#lastDrag;
    const from = (isSame && this.#newTempo?.from) || before[0]!.bpm;
    const to = score.tempo[0]!.bpm;
    return from === to ? null : { from, to };
  }
  /** Moves the keyframes along with the beats. This belongs to the step that changed the tempo. */
  moveKeysAlong(): string | null {
    if (!this.#newTempo) return null;
    const { texts } = this.#state;
    const { from, to } = this.#newTempo;
    const next = { ...texts, scene: stretchKeys(texts.scene, from / to) };
    const read = this.#read(next);
    if (!read.scene.scene) return read.scene.issues[0]!.hint;
    this.#history.extend((step) => ({ scene: texts.scene, ...step }));
    this.#newTempo = null;
    this.#show(next, read);
    return null;
  }
  keepKeys() {
    this.#newTempo = null;
    this.#show();
  }

  /** Undo and redo tell which texts came back, so that the page can show them. */
  undo = (): Which[] => this.#step("undo");
  redo = (): Which[] => this.#step("redo");
  #step(way: "undo" | "redo"): Which[] {
    let which: Which[] = [];
    this.#newTempo = null;
    this.#history[way]((step) => {
      const { texts } = this.#state;
      which = Object.keys(step) as Which[];
      const next = { ...texts, ...step };
      this.#show(next, this.#read(next));
      return Object.fromEntries(which.map((name) => [name, texts[name]]));
    });
    if (which.length) this.#show();
    return which;
  }

  /** A file with a mistake was fixed in another program. This is not a step. */
  reload(change: Partial<ProjectTexts>) {
    const texts = { ...this.#state.texts, ...change };
    this.#newTempo = null;
    this.#show(texts, this.#read(texts));
  }

  /** What is known about the pictures, characters and timing that the scene uses. */
  setFiles(files: readonly VideoFile[]) {
    if (JSON.stringify(files) === JSON.stringify(this.#files)) return;
    this.#files = files;
    this.#show(this.#state.texts, this.#read(this.#state.texts));
  }

  #read({ scene: text, song }: ProjectTexts): Read {
    const { score = null, issues = [] } =
      song === null ? {} : parseScore(song, this.#names.song ?? undefined);
    const known = knownOf(this.#names.scene, this.#files, song === null ? undefined : score);
    return { scene: parseScene(text, known, { skipBroken: true }), score, songIssues: issues };
  }

  #show(texts = this.#state.texts, read: Read = this.#state) {
    const { tried: before, score: old } = this.#state;
    const { scene, score, songIssues } = read;
    this.#state = {
      ...{ texts, scene, score, songIssues },
      tried: score ? addSeeds(old ? renamed(before, old, score) : before, score) : before,
      newTempo: this.#newTempo,
      canUndo: this.#history.canUndo,
      canRedo: this.#history.canRedo,
    };
    for (const listener of this.#listeners) listener();
  }
}

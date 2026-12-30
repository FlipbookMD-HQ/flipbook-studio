import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  FileConflictError,
  KitInvalidError,
  atomicCreate,
  atomicWrite,
  hashBytes,
  removeFile,
  writeKit,
} from "@flipbook-md/core";
import type { History, KitKind } from "../shared/api.js";
import { StudioError } from "./errors.js";
import { resolveInside } from "./paths.js";
import { TMP_DIR, type DeckEntry } from "./workspace.js";

// US-17 (tech-spec D21): an in-memory change journal per deck. Each deck write snapshots the
// deck's files before and after it runs and records only the files that changed, so undo and
// redo can put back exact bytes. Nothing here survives a restart.

export const MAX_STEPS = 50;
export const MAX_JOURNAL_BYTES = 64 * 1024 * 1024;
/** Files larger than this are never snapshotted (and so never restored). */
const MAX_FILE_BYTES = 16 * 1024 * 1024;
/** What large files may take on the disk for undo, for each deck and person. */
const MAX_KEPT_BYTES = 1024 * 1024 * 1024;
/** Folders inside a deck that are never part of its history. */
export const SKIP_DIRS = new Set(["node_modules", "exports", "dist", TMP_DIR]);

/** A file's bytes, or null when it doesn't exist. */
export type Bytes = Buffer | null;
export interface FileChange {
  /** Relative to the journal root (the deck folder, or the single file's folder). */
  path: string;
  before: Bytes;
  after: Bytes;
}
/**
 * US-74: a file that is too large for the memory, such as a video. Its other version waits in a
 * folder of the workspace, so that undo and redo only exchange the two.
 */
interface LargeChange {
  path: string;
  /** Fingerprints before and after the step. Null: there was no file. */
  before: string | null;
  after: string | null;
  /** The version that the deck does not have now. Null: there is none. */
  kept: string | null;
  /** Its size. */
  bytes: number;
}
export interface Step {
  label: string;
  files: FileChange[];
  large?: LargeChange;
}
type Snapshot = Map<string, Buffer>;
interface Cached {
  size: number;
  mtimeMs: number;
  ino: number;
  bytes: Buffer;
}

const sizeOf = (step: Step) =>
  step.files.reduce((sum, file) => sum + (file.before?.length ?? 0) + (file.after?.length ?? 0), 0);
const sameBytes = (a: Bytes, b: Bytes) => (a === null || b === null ? a === b : a.equals(b));
const hashOf = (bytes: Bytes) => (bytes ? hashBytes(bytes) : null);

const keptBytes = (step: Step) => (step.large?.kept ? step.large.bytes : 0);
const hashOfFile = async (file: string) => hashOf(await fs.readFile(file).catch(() => null));

/** Removes the kept files of steps that nobody can undo or redo any more. */
function forget(steps: readonly Step[]): void {
  for (const { large } of steps) if (large?.kept) void fs.rm(large.kept, { force: true }).catch(() => {});
}

/**
 * Puts `incoming` in the place of `live` (null: nothing), and moves what was there into `folder`.
 * The deck never has half a file. Returns where the earlier file is, if there was one.
 */
async function exchange(live: string, incoming: string | null, folder: string): Promise<string | null> {
  const stat = await fs.lstat(live).catch(() => null);
  if (stat && !stat.isFile())
    throw new StudioError(409, "FILE_CONFLICT", `${path.basename(live)} is not a file any more.`);
  const out = stat && path.join(folder, crypto.randomUUID());
  if (out) {
    await fs.mkdir(folder, { recursive: true });
    if (incoming) await fs.copyFile(live, out, fs.constants.COPYFILE_FICLONE);
    else await fs.rename(live, out);
  }
  if (incoming) {
    try {
      await fs.rename(incoming, live);
    } catch (error) {
      if (out) await fs.rm(out, { force: true });
      throw error;
    }
  }
  return out;
}

/** Where a deck's journaled files live, and which of them belong to it. */
export function journalRoot(deck: DeckEntry): string {
  return deck.kind === "folder" ? deck.absolute : path.dirname(deck.absolute);
}

/**
 * True when the journal snapshots this path (relative to the journal root, `/`-separated), so a
 * write to it can be undone: no hidden segment, no skipped folder, and for a single-file deck
 * only its own file or a file directly in the shared `assets/` folder.
 */
export function journalCovers(deck: DeckEntry, relative: string): boolean {
  const parts = relative.split("/");
  if (parts.some((part) => !part || part.startsWith(".") || part === "..")) return false;
  if (deck.kind === "single")
    return relative === path.basename(deck.absolute) || (parts.length === 2 && parts[0] === "assets");
  return !parts.slice(0, -1).some((part) => SKIP_DIRS.has(part));
}

/** Files larger than this are never part of a journal step. */
export const MAX_JOURNALED_FILE_BYTES = MAX_FILE_BYTES;

class DeckHistory {
  undo: Step[] = [];
  redo: Step[] = [];
  /** Bytes already read, reused while a file's size, mtime and inode are unchanged. */
  cache = new Map<string, Cached>();

  history(): History {
    return { undo: this.undo.at(-1)?.label ?? null, redo: this.redo.at(-1)?.label ?? null };
  }
}

export class DeckJournal {
  /** Per-(actorKey, deck) undo/redo stacks (US-34, D51). */
  private entries = new Map<string, DeckHistory>();
  /** Serializes all journaled writes, undos and redos on a given deck across all actors. */
  private queues = new Map<string, Promise<unknown>>();

  /** `keepIn` is a folder on the disk of the decks, for large files that undo can bring back. */
  constructor(private readonly keepIn: string | null = null) {}

  private entry(deck: DeckEntry, actorKey = "solo"): DeckHistory {
    const key = `${actorKey}\0${deck.relative}`;
    let entry = this.entries.get(key);
    if (!entry) this.entries.set(key, (entry = new DeckHistory()));
    return entry;
  }

  history(deck: DeckEntry, actorKey = "solo"): History {
    return this.entry(deck, actorKey).history();
  }

  /** Runs `task` after every earlier journaled task on this deck has finished. */
  private serial<T>(deck: DeckEntry, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(deck.relative) ?? Promise.resolve();
    const run = previous.then(task, task);
    this.queues.set(
      deck.relative,
      run.catch(() => undefined),
    );
    return run;
  }

  /** The deck's files: a folder deck's tree, or a single file plus the shared `assets/` folder. */
  async snapshot(deck: DeckEntry, actorKey = "solo"): Promise<Snapshot> {
    const entry = this.entry(deck, actorKey);
    const root = journalRoot(deck);
    const files: string[] = [];
    if (deck.kind === "folder") {
      const walk = async (dir: string) => {
        for (const item of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
          if (item.name.startsWith(".")) continue;
          const absolute = path.join(dir, item.name);
          if (item.isDirectory()) {
            if (!SKIP_DIRS.has(item.name)) await walk(absolute);
          } else if (item.isFile()) files.push(path.relative(root, absolute));
        }
      };
      await walk(root);
    } else {
      files.push(path.basename(deck.absolute));
      for (const item of await fs
        .readdir(path.join(root, "assets"), { withFileTypes: true })
        .catch(() => [])) {
        if (item.isFile() && !item.name.startsWith(".")) files.push(path.join("assets", item.name));
      }
    }
    const snapshot: Snapshot = new Map();
    for (const relative of files) {
      const absolute = path.join(root, relative);
      const stat = await fs.lstat(absolute).catch(() => null);
      if (!stat?.isFile() || stat.size > MAX_FILE_BYTES) continue;
      const cached = entry.cache.get(relative);
      if (cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs && cached.ino === stat.ino) {
        snapshot.set(relative, cached.bytes);
        continue;
      }
      const bytes = await fs.readFile(absolute).catch(() => null);
      if (!bytes) continue;
      entry.cache.set(relative, { size: stat.size, mtimeMs: stat.mtimeMs, ino: stat.ino, bytes });
      snapshot.set(relative, bytes);
    }
    for (const relative of entry.cache.keys()) if (!snapshot.has(relative)) entry.cache.delete(relative);
    return snapshot;
  }

  /** Records the files that differ between two snapshots as one step; clears redo. */
  record(
    deck: DeckEntry,
    label: string,
    before: Snapshot,
    after: Snapshot,
    actorKey = "solo",
    large?: LargeChange,
  ): void {
    const files: FileChange[] = [];
    for (const relative of new Set([...before.keys(), ...after.keys()])) {
      if (relative.split(path.sep).join("/") === large?.path) continue;
      const a = before.get(relative) ?? null;
      const b = after.get(relative) ?? null;
      if (!sameBytes(a, b)) files.push({ path: relative, before: a, after: b });
    }
    if (!files.length && !large) return;
    const entry = this.entry(deck, actorKey);
    forget(entry.redo);
    entry.redo = [];
    const step: Step = {
      label,
      files: files.sort((x, y) => x.path.localeCompare(y.path)),
      ...(large ? { large } : {}),
    };
    if (sizeOf(step) > MAX_JOURNAL_BYTES) {
      // Too big to keep: clear history so an undo can never skip over this change.
      forget([...entry.undo, step]);
      entry.undo = [];
      return;
    }
    entry.undo.push(step);
    let total = entry.undo.reduce((sum, item) => sum + sizeOf(item), 0);
    let kept = entry.undo.reduce((sum, item) => sum + keptBytes(item), 0);
    while (entry.undo.length > MAX_STEPS || total > MAX_JOURNAL_BYTES || kept > MAX_KEPT_BYTES) {
      const old = entry.undo.shift()!;
      total -= sizeOf(old);
      kept -= keptBytes(old);
      forget([old]);
    }
  }

  /**
   * Runs a deck write and records what it changed under `label` (computed from its result).
   * Changes are recorded even when the write throws part-way, so they can still be undone.
   */
  journaled<T>(
    deck: DeckEntry,
    label: (result: T | undefined) => string,
    run: () => Promise<T>,
    actorKey = "solo",
  ): Promise<T> {
    return this.serial(deck, async () => {
      const before = await this.snapshot(deck, actorKey);
      let result: T | undefined;
      try {
        result = await run();
        return result;
      } finally {
        this.record(deck, label(result), before, await this.snapshot(deck, actorKey), actorKey);
      }
    });
  }

  /**
   * US-74: puts the file `source` (which it takes) at `file` in the deck, then runs `run`. Both are
   * one step. When `run` fails, the deck gets back the file that it had.
   */
  withFile<T>(
    deck: DeckEntry,
    label: string,
    plan: () => Promise<{ file: string; source: string; run: () => Promise<T> }>,
    actorKey = "solo",
  ): Promise<T> {
    const folder = this.keepIn;
    if (!folder) throw new Error("This journal has no folder for large files.");
    return this.serial(deck, async () => {
      const { file, source, run } = await plan();
      const root = journalRoot(deck);
      const dir = await resolveInside(root, path.posix.dirname(file));
      const live = path.join(dir, path.posix.basename(file));
      const before = await this.snapshot(deck, actorKey);
      const [beforeHash, afterHash] = [await hashOfFile(live), await hashOfFile(source)];
      const made = await fs.mkdir(dir, { recursive: true });
      let large: LargeChange | undefined;
      try {
        const kept = await exchange(live, source, folder);
        try {
          const result = await run();
          const bytes = kept ? (await fs.stat(kept)).size : 0;
          if (beforeHash !== afterHash)
            large = { path: file, before: beforeHash, after: afterHash, kept, bytes };
          else if (kept) await fs.rm(kept, { force: true });
          return result;
        } catch (error) {
          const failed = await exchange(live, kept, folder);
          if (failed) await fs.rm(failed, { force: true });
          throw error;
        }
      } finally {
        if (made && !large) await fs.rmdir(dir).catch(() => {});
        this.record(deck, label, before, await this.snapshot(deck, actorKey), actorKey, large);
      }
    });
  }

  undo(deck: DeckEntry, actorKey = "solo"): Promise<History> {
    return this.serial(deck, () => this.move(deck, "undo", actorKey));
  }

  redo(deck: DeckEntry, actorKey = "solo"): Promise<History> {
    return this.serial(deck, () => this.move(deck, "redo", actorKey));
  }

  private async move(deck: DeckEntry, direction: "undo" | "redo", actorKey: string): Promise<History> {
    const entry = this.entry(deck, actorKey);
    const from = direction === "undo" ? entry.undo : entry.redo;
    const to = direction === "undo" ? entry.redo : entry.undo;
    const step = from.at(-1);
    if (!step) {
      throw new StudioError(
        409,
        direction === "undo" ? "NOTHING_TO_UNDO" : "NOTHING_TO_REDO",
        `Nothing to ${direction}.`,
      );
    }
    const root = journalRoot(deck);
    const current = (file: string) => fs.readFile(path.join(root, file)).catch(() => null);
    // Every file must still be exactly what this step left (or, for redo, what undo put back).
    const changed: string[] = [];
    for (const file of step.files) {
      const expected = direction === "undo" ? file.after : file.before;
      if (hashOf(await current(file.path)) !== hashOf(expected)) changed.push(file.path);
    }
    const { large } = step;
    const live =
      large &&
      path.join(await resolveInside(root, path.posix.dirname(large.path)), path.posix.basename(large.path));
    if (large && (await hashOfFile(live!)) !== (direction === "undo" ? large.after : large.before))
      changed.push(large.path);
    if (changed.length) {
      const origin = actorKey === "solo" ? "outside Studio" : "since your last edit";
      throw new StudioError(
        409,
        "UNDO_CONFLICT",
        `${changed.join(", ")} changed ${origin}, so this can't be ${direction === "undo" ? "undone" : "redone"}.`,
        { details: { files: changed } },
      );
    }
    const swap = async () => {
      if (!large) return;
      await fs.mkdir(path.dirname(live!), { recursive: true });
      large.kept = await exchange(live!, large.kept, this.keepIn!);
      large.bytes = large.kept ? (await fs.stat(large.kept)).size : 0;
    };
    await swap();
    try {
      await writeChanges(
        root,
        step.files.map((file) =>
          direction === "undo" ? { path: file.path, before: file.after, after: file.before } : file,
        ),
      );
    } catch (error) {
      await swap();
      throw error;
    }
    from.pop();
    to.push(step);
    return entry.history();
  }

  /**
   * US-26 (D38): writes a planned set of file changes as one journal step named by the plan's
   * `label`. `plan` runs inside this deck's queue; each change's `before` is what the file must
   * hold right now.
   * Every file is checked first, with undo's own check (409 UNDO_CONFLICT, nothing written),
   * then written through core's guarded writes. What actually changed is recorded, even when a
   * write fails part-way, so it can still be undone.
   */
  apply<T>(
    deck: DeckEntry,
    plan: () => Promise<{ label: string; changes: FileChange[]; result: T }>,
    actorKey = "solo",
  ): Promise<T> {
    return this.serial(deck, async () => {
      const { label, changes, result } = await plan();
      const root = journalRoot(deck);
      const changed: string[] = [];
      for (const file of changes) {
        const current = await fs.readFile(path.join(root, file.path)).catch(() => null);
        if (hashOf(current) !== hashOf(file.before)) changed.push(file.path);
      }
      if (changed.length) {
        const origin = actorKey === "solo" ? "outside Studio" : "since your last edit";
        throw new StudioError(
          409,
          "UNDO_CONFLICT",
          `${changed.join(", ")} changed ${origin}, so nothing was written.`,
          { details: { files: changed } },
        );
      }
      const before = await this.snapshot(deck, actorKey);
      try {
        await writeChanges(root, changes);
      } finally {
        this.record(deck, label, before, await this.snapshot(deck, actorKey), actorKey);
      }
      return result;
    });
  }
}

/** Writes each change's `after` over its `before` (null: delete, or create) through core's guarded writes. */
async function writeChanges(root: string, changes: FileChange[]): Promise<void> {
  for (const file of changes) {
    if (sameBytes(file.before, file.after)) continue;
    const target = path.join(root, file.path);
    if (file.after === null) await removeFile(target, { roots: [root] });
    else if (file.before === null) {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await atomicCreate(target, file.after, { roots: [root] });
    } else await atomicWrite(target, file.after, { baseHash: hashBytes(file.before), roots: [root] });
  }
}

export interface KitStep {
  label: string;
  /** Absolute path to the library kit file. */
  path: string;
  before: Buffer;
  after: Buffer;
}

class KitHistory {
  undo: KitStep[] = [];
  redo: KitStep[] = [];
  queue: Promise<unknown> = Promise.resolve();

  history(): History {
    return { undo: this.undo.at(-1)?.label ?? null, redo: this.redo.at(-1)?.label ?? null };
  }
}

const kitStepSize = (step: KitStep) => step.before.length + step.after.length;

/**
 * US-29: in-memory undo/redo journal for library kit restores, keyed by `(actorKey, kind, name)`.
 * Mirrors `DeckJournal` (50 steps / 64 MB per actor+kit, baseHash-guarded).
 */
export class KitJournal {
  private entries = new Map<string, KitHistory>();

  private key(kind: KitKind, name: string, actorKey = "solo") {
    return `${actorKey}\0${kind}\0${name}`;
  }

  private entry(kind: KitKind, name: string, actorKey = "solo"): KitHistory {
    const k = this.key(kind, name, actorKey);
    let entry = this.entries.get(k);
    if (!entry) this.entries.set(k, (entry = new KitHistory()));
    return entry;
  }

  history(kind: KitKind, name: string, actorKey = "solo"): History {
    return this.entry(kind, name, actorKey).history();
  }

  serial<T>(kind: KitKind, name: string, task: () => Promise<T>, actorKey = "solo"): Promise<T> {
    const entry = this.entry(kind, name, actorKey);
    const run = entry.queue.then(task, task);
    entry.queue = run.catch(() => undefined);
    return run;
  }

  record(kind: KitKind, name: string, step: KitStep, actorKey = "solo"): void {
    if (step.before.equals(step.after)) return;
    const entry = this.entry(kind, name, actorKey);
    entry.redo = [];
    if (kitStepSize(step) > MAX_JOURNAL_BYTES) {
      entry.undo = [];
      return;
    }
    entry.undo.push(step);
    let total = entry.undo.reduce((sum, item) => sum + kitStepSize(item), 0);
    while (entry.undo.length > MAX_STEPS || total > MAX_JOURNAL_BYTES) {
      total -= kitStepSize(entry.undo.shift()!);
    }
  }

  undo(kind: KitKind, name: string, actorKey = "solo"): Promise<History> {
    return this.serial(kind, name, () => this.move(kind, name, "undo", actorKey), actorKey);
  }

  redo(kind: KitKind, name: string, actorKey = "solo"): Promise<History> {
    return this.serial(kind, name, () => this.move(kind, name, "redo", actorKey), actorKey);
  }

  private async move(
    kind: KitKind,
    name: string,
    direction: "undo" | "redo",
    actorKey: string,
  ): Promise<History> {
    const entry = this.entry(kind, name, actorKey);
    const from = direction === "undo" ? entry.undo : entry.redo;
    const to = direction === "undo" ? entry.redo : entry.undo;
    const step = from.at(-1);
    if (!step) {
      throw new StudioError(
        409,
        direction === "undo" ? "NOTHING_TO_UNDO" : "NOTHING_TO_REDO",
        `Nothing to ${direction}.`,
      );
    }
    const current = await fs.readFile(step.path).catch(() => null);
    const expected = direction === "undo" ? step.after : step.before;
    const currentHash = hashOf(current);
    if (!current || currentHash !== hashOf(expected)) {
      throw new StudioError(
        409,
        "UNDO_CONFLICT",
        `${path.basename(step.path)} changed outside Studio, so this can't be ${direction === "undo" ? "undone" : "redone"}.`,
        { details: { files: [path.basename(step.path)] } },
      );
    }
    const target = direction === "undo" ? step.before : step.after;
    try {
      await writeKit({ kind, name, scope: "library" }, { source: target.toString("utf8") }, currentHash);
    } catch (error) {
      if (error instanceof FileConflictError) {
        throw new StudioError(
          409,
          "UNDO_CONFLICT",
          `${path.basename(step.path)} changed outside Studio, so this can't be ${direction === "undo" ? "undone" : "redone"}.`,
          { details: { files: [path.basename(step.path)] } },
        );
      }
      if (error instanceof KitInvalidError) throw new StudioError(422, "KIT_INVALID", error.message);
      throw error;
    }
    from.pop();
    to.push(step);
    return entry.history();
  }
}

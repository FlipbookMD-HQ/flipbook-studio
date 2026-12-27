import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { SongDraftSchema, type SongDraft } from "../shared/api.js";
import { StudioError } from "./errors.js";

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** Whose copy of which song it is. `user` is "solo" when Studio runs for one person. */
export interface DraftKey {
  workspace: string;
  song: string;
  user: string;
}

const StoredSchema = SongDraftSchema.extend({
  workspace: z.string(),
  song: z.string(),
  user: z.string(),
});

/**
 * US-62 (tech-spec D81): the latest unsaved text of a song, one file per song and account. It is in
 * Studio's settings folder, so it survives a crash and never touches the user's song file.
 */
export class SongDraftStore {
  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now,
  ) {}

  private file({ workspace, song, user }: DraftKey): string {
    const name = createHash("sha256")
      .update(JSON.stringify([workspace, song, user]))
      .digest("hex");
    return path.join(this.dir, `${name}.json`);
  }

  private async load(file: string) {
    const text = await fs.readFile(file, "utf8").catch(() => null);
    if (text === null) return null;
    try {
      return StoredSchema.parse(JSON.parse(text));
    } catch {
      return null; // Damaged, or not one of ours.
    }
  }

  private isOld = (draft: SongDraft) => this.now() - Date.parse(draft.savedAt) > KEEP_MS;

  async read(key: DraftKey): Promise<SongDraft | null> {
    const draft = await this.load(this.file(key));
    if (!draft || draft.workspace !== key.workspace || draft.song !== key.song || draft.user !== key.user)
      return null;
    if (this.isOld(draft)) {
      await this.remove(key);
      return null;
    }
    const { baseHash, text, savedAt } = draft;
    return { baseHash, text, savedAt };
  }

  /** Replaces the copy in one step, so a crash leaves either the old one or the new one. */
  async write(key: DraftKey, { baseHash, text }: Pick<SongDraft, "baseHash" | "text">): Promise<void> {
    const file = this.file(key);
    const temporary = `${file}.${randomUUID()}.tmp`;
    const savedAt = new Date(this.now()).toISOString();
    try {
      await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
      await fs.writeFile(temporary, JSON.stringify({ ...key, baseHash, text, savedAt }), { mode: 0o600 });
      await fs.rename(temporary, file);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
      throw new StudioError(500, "WRITE_FAILED", `Could not keep a recovery copy: ${code}.`);
    }
  }

  async remove(key: DraftKey): Promise<void> {
    await fs.rm(this.file(key), { force: true });
  }

  /** Deletes copies that nobody came back for, at every start of Studio. */
  async sweep(): Promise<void> {
    for (const name of await fs.readdir(this.dir).catch(() => [])) {
      if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
      const file = path.join(this.dir, name);
      const draft = await this.load(file);
      if (draft && this.isOld(draft)) await fs.rm(file, { force: true });
    }
  }
}

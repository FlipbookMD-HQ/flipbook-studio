import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { StudioError } from "./errors.js";

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** Whose copy of what it is. `user` is "solo" when Studio runs for one person. */
export interface DraftKey {
  workspace: string;
  /** The place of the song or video project in the workspace. */
  song: string;
  user: string;
}

const FrameSchema = z.object({
  workspace: z.string(),
  song: z.string(),
  user: z.string(),
  savedAt: z.iso.datetime(),
});

/**
 * US-62 (tech-spec D81): the latest unsaved work, one file per song or video and account. It is in
 * Studio's settings folder, so it survives a crash and never touches the user's files.
 */
export class DraftStore<Content extends object> {
  constructor(
    private readonly dir: string,
    private readonly content: z.ZodType<Content>,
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
      const data: unknown = JSON.parse(text);
      return { frame: FrameSchema.parse(data), content: this.content.parse(data) };
    } catch {
      return null; // Damaged, or not one of ours.
    }
  }

  private isOld = ({ savedAt }: { savedAt: string }) => this.now() - Date.parse(savedAt) > KEEP_MS;

  async read(key: DraftKey): Promise<(Content & { savedAt: string }) | null> {
    const draft = await this.load(this.file(key));
    if (!draft) return null;
    const { frame, content } = draft;
    if (frame.workspace !== key.workspace || frame.song !== key.song || frame.user !== key.user) return null;
    if (this.isOld(frame)) {
      await this.remove(key);
      return null;
    }
    return { ...content, savedAt: frame.savedAt };
  }

  /** Replaces the copy in one step, so a crash leaves either the old one or the new one. */
  async write({ workspace, song, user }: DraftKey, content: Content): Promise<void> {
    const file = this.file({ workspace, song, user });
    const temporary = `${file}.${randomUUID()}.tmp`;
    const savedAt = new Date(this.now()).toISOString();
    try {
      await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
      const data = JSON.stringify({ ...this.content.parse(content), workspace, song, user, savedAt });
      await fs.writeFile(temporary, data, { mode: 0o600 });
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
      if (draft && this.isOld(draft.frame)) await fs.rm(file, { force: true });
    }
  }
}

import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { hashBytes } from "@flipbook-md/core";

export interface Replacement {
  absolute: string;
  /** The fingerprint that the file must still have. */
  baseHash: string;
  data: Buffer;
}

/** A file is not the one that was read. */
export class ReplaceConflict extends Error {
  constructor(readonly absolute: string) {
    super(`${absolute} changed.`);
  }
}
/** A file could not be written. All files are as they were. */
export class ReplaceFailed extends Error {
  constructor(
    readonly absolute: string,
    override readonly cause: unknown,
  ) {
    super(`${absolute} could not be written.`);
  }
}

/**
 * US-87 (tech-spec D101): replaces all files or none. Everything that needs space is written before
 * the first file is replaced, and if a later one fails, the earlier ones are put back.
 */
export async function replaceFiles(files: Replacement[], rename = fs.rename): Promise<void> {
  const made: string[] = [];
  const beside = (absolute: string) => {
    const temporary = `${absolute}.${randomBytes(6).toString("hex")}.flipbook-tmp`;
    made.push(temporary);
    return temporary;
  };
  const check = async ({ absolute, baseHash }: Replacement) => {
    if (hashBytes(await fs.readFile(absolute)) !== baseHash) throw new ReplaceConflict(absolute);
  };
  const replaced: { absolute: string; backup: string }[] = [];
  let current = "";
  try {
    const ready: { file: Replacement; next: string; backup: string | null }[] = [];
    for (const file of files) {
      current = file.absolute;
      const next = beside(file.absolute);
      const handle = await fs.open(next, "wx", (await fs.stat(file.absolute)).mode);
      try {
        await handle.writeFile(file.data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // The last file needs no way back: nothing can fail after it.
      const backup = file === files.at(-1) ? null : beside(file.absolute);
      if (backup) await fs.copyFile(file.absolute, backup);
      ready.push({ file, next, backup });
    }
    for (const file of files) await check(file);
    for (const { file, next, backup } of ready) {
      current = file.absolute;
      await rename(next, file.absolute);
      if (backup) replaced.push({ absolute: file.absolute, backup });
    }
  } catch (error) {
    for (const { absolute, backup } of replaced.reverse()) await fs.rename(backup, absolute);
    if (error instanceof ReplaceConflict) throw error;
    throw new ReplaceFailed(current, error);
  } finally {
    await Promise.all(made.map((file) => fs.rm(file, { force: true }).catch(() => {})));
  }
}

import fs from "node:fs/promises";
import path from "node:path";
import { StudioError } from "./errors.js";
import { resolveInside } from "./paths.js";
import { WRITE_ERRORS } from "./songs.js";

// US-90, US-66: files that are added to the `assets` folder of a project.

/** A name that is safe in every system and in a scene. It keeps its ending. */
export function safeName(name: string): string {
  const { name: stem, ext } = path.posix.parse(name.replaceAll("\\", "/"));
  const clean = stem
    .normalize("NFKD")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^[-_.]+|[-_.]+$/g, "");
  return (clean.slice(0, 80) || "file") + ext.toLowerCase();
}

/** Puts a file in `assets`, and returns its path in the project. */
export async function storeAsset(project: string, name: string, data: Buffer): Promise<string> {
  const folder = await resolveInside(project, "assets");
  try {
    await fs.mkdir(folder, { recursive: true });
    return `assets/${await store(folder, name, data)}`;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code && WRITE_ERRORS.has(code))
      throw new StudioError(500, "WRITE_FAILED", `Could not write ${name}: ${code}.`, { path: name });
    throw error;
  }
}

/** Writes a file under a free name, or finds the same one. Returns its name. */
async function store(folder: string, name: string, data: Buffer): Promise<string> {
  const { name: stem, ext } = path.parse(name);
  const others = await fs.readdir(folder);
  for (let i = 1; ; i++) {
    const wanted = i === 1 ? name : `${stem}-${i}${ext}`;
    // Some systems see "Robot.glb" and "robot.glb" as one file.
    const other = others.find((entry) => entry.toLowerCase() === wanted.toLowerCase());
    if (other) {
      const target = path.join(folder, other);
      const info = await fs.lstat(target);
      if (info.isFile() && info.size === data.length && data.equals(await fs.readFile(target))) return other;
      continue;
    }
    const target = path.join(folder, wanted);
    try {
      await fs.writeFile(target, data, { flag: "wx" });
      return wanted;
    } catch (error) {
      // Another program was faster.
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      await fs.rm(target, { force: true });
      throw error;
    }
  }
}

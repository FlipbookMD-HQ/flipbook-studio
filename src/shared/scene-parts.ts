import { parseDocument } from "yaml";

// US-86: which parts of a song a scene follows. This reads the text itself, so that it also works for a
// scene that does not fit its song.

export interface PartUse {
  /** The place of the animation in the file. */
  index: number;
  part: string;
  on: "note" | "energy";
  /** An object, or an object and its setting, such as `bar.opacity`. */
  target: string;
}

/** Null when the text cannot be read. For loudness, "mix" is the whole song and never one part. */
export function partUses(text: string): PartUse[] | null {
  let scene: unknown;
  try {
    const doc = parseDocument(text);
    if (doc.errors.length) return null;
    scene = doc.toJS();
  } catch {
    return null; // For example, too many aliases.
  }
  const animations = (scene as { animations?: unknown } | null)?.animations;
  if (!Array.isArray(animations)) return [];
  return animations.flatMap((animation: Record<string, unknown> | null, index) => {
    const { on, part, target } = animation ?? {};
    if ((on !== "note" && on !== "energy") || typeof part !== "string") return [];
    if (on === "energy" && part === "mix") return [];
    return [{ index, part, on, target: String(target) }];
  });
}

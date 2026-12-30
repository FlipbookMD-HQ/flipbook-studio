import type { Format, Framing, Scene } from "@flipbook-md/motion/browser";
import { removeFromSong, setInSong } from "../song/edit";
import { setDeep } from "./nodes";
import { FORMATS, tidy } from "./placement";

// US-91: the view of each format in 3D. A format without a camera uses the one of the other format, so a
// change of one camera must not reach a format that only borrowed it.

export type Camera = NonNullable<Framing["camera"]>;
export type Tool = "turn" | "move" | "zoom";
/** The same view as Motion's, for a scene without any camera. */
const DEFAULT: Camera = { position: [0, 1.4, 5], lookAt: [0, 1, 0], fov: 40 };
export const FOV = { min: 5, max: 120 };

export const otherOf = (format: Format): Format => FORMATS.find((other) => other !== format)!;
const degrees = (radians: number) => (radians * 180) / Math.PI;
const radians = (value: number) => (value * Math.PI) / 180;

/** What a format shows, and whose camera that is. The same rules as in Motion. */
export function cameraIn(scene: Scene, format: Format): { camera: Camera; from: Format | null } {
  const own = scene.framing[format]?.camera;
  if (own) return { camera: own, from: format };
  const other = otherOf(format);
  const borrowed = scene.framing[other]?.camera;
  const from = borrowed ? other : null;
  if (format === "16x9") return { camera: borrowed ?? DEFAULT, from };
  // The vertical picture is narrow, so its view gets wider until the middle square is still seen.
  const wide = borrowed ?? DEFAULT;
  const half = Math.atan((Math.tan(radians(wide.fov) / 2) * 16) / 9);
  return { camera: { ...wide, fov: degrees(half) * 2 }, from };
}

const neat = ({ position, lookAt, fov }: Camera): Camera => ({
  position: position.map(tidy),
  lookAt: lookAt.map(tidy),
  fov: tidy(fov),
});
const cameraPath = (format: Format) => ["framing", format, "camera"];

/** Gives one format this camera. The other format keeps its view. */
export function setCamera(text: string, scene: Scene, format: Format, next: Camera): string {
  const camera = neat(next);
  if (camera.position.every((value, i) => value === camera.lookAt[i]))
    throw new Error("A camera cannot look at the point where it is.");
  const other = otherOf(format);
  const kept = cameraIn(scene, other);
  if (kept.from !== other) text = setDeep(text, cameraPath(other), { ...neat(kept.camera) });
  const own = scene.framing[format]?.camera;
  if (!own) return setDeep(text, cameraPath(format), { ...camera });
  // Only what changed, so that comments inside the camera stay.
  for (const field of ["position", "lookAt", "fov"] as const) {
    if (JSON.stringify(own[field]) !== JSON.stringify(camera[field]))
      text = setInSong(text, [...cameraPath(format), field], camera[field]);
  }
  return text;
}
/** The format uses the camera of the other one again. */
export const shareCamera = (text: string, format: Format): string => removeFromSong(text, cameraPath(format));

type Vector = readonly number[];
const cross = (a: Vector, b: Vector) => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];
const lengthOf = (v: Vector) => Math.hypot(...v);
const STEEPEST = 85;

/** The camera after a move of the pointer. `x` and `y` are in picture heights, to the right and down. */
export function filmed({ position, lookAt, fov }: Camera, tool: Tool, x: number, y: number): Camera {
  const away = position.map((value, i) => value - lookAt[i]!);
  const distance = lengthOf(away);
  if (tool === "zoom") {
    // Up or to the right comes closer.
    const half = Math.atan(Math.tan(radians(fov) / 2) * Math.exp((y - x) * 1.5));
    return { position, lookAt, fov: Math.min(FOV.max, Math.max(FOV.min, degrees(half) * 2)) };
  }
  if (tool === "turn") {
    // The scene turns with the pointer, so the camera goes the other way, around the point it looks at.
    const side = Math.atan2(away[0]!, away[2]!) - radians(x * 180);
    const up = degrees(Math.asin(away[1]! / distance)) + y * 180;
    const height = radians(Math.min(STEEPEST, Math.max(-STEEPEST, up)));
    const next = [Math.sin(side) * Math.cos(height), Math.sin(height), Math.cos(side) * Math.cos(height)];
    return { position: next.map((value, i) => lookAt[i]! + value * distance), lookAt, fov };
  }
  const forward = away.map((value) => -value / distance);
  const flat = cross(forward, [0, 1, 0]);
  const right = lengthOf(flat) < 1e-6 ? [1, 0, 0] : flat.map((value) => value / lengthOf(flat));
  const up = cross(right, forward);
  const height = 2 * distance * Math.tan(radians(fov) / 2);
  const shift = right.map((value, i) => (up[i]! * y - value * x) * height);
  const moved = (point: Vector) => point.map((value, i) => value + shift[i]!);
  return { position: moved(position), lookAt: moved(lookAt), fov };
}

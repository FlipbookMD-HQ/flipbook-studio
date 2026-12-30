import type { Format, Scene, SceneNode, Stage } from "@flipbook-md/motion/browser";
import { isAnimated, tidy } from "./placement";

// US-90 (tech-spec D93): where the handles of an object are, and what a move of the pointer means.
// Points on the picture go from 0 to 1. Lengths and angles need its real shape, so they use `RATIO`.

export type Point = [number, number];
export type Axis = "x" | "y" | "z";
type Pointing = Pick<Stage, "boundsOf" | "drag">;

/** Width of the picture for a height of 1. */
export const RATIO: Record<Format, number> = { "9x16": 9 / 16, "16x9": 16 / 9 };

/** Where an object is now, also while an animation moves it. */
function positionNow(stage: Pointing, { id, space }: SceneNode): number[] {
  const middle: Point = [0.5, 0.5];
  // Moving along one axis leaves the other values as they are.
  const [x] = stage.drag(id, middle, "y") as [number];
  return [x, ...stage.drag(id, middle, "x").slice(1, space === "2d" ? 2 : 3)];
}

/**
 * Where the point that an object turns around is on the picture. Motion tells the opposite: the
 * position for a point. All these positions are on one plane, so three of them are enough.
 */
function originOf(stage: Pointing, id: string, position: readonly number[]): Point | null {
  const at = (x: number, y: number) => stage.drag(id, [x, y]);
  const zero = at(0, 0);
  const [right, down] = [at(1, 0), at(0, 1)].map((point) => point.map((value, i) => value - zero[i]!));
  const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, v, i) => sum + v * b[i]!, 0);
  const wanted = position.map((value, i) => value - zero[i]!);
  const [rr, dd, rd] = [dot(right!, right!), dot(down!, down!), dot(right!, down!)];
  const area = rr * dd - rd * rd;
  if (!(area > 1e-12)) return null;
  const [wr, wd] = [dot(wanted, right!), dot(wanted, down!)];
  return [(wr * dd - wd * rd) / area, (wd * rr - wr * rd) / area];
}

export interface Arrow {
  axis: Axis;
  /** Where it points on the picture, with a length of 1 in picture heights. */
  way: Point;
  /** How much of it is seen: 1 from the side, 0 when it points at the viewer. */
  seen: number;
  /** Picture heights for one unit of the position. */
  unit: number;
}
export interface Handles {
  position: number[];
  origin: Point;
  /** Top left, top right, bottom right, bottom left. Null for a light, or for an empty group. */
  corners: Point[] | null;
  arrows: Arrow[];
}

/** The three directions of the position, as they are seen. */
function arrowsOf(stage: Pointing, node: SceneNode, origin: Point, ratio: number): Arrow[] {
  if (node.space === "2d") return [];
  const step = 1e-3;
  const lengthOf = (move: readonly number[], from: readonly number[]) =>
    Math.hypot(...move.map((value, i) => value - from[i]!)) / step;
  // One unit of the position, as seen when nothing is hidden by the direction.
  const full = 1 / lengthOf(stage.drag(node.id, [origin[0], origin[1] + step]), stage.drag(node.id, origin));
  return (["x", "y", "z"] as const).map((axis, i) => {
    const at = (x: number, y: number) => stage.drag(node.id, [origin[0] + x, origin[1] + y], axis)[i]!;
    const here = at(0, 0);
    // The value grows fastest in the direction of the axis.
    const [x, y] = [(at(step / ratio, 0) - here) / step, (at(0, step) - here) / step];
    const speed = Math.hypot(x, y);
    // An axis that points at the viewer has no direction on the picture.
    if (!(speed > 1e-9)) return { axis, way: [0, -1], seen: 0, unit: full };
    return { axis, way: [x / speed, y / speed], seen: Math.min(1, 1 / speed / full), unit: 1 / speed };
  });
}

/** The handles of an object, or null when it cannot be placed in the picture. */
export function handlesOf(stage: Pointing, node: SceneNode, format: Format): Handles | null {
  // Its light comes from everywhere.
  if (node.kind === "ambient") return null;
  const bounds = stage.boundsOf(node.id);
  // Behind the camera.
  if (bounds && !bounds.corners.length) return null;
  const position = positionNow(stage, node);
  const origin = position.every(Number.isFinite) ? originOf(stage, node.id, position) : null;
  if (!origin) return null;
  const isPoint = node.type === "light" || !bounds;
  return {
    position,
    origin,
    corners: isPoint ? null : bounds.corners,
    arrows: arrowsOf(stage, node, origin, RATIO[format]),
  };
}

/** Less than this much of an axis is seen: a small move of the pointer would mean a very long way. */
const STEEP = 0.2;

/** The position for a pointer that moved by this much of the picture. */
export function dragged(
  stage: Pointing,
  id: string,
  { position, origin, arrows }: Handles,
  [x, y]: Point,
  ratio: number,
  axis?: Axis,
): number[] {
  const to: Point = [origin[0] + x, origin[1] + y];
  if (!axis) return stage.drag(id, to);
  const arrow = arrows.find((arrow) => arrow.axis === axis)!;
  if (arrow.seen >= STEEP) return stage.drag(id, to, axis);
  const along = x * ratio * arrow.way[0] + y * arrow.way[1];
  const unit = arrow.seen > 0 ? (arrow.unit / arrow.seen) * STEEP : arrow.unit * STEEP;
  return position.map((value, i) => ("xyz"[i] === axis ? value + along / unit : value));
}

/** The point in picture heights, so that angles are right. */
const flat = ([x, y]: Point, ratio: number): Point => [x * ratio, y];
const between = (a: Point, b: Point, ratio: number): Point => {
  const [from, to] = [flat(a, ratio), flat(b, ratio)];
  return [to[0] - from[0], to[1] - from[1]];
};

/** What a corner changes: the field that says how large this kind of object is. */
export interface Size {
  field: "size" | "textSize" | "scale";
  value: number[];
}
export function sizeOf(scene: Scene, node: SceneNode): Size | null {
  if (node.type === "light") return null;
  if (node.type === "text") return { field: "textSize", value: [node.textSize ?? DEFAULT_TEXT_SIZE] };
  if (node.type === "shape")
    return { field: "size", value: node.size ?? (node.space === "2d" ? [1, 1] : [1, 1, 1]) };
  if (node.type === "image" && node.size) return { field: "size", value: node.size };
  return isAnimated(scene, node.id, "scale") ? null : { field: "scale", value: [node.scale ?? 1] };
}
/** The size of a text without one, in Motion. */
export const DEFAULT_TEXT_SIZE = 0.12;
const LEAST = 0.001;
const sized = (value: number) => Math.max(LEAST, tidy(value));
export const valueOfSize = ({ field, value }: Size) => (field === "size" ? value : value[0]!);

/** The new size when a corner is pulled away from the origin, or towards it. */
export function resized(size: Size, origin: Point, from: Point, to: Point, ratio: number): Size {
  const [start, now] = [between(origin, from, ratio), between(origin, to, ratio)].map((v) =>
    Math.hypot(...v),
  ) as Point;
  return start < 0.005 ? size : { ...size, value: size.value.map((value) => sized((value * now) / start)) };
}

/** The new width or height when the middle of a side is pulled. For flat objects only. */
export function stretched(
  size: Size,
  side: "width" | "height",
  origin: Point,
  from: Point,
  to: Point,
  ratio: number,
): Size {
  const [start, now] = [between(origin, from, ratio), between(origin, to, ratio)];
  const long = Math.hypot(...start);
  if (long < 1e-6) return size;
  // Only the way straight out from the middle counts, also when the object is turned.
  const factor = Math.abs(now[0] * start[0] + now[1] * start[1]) / (long * long);
  const index = side === "width" ? 0 : 1;
  return { ...size, value: size.value.map((value, i) => (i === index ? sized(value * factor) : value)) };
}

const inCircle = (degrees: number) => {
  const turned = ((degrees % 360) + 360) % 360;
  return Math.round((turned > 180 ? turned - 360 : turned) * 10) / 10 + 0;
};
/** Turns a flat object with the pointer around its origin. */
export function turned(
  rotation: readonly number[],
  origin: Point,
  from: Point,
  to: Point,
  ratio: number,
  isRough: boolean,
): number[] {
  const angle = (point: Point) => {
    const [x, y] = between(origin, point, ratio);
    return (Math.atan2(-y, x) * 180) / Math.PI;
  };
  const [x = 0, y = 0, z = 0] = rotation;
  const next = z + angle(to) - angle(from);
  return [x, y, inCircle(isRough ? Math.round(next / 15) * 15 : next)];
}

/** Degrees for a move over the whole height of the picture. */
const TURN = 270;
/** Turns an object in 3D around one axis: sideways like on a turntable, or up and down. */
export function turnedIn3d(
  rotation: readonly number[],
  [x, y]: Point,
  ratio: number,
  isRough: boolean,
): number[] {
  const [a = 0, b = 0, c = 0] = rotation;
  const isSideways = Math.abs(x * ratio) >= Math.abs(y);
  const by = (isSideways ? x * ratio : y) * TURN;
  const step = (value: number) => inCircle(isRough ? Math.round(value / 15) * 15 : value);
  return isSideways ? [a, step(b + by), c] : [step(a + by), b, c];
}

/** What a click selects. Another click at the same place takes the object behind. */
export function clicked(picked: readonly string[], selected: string | null): string | null {
  const at = selected === null ? -1 : picked.indexOf(selected);
  return picked[(at + 1) % picked.length] ?? null;
}

import type { Format, Scene, SceneNode } from "@flipbook-md/motion/browser";

// US-90: where objects are, also inside groups that are turned or resized. The same rules as Motion's
// renderer: a position on the frame runs from -1 to 1, and everything in a 2D group uses half of the
// frame's shorter side.

export const FORMATS = ["9x16", "16x9"] as const satisfies readonly Format[];
const HALF: Record<Format, readonly number[]> = { "9x16": [1, 16 / 9, 1], "16x9": [16 / 9, 1, 1] };

type Matrix = readonly number[];
/** Where something is, compared with the group around it or with the whole scene. */
interface Place {
  /** Always three numbers. */
  position: number[];
  turn: Matrix;
  scale: number;
}
const NOWHERE: Place = { position: [0, 0, 0], turn: [1, 0, 0, 0, 1, 0, 0, 0, 1], scale: 1 };

const times = (a: Matrix, b: Matrix): Matrix =>
  [0, 1, 2].flatMap((row) =>
    [0, 1, 2].map((column) => [0, 1, 2].reduce((sum, i) => sum + a[row * 3 + i]! * b[i * 3 + column]!, 0)),
  );
const turned = (m: Matrix, v: readonly number[]) =>
  [0, 1, 2].map((row) => m[row * 3]! * v[0]! + m[row * 3 + 1]! * v[1]! + m[row * 3 + 2]! * v[2]!);
const back = (m: Matrix): Matrix => [0, 3, 6, 1, 4, 7, 2, 5, 8].map((i) => m[i]!);

/** From degrees around x, y and z, in the order that Three.js uses. */
function turnOf([x = 0, y = 0, z = 0]: readonly number[]): Matrix {
  const [a, b, c] = [x, y, z].map((degrees) => (degrees * Math.PI) / 180) as [number, number, number];
  const [cosA, sinA, cosB, sinB, cosC, sinC] = [a, b, c].flatMap((r) => [Math.cos(r), Math.sin(r)]) as [
    ...[number, number, number, number, number, number],
  ];
  return times(times([1, 0, 0, 0, cosA, -sinA, 0, sinA, cosA], [cosB, 0, sinB, 0, 1, 0, -sinB, 0, cosB]), [
    cosC,
    -sinC,
    0,
    sinC,
    cosC,
    0,
    0,
    0,
    1,
  ]);
}
function degreesOf(m: Matrix): number[] {
  const y = Math.asin(Math.max(-1, Math.min(1, m[2]!)));
  const isUpright = Math.abs(m[2]!) < 0.9999999;
  const x = isUpright ? Math.atan2(-m[5]!, m[8]!) : Math.atan2(m[7]!, m[4]!);
  const z = isUpright ? Math.atan2(-m[1]!, m[0]!) : 0;
  return [x, y, z].map((radians) => (radians * 180) / Math.PI);
}

/** Three decimals are finer than a pixel, and stay easy to read in the file. */
export const tidy = (value: number) => Math.round(value * 1000) / 1000 + 0;
const same = (a: readonly number[], b: readonly number[]) =>
  a.every((value, i) => Math.abs(value - b[i]!) < 1e-6);

/** Where Motion puts an object that has no position. */
export const defaultPosition = ({ space, kind }: Pick<SceneNode, "space" | "kind">): number[] =>
  space === "2d" ? [0, 0] : kind === "directional" ? [2, 4, 3] : [0, 0, 0];

export const nodeOf = (scene: Scene, id: string): SceneNode => {
  const node = scene.nodes.find((node) => node.id === id);
  if (!node) throw new Error(`${id} is no longer in the scene.`);
  return node;
};
export const isAnimated = (scene: Scene, id: string, property: string) =>
  scene.animations.some((animation) => animation.node === id && animation.property === property);

/** Whether keyframes decide a setting. */
export const isKeyed = (scene: Scene, id: string, property: string) =>
  scene.animations.some((own) => own.node === id && own.property === property && own.source === "keys");

/** The position in one format, in the units of the file. */
export const positionIn = (scene: Scene, node: SceneNode, format: Format): number[] =>
  scene.framing[format]?.nodes[node.id]?.position ?? node.position ?? defaultPosition(node);

const inFrame = (node: Pick<SceneNode, "space">, parent: string | undefined) =>
  node.space === "2d" && !parent;

function placeOf(scene: Scene, node: SceneNode, format: Format): Place {
  const [x = 0, y = 0, z = 0] = positionIn(scene, node, format);
  const half = inFrame(node, node.parent) ? HALF[format] : [1, 1, 1];
  return {
    position: [x * half[0]!, y * half[1]!, z],
    turn: turnOf(node.rotation ?? []),
    scale: (node.scale ?? 1) * (scene.framing[format]?.nodes[node.id]?.scale ?? 1),
  };
}

/** Where a group is in the whole scene. */
function worldOf(scene: Scene, id: string | undefined, format: Format): Place {
  if (id === undefined) return NOWHERE;
  const node = nodeOf(scene, id);
  const [outer, own] = [worldOf(scene, node.parent, format), placeOf(scene, node, format)];
  const [x, y, z] = turned(outer.turn, own.position);
  return {
    position: [x!, y!, z!].map((value, i) => outer.position[i]! + value * outer.scale),
    turn: times(outer.turn, own.turn),
    scale: outer.scale * own.scale,
  };
}

/** What an object needs in another group, so that it stays where it is seen. */
export interface Moved {
  position: Record<Format, number[]>;
  rotation: number[];
  /** With the scale of the layout inside. */
  scale: Record<Format, number>;
}

/**
 * Works out the new values for an object that goes into a group, out of it, or to another one. Throws
 * when an animation decides a value that would have to change.
 */
export function placeInGroup(scene: Scene, id: string, parent: string | undefined): Moved {
  const node = nodeOf(scene, id);
  const size = node.space === "2d" ? 2 : 3;
  const results = FORMATS.map((format) => {
    const [from, to] = [worldOf(scene, node.parent, format), worldOf(scene, parent, format)];
    const own = placeOf(scene, node, format);
    if (to.scale === 0 || from.scale === 0)
      throw new Error("A group with a scale of 0 hides everything in it. Give it another scale first.");
    const isSame =
      same(from.position, to.position) && same(from.turn, to.turn) && same([from.scale], [to.scale]);
    const sameUnits = inFrame(node, node.parent) === inFrame(node, parent);
    const refuse = (property: string, isKept: boolean) => {
      if (!isKept && isAnimated(scene, id, property))
        throw new Error(`An animation decides the ${property} of ${id}, so it would move in another group.`);
    };
    refuse("position", isSame && sameUnits);
    refuse("rotation", same(from.turn, to.turn));
    refuse("scale", same([from.scale], [to.scale]));
    const world = turned(from.turn, own.position).map((v, i) => from.position[i]! + v * from.scale);
    const local = turned(
      back(to.turn),
      world.map((value, i) => (value - to.position[i]!) / to.scale),
    );
    const half = inFrame(node, parent) ? HALF[format] : [1, 1, 1];
    return {
      position: local.slice(0, size).map((value, i) => tidy(value / half[i]!)),
      rotation: same(from.turn, to.turn)
        ? (node.rotation ?? [0, 0, 0])
        : degreesOf(times(back(to.turn), times(from.turn, own.turn))).map(tidy),
      scale: tidy((from.scale * own.scale) / to.scale),
    };
  });
  const [tall, wide] = results as [(typeof results)[0], (typeof results)[0]];
  return {
    position: { "9x16": tall.position, "16x9": wide.position },
    rotation: tall.rotation,
    scale: { "9x16": tall.scale, "16x9": wide.scale },
  };
}

import type { Format, Scene, SceneNode } from "@flipbook-md/motion/browser";
import {
  insertInSong,
  moveInSong,
  removeFromSong,
  removeItemFromSong,
  renameInSong,
  setInSong,
  type SongPath,
  type SongValue,
  valueAt,
} from "../song/edit";
import { defaultPosition, FORMATS, isAnimated, nodeOf, placeInGroup, tidy } from "./placement";

// US-90: every change of one object, as a change of the scene's text. An object is also named by its
// animations and by the layout of each format, so these always change with it.

type Fields = Record<string, SongValue>;
/** An object as the file has it. Its file may be missing, so it may not be in the scene that is shown. */
export interface Listed {
  id: string;
  type: SceneNode["type"];
  space: SceneNode["space"];
  parent?: string;
  src?: string;
  visible?: boolean;
}

/** All objects of a scene without a mistake, in the order of the file. */
export const listNodes = (text: string): Listed[] => (valueAt(text, ["nodes"]) ?? []) as unknown as Listed[];

const MOST_LETTERS = 40;
/** "ball", or "ball-2" when there is one already. */
export function freeName(taken: readonly string[], wanted: string): string {
  const clean = wanted.replace(/[^\w-]+/g, "-").replace(/^[^A-Za-z]+|-+$/g, "");
  const base = (clean || "object").slice(0, MOST_LETTERS);
  if (!taken.includes(base)) return base;
  const stem = base.replace(/-\d+$/, "");
  for (let i = 2; ; i++) {
    const name = `${stem.slice(0, MOST_LETTERS - 1 - String(i).length)}-${i}`;
    if (!taken.includes(name)) return name;
  }
}

const indexIn = (nodes: readonly Listed[], id: string) => {
  const index = nodes.findIndex((node) => node.id === id);
  if (index < 0) throw new Error(`${id} is no longer in the scene.`);
  return index;
};
const pathOf = (text: string, id: string): SongPath => ["nodes", indexIn(listNodes(text), id)];

/** Sets a value, and makes the groups on the way to it. */
export function setDeep(text: string, path: SongPath, value: SongValue): string {
  const whole = valueAt(text, []) as unknown as Fields;
  let at: unknown = whole;
  for (let depth = 0; depth < path.length - 1; depth++) {
    at = (at as Fields | undefined)?.[path[depth]!];
    if (at !== undefined && at !== null) continue;
    const inside = path.slice(depth + 1).reduceRight<SongValue>((item, key) => ({ [key]: item }), value);
    return setInSong(text, path.slice(0, depth + 1), inside);
  }
  return setInSong(text, path, value);
}
const layoutPath = (format: Format, id: string, field: string) => ["framing", format, "nodes", id, field];
const layoutOf = (text: string, format: Format, id: string): Fields | undefined => {
  const { framing } = valueAt(text, []) as unknown as {
    framing?: Record<string, { nodes?: Record<string, Fields> } | null> | null;
  };
  return framing?.[format]?.nodes?.[id];
};
/** Removes a value from the layout of one format. */
function clearLayout(text: string, format: Format, id: string, field: string): string {
  const layout = layoutOf(text, format, id);
  if (layout?.[field] === undefined) return text;
  const isLast = Object.keys(layout).length === 1;
  return removeFromSong(text, layoutPath(format, id, field).slice(0, isLast ? -1 : undefined));
}

export const setField = (text: string, id: string, field: string, value: SongValue): string =>
  setInSong(text, [...pathOf(text, id), field], value);
export function clearField(text: string, id: string, field: string): string {
  const path = pathOf(text, id);
  return (valueAt(text, path) as Fields)[field] === undefined ? text : removeFromSong(text, [...path, field]);
}

/** Shows or hides an object in both formats. */
export function setVisible(text: string, id: string, isVisible: boolean): string {
  for (const format of FORMATS) text = clearLayout(text, format, id, "visible");
  return isVisible ? clearField(text, id, "visible") : setField(text, id, "visible", false);
}

/** US-91: changes of one format. The other format and the shared values stay as they are. */
export const moveIn = (text: string, id: string, format: Format, position: readonly number[]): string =>
  setDeep(text, layoutPath(format, id, "position"), position.map(tidy));
/** The scale of a format multiplies the shared one. */
export const scaleIn = (text: string, id: string, format: Format, scale: number): string =>
  setDeep(text, layoutPath(format, id, "scale"), tidy(scale));
export function setVisibleIn(text: string, id: string, format: Format, isVisible: boolean): string {
  const shared = (valueAt(text, pathOf(text, id)) as Fields).visible ?? true;
  return shared === isVisible
    ? clearLayout(text, format, id, "visible")
    : setDeep(text, layoutPath(format, id, "visible"), isVisible);
}
/** US-68: an animated place is the same in both formats. */
export const shareLayoutPosition = (text: string, id: string, format: Format): string =>
  clearLayout(text, format, id, "position");
/** The object is the same as in the other format again. */
export const shareLayout = (text: string, id: string, format: Format): string =>
  removeFromSong(text, ["framing", format, "nodes", id]);

/** Every position that an object has: its own, and one for each format with a layout of its own. */
export interface Positions {
  own: number[];
  layouts: Partial<Record<Format, number[]>>;
}
export function positionsOf(scene: Scene, id: string): Positions {
  const node = nodeOf(scene, id);
  const layouts: Positions["layouts"] = {};
  for (const format of FORMATS) {
    const position = scene.framing[format]?.nodes[id]?.position;
    if (position) layouts[format] = position;
  }
  return { own: node.position ?? defaultPosition(node), layouts };
}
const moved = (position: readonly number[], distance: readonly number[]) =>
  position.map((value, i) => tidy(value + (distance[i] ?? 0)));
/** Moves an object by the same distance in both formats, counted from where it was at the start. */
export function moveBy(text: string, id: string, from: Positions, distance: readonly number[]): string {
  let next = setField(text, id, "position", moved(from.own, distance));
  for (const format of FORMATS) {
    const position = from.layouts[format];
    if (position) next = setInSong(next, layoutPath(format, id, "position"), moved(position, distance));
  }
  return next;
}

/** Every place that an animation takes an object to, with where that is in the file. */
export type Movement = readonly { path: SongPath; position: number[] }[];
export function movementOf(text: string, id: string): Movement {
  const animations = animationsOf(text);
  const index = animations.findIndex(({ target }) => target === `${id}.position`);
  if (index < 0) return [];
  const { keys } = animations[index]!;
  const places: SongPath[] = Array.isArray(keys)
    ? keys.map((_, i) => ["animations", index, "keys", i, "value"])
    : ["from", "to"].map((field) => ["animations", index, field]);
  return places.map((path) => ({ path, position: valueAt(text, path) as number[] }));
}
/** Moves a whole movement by a distance, counted from where it was at the start. */
export const moveMovement = (text: string, from: Movement, distance: readonly number[]): string =>
  from.reduce((next, { path, position }) => setInSong(next, path, moved(position, distance)), text);

/** Puts a new object after the others. In 2D, it is then in front. */
export const addNode = (text: string, node: Fields): string =>
  insertInSong(text, ["nodes", listNodes(text).length], node);

/** An object with everything inside it, in the order of the file. */
export function withInside(nodes: readonly Listed[], id: string): Listed[] {
  const isInside = (node: Listed | undefined): boolean =>
    node !== undefined && (node.id === id || isInside(nodes.find((other) => other.id === node.parent)));
  return nodes.filter(isInside);
}

const targetOf = (target: SongValue | undefined) => String(target).split(".")[0]!;
const animationsOf = (text: string) =>
  (valueAt(text, []) as unknown as { animations?: Fields[] }).animations ?? [];

/** Removes an object with everything inside it, its animations and its layouts. Its file stays. */
export function removeNode(text: string, id: string): string {
  for (const { id: gone } of withInside(listNodes(text), id).reverse()) {
    const animations = animationsOf(text);
    for (let i = animations.length - 1; i >= 0; i--) {
      if (targetOf(animations[i]!.target) === gone) text = removeItemFromSong(text, ["animations", i]);
    }
    for (const format of FORMATS) {
      if (layoutOf(text, format, gone)) text = removeFromSong(text, ["framing", format, "nodes", gone]);
    }
    text = removeItemFromSong(text, pathOf(text, gone));
  }
  return text;
}

/** How far a copy is from its original, so that it can be seen. */
const BESIDE = { "2d": [0.08, -0.08], "3d": [0.3, 0, 0.3] } as const;

/** Copies an object with everything inside it. Each copy gets a free name and animations of its own. */
export function copyNode(text: string, scene: Scene, id: string): { text: string; id: string } {
  const nodes = listNodes(text);
  const originals = withInside(nodes, id);
  const taken = nodes.map((node) => node.id);
  const names = new Map<string, string>();
  for (const original of originals) {
    const name = freeName(taken, original.id);
    taken.push(name);
    names.set(original.id, name);
  }
  const last = Math.max(...originals.map((node) => nodes.indexOf(node)));
  for (const [i, original] of originals.entries()) {
    const copy = { ...original, id: names.get(original.id)! };
    if (original.id !== id && original.parent) copy.parent = names.get(original.parent)!;
    text = insertInSong(text, ["nodes", last + 1 + i], copy as unknown as Fields);
  }
  const animations = animationsOf(text);
  for (let i = animations.length - 1; i >= 0; i--) {
    const target = String(animations[i]!.target);
    const name = names.get(targetOf(target));
    if (!name) continue;
    const copy = { ...animations[i]!, target: name + target.slice(targetOf(target).length) };
    text = insertInSong(text, ["animations", i + 1], copy);
  }
  for (const format of FORMATS) {
    for (const [from, to] of names) {
      const layout = layoutOf(text, format, from);
      if (layout) text = setInSong(text, ["framing", format, "nodes", to], layout);
    }
  }
  const name = names.get(id)!;
  // The scene has no object whose file is missing.
  const original = scene.nodes.find((node) => node.id === id);
  if (original && !isAnimated(scene, id, "position"))
    text = moveBy(text, name, positionsOf(scene, id), BESIDE[original.space]);
  return { text, id: name };
}

/** Gives an object another name, everywhere in the scene. */
export function renameNode(text: string, id: string, name: string): string {
  if (name === id) return text;
  if (!/^[A-Za-z][\w-]*$/.test(name) || name.length > MOST_LETTERS)
    throw new Error(`Start with a letter, then use letters, numbers, - or _. At most ${MOST_LETTERS}.`);
  const nodes = listNodes(text);
  const taken = nodes.map((node) => node.id);
  if (taken.includes(name))
    throw new Error(`There is already an object called "${name}". "${freeName(taken, name)}" is free.`);
  text = setField(text, id, "id", name);
  for (const [i, node] of nodes.entries())
    if (node.parent === id) text = setInSong(text, ["nodes", i, "parent"], name);
  for (const [i, { target }] of animationsOf(text).entries())
    if (targetOf(target) === id)
      text = setInSong(text, ["animations", i, "target"], name + String(target).slice(id.length));
  for (const format of FORMATS)
    if (layoutOf(text, format, id)) text = renameInSong(text, ["framing", format, "nodes", id], name);
  return text;
}

/** The objects beside one: in the same group, and both in 2D or both in 3D. */
export const siblingsOf = (nodes: readonly Listed[], id: string): Listed[] => {
  const own = nodes[indexIn(nodes, id)]!;
  return nodes.filter(({ parent, space }) => parent === own.parent && space === own.space);
};

/** Moves an object, with everything inside it, before or behind the next one beside it. */
export function reorderNode(text: string, id: string, way: "front" | "back"): string {
  const nodes = listNodes(text);
  const siblings = siblingsOf(nodes, id);
  const other = siblings[siblings.findIndex((node) => node.id === id) + (way === "front" ? 1 : -1)];
  if (!other) return text;
  const ids = nodes.map((node) => node.id);
  const placesOf = (whose: string) => withInside(nodes, whose).map((node) => ids.indexOf(node.id));
  const [own, others] = [placesOf(id), placesOf(other.id)];
  const move = (name: string, to: (from: number) => number) => {
    const from = ids.indexOf(name);
    const place = to(from);
    text = moveInSong(text, ["nodes"], from, place);
    ids.splice(place, 0, ...ids.splice(from, 1));
  };
  const moving = own.map((index) => ids[index]!);
  if (way === "front") {
    let before = ids[Math.max(...others)]!;
    for (const name of moving) {
      if (ids.indexOf(name) < ids.indexOf(before)) move(name, () => ids.indexOf(before));
      before = name;
    }
  } else {
    const after = ids[Math.min(...others)]!;
    for (const name of moving)
      if (ids.indexOf(name) > ids.indexOf(after)) move(name, () => ids.indexOf(after));
  }
  return text;
}

/** Writes a position for both formats. Only a format that differs gets one of its own. */
function setPositions(text: string, id: string, position: Record<Format, number[]>): string {
  const [tall, wide] = FORMATS.map((format) => position[format]) as [number[], number[]];
  text = clearLayout(setField(text, id, "position", tall), "9x16", id, "position");
  return tall.every((value, i) => value === wide[i])
    ? clearLayout(text, "16x9", id, "position")
    : setDeep(text, layoutPath("16x9", id, "position"), wide);
}

/** Puts an object in a new group, which stands where the object is. */
export function groupNode(text: string, scene: Scene, id: string): { text: string; id: string } {
  const nodes = listNodes(text);
  const node = nodeOf(scene, id);
  const group = freeName(
    nodes.map((other) => other.id),
    "group",
  );
  const animated = isAnimated(scene, id, "position");
  if (animated && node.space === "2d" && !node.parent)
    throw new Error(`The movement of ${id} is measured on the frame, so it would change in a group.`);
  const start = defaultPosition({ space: node.space });
  const parent: Fields = node.parent ? { parent: node.parent } : {};
  const made: Fields = { id: group, type: "group", space: node.space, ...parent, position: start };
  text = insertInSong(text, ["nodes", indexIn(nodes, id)], made);
  if (!animated) {
    const own = positionsOf(scene, id);
    text = setField(text, group, "position", own.own);
    for (const format of FORMATS) {
      const position = own.layouts[format];
      if (!position) continue;
      text = setDeep(text, layoutPath(format, group, "position"), position);
      text = clearLayout(text, format, id, "position");
    }
    text = setField(text, id, "position", start);
  }
  return { text: setField(text, id, "parent", group), id: group };
}

/** Puts an object in a group, or takes it out. It stays where it is seen, in both formats. */
export function changeGroup(text: string, scene: Scene, id: string, parent: string | undefined): string {
  const node = nodeOf(scene, id);
  if (node.parent === parent) return text;
  const { position, rotation, scale } = placeInGroup(scene, id, parent);
  text = parent === undefined ? clearField(text, id, "parent") : setField(text, id, "parent", parent);
  if (!isAnimated(scene, id, "position")) text = setPositions(text, id, position);
  if (node.type === "light") return text;
  if (!isAnimated(scene, id, "rotation") && rotation.some((value, i) => value !== (node.rotation?.[i] ?? 0)))
    text = setField(text, id, "rotation", rotation);
  const layout = (format: Format) => scene.framing[format]?.nodes[id]?.scale ?? 1;
  const isKept = FORMATS.every((format) => scale[format] === tidy((node.scale ?? 1) * layout(format)));
  if (isKept || isAnimated(scene, id, "scale")) return text;
  const tall = tidy(scale["9x16"] / (layout("9x16") || 1));
  text = setField(text, id, "scale", tall);
  const wide = tall ? tidy(scale["16x9"] / tall) : 1;
  if (wide !== layout("16x9")) text = setDeep(text, layoutPath("16x9", id, "scale"), wide);
  return text;
}

/** Objects of these kinds can be added. */
export type Kind = "text" | "rectangle" | "circle" | "box" | "ball" | "light" | "group" | "group-3d";
const DEFAULT_CAMERA = { position: [0, 1.4, 5], lookAt: [0, 1, 0], fov: 40 };

/** The middle of the picture in 3D, a little before the point that the camera looks at. */
export function middleOf(scene: Scene): { position: Record<Format, number[]>; height: number } {
  const camera = (format: Format) =>
    scene.framing[format]?.camera ??
    FORMATS.map((name) => scene.framing[name]?.camera).find(Boolean) ??
    DEFAULT_CAMERA;
  const [tall, wide] = FORMATS.map((format) => {
    const { position, lookAt, fov } = camera(format);
    // Something may stand at that point already, and would hide a new object.
    const point = lookAt.map((value, i) => value + (position[i]! - value) * 0.3);
    const distance = Math.hypot(...point.map((value, i) => position[i]! - value));
    return { point, height: 2 * distance * Math.tan((fov * Math.PI) / 360) };
  }) as [{ point: number[]; height: number }, { point: number[]; height: number }];
  const height = Math.min(tall.height, wide.height);
  const apart = Math.hypot(...tall.point.map((value, i) => value - wide.point[i]!));
  // Two cameras that almost agree need only one position.
  const shared = apart < height * 0.1 && tall.point.map((value, i) => tidy((value + wide.point[i]!) / 2));
  const position = (own: number[]) => shared || own.map(tidy);
  return { position: { "9x16": position(tall.point), "16x9": position(wide.point) }, height };
}

/** Two digits are enough for a size to start with. */
const rough = (value: number) => Number(value.toPrecision(2));

/** Adds an object in the middle of the picture, in both formats. */
export function addToScene(text: string, scene: Scene, kind: Kind): { text: string; id: string } {
  const { height } = middleOf(scene);
  const [half, quarter] = [rough(height / 2), rough(height / 4)];
  const flat = { space: "2d", position: [0, 0] };
  const kinds: Record<Kind, Fields> = {
    text: { type: "text", ...flat, text: "New text", textSize: 0.16, color: "#ffffff" },
    rectangle: { type: "shape", ...flat, shape: "rect", size: [0.6, 0.4], color: "#7c9cff" },
    circle: { type: "shape", ...flat, shape: "circle", size: [0.4, 0.4], color: "#7c9cff" },
    group: { type: "group", ...flat },
    box: { type: "shape", space: "3d", shape: "box", size: [quarter, quarter, quarter], color: "#7c9cff" },
    ball: {
      type: "shape",
      space: "3d",
      shape: "sphere",
      size: [quarter, quarter, quarter],
      color: "#7c9cff",
    },
    light: { type: "light", space: "3d", kind: "point", intensity: Math.max(1, rough(half * half * 8)) },
    "group-3d": { type: "group", space: "3d" },
  };
  return put(text, scene, kind === "group-3d" ? "group" : kind, kinds[kind]);
}

/** Adds a picture of a shape: `ratio` is its width for a height of 1. */
export const addImage = (text: string, scene: Scene, src: string, ratio: number) => {
  // It fits in the middle square, which both formats show.
  const [width, height] = ratio > 1 ? [1, 1 / ratio] : [ratio, 1];
  const size = [width, height].map((value) => Math.max(0.01, tidy(value)));
  return put(text, scene, nameOf(src), { type: "image", space: "2d", src, position: [0, 0], size });
};
export function addCharacter(text: string, scene: Scene, src: string, clips: readonly string[]) {
  const idle = clips.find((name) => /idle/i.test(name)) ?? clips[0];
  return put(text, scene, nameOf(src), { type: "character", space: "3d", src, ...(idle ? { idle } : {}) });
}
const nameOf = (src: string) =>
  src
    .split("/")
    .at(-1)!
    .replace(/\.\w+$/, "");

function put(text: string, scene: Scene, wanted: string, node: Fields): { text: string; id: string } {
  const id = freeName(
    listNodes(text).map((other) => other.id),
    wanted,
  );
  if (node.space === "2d") return { text: addNode(text, { id, ...node }), id };
  const { position } = middleOf(scene);
  const { type, space, ...rest } = node as { type: string; space: string } & Fields;
  const added = addNode(text, { id, type, space, position: position["9x16"], ...rest });
  return { text: setPositions(added, id, position), id };
}

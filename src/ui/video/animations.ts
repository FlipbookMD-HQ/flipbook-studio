import type { Animation, Ease, Scene, SceneNode, Track } from "@flipbook-md/motion/browser";
import { insertInSong, removeItemFromSong, setInSong, type SongValue, valueAt } from "../song/edit";
import { groupNode, shareLayoutPosition } from "./nodes";
import { defaultPosition, FORMATS, nodeOf, tidy } from "./placement";

// US-68: what moves an object. A setting follows the music, or keyframes at times of the scene.

type Fields = Record<string, SongValue>;
export type Value = number | number[] | string;
export type Property = "position" | "rotation" | "scale" | "opacity" | "color" | "intensity";
/** `clip` is one of a character's own movements. */
export type Goal = Property | "clip";
export type Source = "beat" | "note" | "energy" | "keys";
export interface Key {
  time: number;
  value: Value;
  ease: Ease;
}

export const GOAL_NAMES: Record<Goal, string> = {
  position: "Position",
  rotation: "Turn",
  scale: "Scale",
  opacity: "Visibility",
  color: "Color",
  intensity: "Strength",
  clip: "Its own movement",
};

/** What can be animated. The same list as in Motion, without what has no effect. */
export function goalsOf({ type, kind }: Pick<SceneNode, "type" | "kind">, clips: readonly string[]): Goal[] {
  if (type === "light") return [...(kind === "ambient" ? [] : ["position" as const]), "intensity", "color"];
  return [
    ...(clips.length ? ["clip" as const] : []),
    ...(["position", "rotation", "scale", "opacity"] as const),
    ...(type === "shape" || type === "text" ? ["color" as const] : []),
  ];
}
/** What a setting can follow. Without music, only keyframes are left. */
export function sourcesFor(goal: Goal, track: Track | null): Source[] {
  const music: Source[] = track
    ? [
        "beat",
        ...(track.notes.length ? ["note" as const] : []),
        ...(goal === "clip" ? [] : ["energy" as const]),
      ]
    : [];
  return goal === "clip" ? music : [...music, "keys"];
}

/** The animations of one object, with their places in the file. */
export const animationsFor = (scene: Scene, id: string): { index: number; animation: Animation }[] =>
  scene.animations.flatMap((animation, index) => (animation.node === id ? [{ index, animation }] : []));
export const goalOf = (animation: Animation): Goal =>
  "clip" in animation ? "clip" : (animation.property as Property);

/** The value of a setting that nothing moves. */
export function stillValue(node: SceneNode, property: Property): Value {
  if (property === "position") return node.position ?? defaultPosition(node);
  if (property === "rotation") return node.rotation ?? [0, 0, 0];
  if (property === "color") return node.color ?? "#ffffff";
  return node[property] ?? 1;
}

/** A change that is easy to see: it jumps to `from`, and goes back to how the object is. */
export function changeOf(node: SceneNode, property: Property): { from: Value; to: Value } {
  const to = stillValue(node, property);
  if (property === "color") return { from: to === "#ffffff" ? "#7c9cff" : "#ffffff", to };
  if (property === "position") {
    const up = node.space === "2d" ? 0.1 : 0.3;
    return { from: (to as number[]).map((value, i) => tidy(i === 1 ? value + up : value)), to };
  }
  if (property === "rotation")
    return { from: (to as number[]).map((value, i) => tidy(i === 2 ? value + 15 : value)), to };
  const value = to as number;
  if (property === "opacity") return { from: value || 1, to: tidy((value || 1) * 0.3) };
  return { from: tidy((value || 1) * (property === "intensity" ? 2 : 1.25)), to: value };
}

export interface Start {
  track: Track | null;
  /** Where the marker is, for the first keyframe. */
  time: number;
  clips: readonly string[];
}

function made(
  node: SceneNode,
  goal: Goal,
  source: Source,
  { track, time, clips }: Start,
  change?: { from: Value; to: Value },
): Fields {
  const part: Fields = track?.notes[0] ? { part: track.notes[0] } : {};
  if (goal === "clip") {
    const [clip] = clips.filter((name) => name !== node.idle).concat(clips);
    const when: Fields = source === "note" ? { on: "note", ...part } : { on: "beat", every: 4 };
    return { target: node.id, ...when, clip: clip! };
  }
  const target = `${node.id}.${goal}`;
  if (source === "keys") return { target, keys: [{ time: roundTime(time), value: stillValue(node, goal) }] };
  const { from, to } = change ?? changeOf(node, goal);
  // Loud music shows the change, and silence shows the object as it is.
  if (source === "energy") {
    return { target, on: "energy", part: "mix", from: to, to: from };
  }
  const when: Fields = source === "note" ? { on: "note", ...part } : { on: "beat", every: 1 };
  return { target, ...when, from, to, length: 0.3, ease: "out" };
}

const animationsIn = (text: string) =>
  (valueAt(text, []) as unknown as { animations?: Fields[] | null }).animations ?? [];
const nodeIn = (text: string, id: string) =>
  (valueAt(text, ["nodes"]) as unknown as SceneNode[]).find((node) => node.id === id)!;

/** Where the CLI writes the track of a song. Studio itself follows the open song. */
export const TIMING = "build/beats.json";
function put(text: string, animation: Fields, index?: number): string {
  if (animation.on !== undefined && !(valueAt(text, []) as Fields).timing)
    text = setInSong(text, ["timing"], TIMING);
  return index === undefined
    ? insertInSong(text, ["animations", animationsIn(text).length], animation)
    : setInSong(text, ["animations", index], animation);
}

/** Why a setting cannot simply get another animation, or null. */
export interface Taken {
  why: string;
  /** What can be done instead, besides a group. */
  instead: "replace" | "share";
  /** Why a group does not help, or null when it does. */
  noGroup: string | null;
}
export function takenBy(text: string, scene: Scene, id: string, goal: Goal): Taken | null {
  // A character can have many movements: at one moment, the last one in the list plays.
  if (goal === "clip") return null;
  const name = GOAL_NAMES[goal].toLowerCase();
  const isAnimated = scene.animations.some(({ node, property }) => node === id && property === goal);
  const apart = goal === "position" && FORMATS.filter((format) => scene.framing[format]?.nodes[id]?.position);
  if (!isAnimated && !(apart && apart.length)) return null;
  let noGroup: string | null = null;
  if (goal === "color" || goal === "intensity") noGroup = `A group has no ${name} of its own.`;
  else {
    try {
      groupNode(text, scene, id);
    } catch (error) {
      noGroup = (error as Error).message;
    }
  }
  return isAnimated
    ? {
        why: `The ${name} of ${id} already has an animation, and only one can change it.`,
        instead: "replace",
        noGroup,
      }
    : {
        why: `${id} has its own place in one format, but an animation moves it in both.`,
        instead: "share",
        noGroup,
      };
}

export type Way = "new" | "replace" | "share" | "group";
/** Adds an animation. `way` says what to do when the setting is taken. Returns the animated object. */
export function animate(
  text: string,
  scene: Scene,
  id: string,
  goal: Goal,
  source: Source,
  start: Start,
  way: Way = "new",
): { text: string; id: string } {
  const node = nodeOf(scene, id);
  if (way === "group") {
    const isTaken = scene.animations.some((own) => own.node === id && own.property === goal);
    const grouped = groupNode(text, scene, id);
    // With a place of its own in one format, the group keeps the places and the object moves in it.
    const target = isTaken ? grouped.id : id;
    const added = made(nodeIn(grouped.text, target), goal, source, start);
    return { text: put(grouped.text, added), id: target };
  }
  if (way === "share") for (const format of FORMATS) text = shareLayoutPosition(text, id, format);
  const index = scene.animations.findIndex((own) => own.node === id && own.property === goal);
  const added = made(node, goal, source, start);
  return { text: put(text, added, way === "replace" && index >= 0 ? index : undefined), id };
}

/** Lets an animation follow something else. Its values stay, as far as they still have a meaning. */
export function follow(text: string, scene: Scene, index: number, source: Source, start: Start): string {
  const animation = scene.animations[index]!;
  if (animation.source === source) return text;
  const node = nodeOf(scene, animation.node);
  const next = made(node, goalOf(animation), source, start);
  if ("clip" in animation) next.clip = animation.clip;
  else if (source !== "keys" && animation.source !== "keys") {
    const isTurned = (source === "energy") !== (animation.source === "energy");
    // `from` is the moment of a beat, but the silence of the music.
    const { from, to } = animation;
    Object.assign(next, isTurned ? { from: to, to: from } : { from, to });
  }
  if ("part" in next && "part" in animation && start.track?.notes.includes(animation.part ?? ""))
    next.part = animation.part!;
  return put(text, next, index);
}
/** Sets one field. `undefined` removes it, for Motion's own default. */
export function setInAnimation(text: string, index: number, field: string, value: SongValue | undefined) {
  if (value !== undefined) return setInSong(text, ["animations", index, field], value);
  const { [field]: gone, ...rest } = animationsIn(text)[index]!;
  return gone === undefined ? text : setInSong(text, ["animations", index], rest);
}
export const removeAnimation = (text: string, index: number): string =>
  removeItemFromSong(text, ["animations", index]);

// Keyframes.

/** A thousandth of a second is much shorter than a picture. */
export const roundTime = (time: number) => Math.round(Math.max(0, time) * 1000) / 1000;
/** The same curves as in Motion. */
const EASES: Record<Ease, (x: number) => number> = {
  linear: (x) => x,
  in: (x) => x ** 3,
  out: (x) => 1 - (1 - x) ** 3,
  "in-out": (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (2 - 2 * x) ** 3 / 2),
};
function blend(from: Value, to: Value, amount: number): Value {
  const mix = (a: number, b: number) => a + (b - a) * amount;
  if (typeof from === "number") return tidy(mix(from, to as number));
  if (Array.isArray(from)) return from.map((value, i) => tidy(mix(value, (to as number[])[i]!)));
  const channel = (color: string, i: number) => parseInt(color.slice(1 + i * 2, 3 + i * 2), 16);
  const hex = [0, 1, 2].map((i) => Math.round(mix(channel(from, i), channel(to as string, i))));
  return `#${hex.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}
/** What keyframes make of a setting at a time, as Motion shows it. */
export function valueOfKeys(keys: readonly Key[], time: number): Value {
  const next = keys.findIndex((key) => key.time > time);
  if (next === 0) return keys[0]!.value;
  if (next < 0) return keys.at(-1)!.value;
  const [before, after] = [keys[next - 1]!, keys[next]!];
  const amount = (time - before.time) / (after.time - before.time);
  return blend(before.value, after.value, EASES[after.ease](amount));
}

/** The keyframe at a time, or -1. Within half a picture, it is the same moment. */
export const keyAt = (keys: readonly Pick<Key, "time">[], time: number, fps: number): number =>
  keys.findIndex((key) => Math.abs(key.time - time) < 0.5 / fps);

const keysIn = (text: string, index: number) => animationsIn(text)[index]!.keys as unknown as Key[];
/** Changes the keyframe at a time, or adds one there. */
export function setKey(text: string, index: number, time: number, value: Value, fps: number): string {
  const keys = keysIn(text, index);
  const at = keyAt(keys, time, fps);
  if (at >= 0) return setInSong(text, ["animations", index, "keys", at, "value"], value);
  const after = keys.findIndex((key) => key.time > time);
  const place = after < 0 ? keys.length : after;
  const key: Fields = { time: roundTime(time), value, ...(place ? { ease: "in-out" } : {}) };
  return insertInSong(text, ["animations", index, "keys", place], key);
}
/** The time that a keyframe can have: it stops one picture beside the others. */
export function freeTime(
  keys: readonly Pick<Key, "time">[],
  i: number,
  wanted: number,
  scene: Scene,
): number {
  const gap = 1 / scene.fps;
  const least = i ? keys[i - 1]!.time + gap : 0;
  const most = i + 1 < keys.length ? keys[i + 1]!.time - gap : Math.max(scene.duration, keys[i]!.time);
  // Without room between the others, it stays.
  return least > most ? keys[i]!.time : roundTime(Math.min(most, Math.max(least, wanted)));
}
export const moveKey = (text: string, scene: Scene, index: number, i: number, time: number): string =>
  setInSong(text, ["animations", index, "keys", i, "time"], freeTime(keysIn(text, index), i, time, scene));
export const easeKey = (text: string, index: number, i: number, ease: Ease): string =>
  setInSong(text, ["animations", index, "keys", i, "ease"], ease);
/** Without its last keyframe, an animation is gone. */
export const removeKey = (text: string, index: number, i: number): string =>
  keysIn(text, index).length === 1
    ? removeAnimation(text, index)
    : removeItemFromSong(text, ["animations", index, "keys", i]);

/** The beat that is closest to a time. */
export const nearestBeat = (beats: readonly number[], time: number): number =>
  beats.reduce(
    (best, beat) => (Math.abs(beat - time) < Math.abs(best - time) ? beat : best),
    beats[0] ?? time,
  );

/** Whether a new time for every keyframe would move one of them. */
export const wouldMoveKeys = (scene: Scene, timeFor: (time: number) => number): boolean =>
  scene.animations.some(
    (animation) =>
      animation.source === "keys" &&
      animation.keys.some(({ time }) => Math.abs(roundTime(timeFor(time)) - roundTime(time)) > 1e-6),
  );
/** Moves every keyframe along with the beats, after a change of the tempo. */
export function moveAllKeys(text: string, timeFor: (time: number) => number): string {
  for (const [index, { keys }] of animationsIn(text).entries()) {
    if (!Array.isArray(keys)) continue;
    for (const [i, key] of keys.entries())
      text = setInSong(
        text,
        ["animations", index, "keys", i, "time"],
        roundTime(timeFor((key as unknown as Key).time)),
      );
  }
  return text;
}

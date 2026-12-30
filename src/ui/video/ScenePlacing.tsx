import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";
import type { Format, Scene, SceneNode, Stage } from "@flipbook-md/motion/browser";
import type { Tool } from "./camera";
import { type Key, keyAt, setKey, valueOfKeys } from "./animations";
import type { ProjectDocument } from "./document";
import {
  type Axis,
  clicked,
  dragged,
  type Handles,
  handlesOf,
  type Point,
  RATIO,
  resized,
  type Size,
  sizeOf,
  stretched,
  turned,
  turnedIn3d,
  valueOfSize,
} from "./handles";
import {
  moveBy,
  moveIn,
  type Movement,
  movementOf,
  moveMovement,
  positionsOf,
  scaleIn,
  setField,
} from "./nodes";
import { isAnimated, isKeyed, tidy } from "./placement";

/** What the page needs for changing the scene in the picture. */
export interface Placing {
  doc: ProjectDocument;
  selected: string | null;
  select: (id: string | null) => void;
  readOnly: boolean;
  /** An object whose whole animated movement may be moved. */
  movesWhole: string | null;
  /** Something could not be done. */
  explain: (problem: Problem | null) => void;
  remove: (id: string) => void;
  /** The format that a change is for, or both. */
  scope: Format | "both";
  setScope: (scope: Format | "both") => void;
  /** US-68: a drag changes the keyframe at the marker. */
  dragsKeys: boolean;
  timeNow: () => number;
  /** The camera is changed in the picture, instead of the objects. */
  tool: Tool | null;
  reportOutside: (format: Format, ids: readonly string[]) => void;
}
export type Problem = { text: string } | { animated: string };

type Handle = "move" | "corner" | "width" | "height" | "turn" | Axis;
/** The name of a change, so that Undo takes a drag, or a key that is held, back whole. */
let changes = 0;

interface Drag {
  handle: Handle;
  name: string;
  node: SceneNode;
  handles: Handles;
  /** Where the pointer began. */
  from: Point;
  to: Point;
  isRough: boolean;
  hasMoved: boolean;
  apply: (drag: Drag) => string | null;
  /** The next picture of the screen, when the last move is still waiting for it. */
  waiting: number | null;
  /** What a click without a move selects. */
  click?: string | null;
}
/** Pixels before a press becomes a drag. */
const STILL = 4;

/** The pointer's changes for one handle, counted from where everything was at the start. */
function changeFor(
  handle: Handle,
  doc: ProjectDocument,
  scene: Scene,
  node: SceneNode,
  stage: Stage,
  format: Format,
  isOnlyHere: boolean,
  /** The time of the keyframe that a drag changes, or null. */
  keyTime: number | null,
) {
  const [{ id }, ratio] = [node, RATIO[format]];
  const set = (field: string, value: number | number[], name: string) =>
    doc.editScene((text) => setField(text, id, field, value), name);
  if (handle === "turn") {
    const start = node.rotation ?? [0, 0, 0];
    return ({ from, to, handles, name, isRough }: Drag) => {
      const by: Point = [to[0] - from[0], to[1] - from[1]];
      const next =
        node.space === "2d"
          ? turned(start, handles.origin, from, to, ratio, isRough)
          : turnedIn3d(start, by, ratio, isRough);
      return set("rotation", next, name);
    };
  }
  if (handle === "corner" || handle === "width" || handle === "height") {
    if (isOnlyHere) {
      // A format has one value for the size of every kind of object.
      const own: Size = { field: "scale", value: [scene.framing[format]?.nodes[id]?.scale ?? 1] };
      return ({ from, to, handles: { origin }, name }: Drag) => {
        const [scale] = resized(own, origin, from, to, ratio).value;
        return doc.editScene((text) => scaleIn(text, id, format, scale!), name);
      };
    }
    const size = sizeOf(scene, node)!;
    return ({ from, to, handles: { origin }, name }: Drag) => {
      const next: Size =
        handle === "corner"
          ? resized(size, origin, from, to, ratio)
          : stretched(size, handle, origin, from, to, ratio);
      return set(size.field, valueOfSize(next), name);
    };
  }
  const axis = handle === "move" ? undefined : handle;
  if (keyTime !== null) {
    const index = scene.animations.findIndex((own) => own.node === id && own.property === "position");
    const { keys } = scene.animations[index] as { keys: Key[] };
    const at = keyAt(keys, keyTime, scene.fps);
    const value = (keys[at]?.value ?? valueOfKeys(keys, keyTime)) as number[];
    return ({ from, to, handles, name }: Drag) => {
      const next = dragged(stage, id, handles, [to[0] - from[0], to[1] - from[1]], ratio, axis);
      const place = value.map((old, i) => tidy(old + next[i]! - handles.position[i]!));
      return doc.editScene((text) => setKey(text, index, keyTime, place, scene.fps), name);
    };
  }
  const start = positionsOf(scene, id);
  const movement: Movement = isAnimated(scene, id, "position")
    ? movementOf(doc.getState().texts.scene, id)
    : [];
  return ({ from, to, handles, name }: Drag) => {
    const next = dragged(stage, id, handles, [to[0] - from[0], to[1] - from[1]], ratio, axis);
    if (isOnlyHere) return doc.editScene((text) => moveIn(text, id, format, next), name);
    const distance = next.map((value, i) => value - handles.position[i]!);
    return doc.editScene(
      (text) =>
        movement.length ? moveMovement(text, movement, distance) : moveBy(text, id, start, distance),
      name,
    );
  };
}

/** Why an object cannot be changed with a handle, or null. */
function refusal(
  handle: Handle,
  scene: Scene,
  node: SceneNode,
  { movesWhole, dragsKeys, scope }: Placing,
): Problem | null {
  const { id } = node;
  if (handle === "turn")
    return isAnimated(scene, id, "rotation") ? { text: `An animation decides how ${id} is turned.` } : null;
  if (handle === "corner" || handle === "width" || handle === "height") return null;
  if (dragsKeys && scope === "both" && isKeyed(scene, id, "position")) return null;
  return isAnimated(scene, id, "position") && movesWhole !== id ? { animated: id } : null;
}

/** The object, or a group around it, that is selected. */
function holds(scene: Scene, selected: string | null, id: string): boolean {
  for (let at: string | undefined = id; at; at = scene.nodes.find((node) => node.id === at)?.parent)
    if (at === selected) return true;
  return false;
}

/** Changes the scene with the pointer or the keyboard, over one format. */
export function usePlacing({
  format,
  scene,
  stage,
  area,
  placing,
}: {
  format: Format;
  scene: Scene;
  stage: Stage | null;
  area: RefObject<HTMLElement | null>;
  placing: Placing | null;
}) {
  const drag = useRef<Drag | null>(null);
  const key = useRef("");
  const [busy, setBusy] = useState<Handle | null>(null);
  const newest = useRef(scene);
  useEffect(() => {
    newest.current = scene;
  }, [scene]);
  useEffect(
    () => () => {
      if (drag.current?.waiting) cancelAnimationFrame(drag.current.waiting);
    },
    [],
  );

  /** After a click, the arrow keys move the object. Its handles may still have to appear. */
  const wantsFocus = useRef(false);
  const focus = () => {
    const move = area.current?.querySelector<HTMLElement>('[data-handle="move"]');
    if (!wantsFocus.current || !move || move.dataset.node !== placing?.selected) return;
    wantsFocus.current = false;
    move.focus({ preventScroll: true });
  };
  useEffect(focus);

  const pointOf = (event: PointerEvent): Point => {
    const { left, top, width, height } = area.current!.getBoundingClientRect();
    return [(event.clientX - left) / width, (event.clientY - top) / height];
  };
  const explain = (problem: string | null) => placing?.explain(problem ? { text: problem } : null);

  function begin(handle: Handle, id: string, from: Point, click?: string | null): boolean {
    if (!stage || !placing) return false;
    const node = newest.current.nodes.find((node) => node.id === id);
    const handles = node && handlesOf(stage, node, format);
    if (!node || !handles) return false;
    const isKey =
      placing.dragsKeys &&
      placing.scope === "both" &&
      placing.movesWhole !== id &&
      isKeyed(newest.current, id, "position") &&
      ["move", "x", "y", "z"].includes(handle);
    const keyTime = isKey ? Math.min(placing.timeNow(), newest.current.duration) : null;
    drag.current = {
      ...{ handle, node, handles, from, to: from, isRough: false, hasMoved: false, waiting: null },
      name: `place ${++changes}`,
      apply: changeFor(
        handle,
        placing.doc,
        newest.current,
        node,
        stage,
        format,
        placing.scope === format,
        keyTime,
      ),
      ...(click === undefined ? {} : { click }),
    };
    return true;
  }

  function move(event: PointerEvent) {
    const now = drag.current;
    if (!now || !placing) return;
    now.to = pointOf(event);
    now.isRough = event.shiftKey;
    if (!now.hasMoved) {
      const { width, height } = area.current!.getBoundingClientRect();
      const way = Math.hypot((now.to[0] - now.from[0]) * width, (now.to[1] - now.from[1]) * height);
      if (way < STILL) return;
      const problem: Problem | null =
        placing.scope === "both" || placing.scope === format
          ? refusal(now.handle, newest.current, now.node, placing)
          : { text: "Only the other format changes now. Choose “Both formats” to move something here." };
      if (problem) {
        drag.current = null;
        return placing.explain(problem);
      }
      now.hasMoved = true;
      placing.explain(null);
      setBusy(now.handle);
    }
    // The pointer can be faster than the screen.
    now.waiting ??= requestAnimationFrame(() => {
      now.waiting = null;
      explain(now.apply(now));
    });
  }

  function end(event: PointerEvent) {
    const now = drag.current;
    drag.current = null;
    setBusy(null);
    if (!now) return;
    if (now.waiting) cancelAnimationFrame(now.waiting);
    if (now.hasMoved) {
      if (event.type === "pointerup") now.to = pointOf(event);
      explain(now.apply(now));
    } else if (now.click !== undefined && event.type === "pointerup") {
      placing?.select(now.click);
      wantsFocus.current = true;
      if (now.click === placing?.selected) focus();
    }
  }

  /** The picture itself: a press selects, and moves what is selected. */
  function press(event: PointerEvent) {
    if (!stage || !placing || event.button !== 0) return;
    const at = pointOf(event);
    const picked = stage.pick(...at);
    const { selected, readOnly } = placing;
    const held = selected !== null && picked.some((id) => holds(newest.current, selected, id));
    if (!held) {
      placing.explain(null);
      placing.select(picked[0] ?? null);
    }
    const id = held ? selected : picked[0];
    if (id === undefined) return;
    const next = held ? clicked(picked, selected) : id;
    if (readOnly) return held ? placing.select(next) : undefined;
    // Without handles, such as behind the camera, a click still selects.
    if (!begin("move", id, at, next)) return held ? placing.select(next) : undefined;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function grab(handle: Handle, event: PointerEvent) {
    if (event.button !== 0 || !placing?.selected) return;
    event.stopPropagation();
    const { selected } = placing;
    const at = pointOf(event);
    // This handle lies on the object, so a click on it also takes the object behind.
    const picked = handle === "move" && stage ? stage.pick(...at) : [];
    if (begin(handle, selected, at, picked.length ? clicked(picked, selected) : undefined))
      event.currentTarget.setPointerCapture(event.pointerId);
  }

  /** The arrow keys do what the pointer does, in small steps. A key that is held is one change. */
  function onKey(handle: Handle, at: Point, event: KeyboardEvent) {
    if ((event.key === "Delete" || event.key === "Backspace") && placing?.selected) {
      event.preventDefault();
      return placing.remove(placing.selected);
    }
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step || !stage || !placing?.selected || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    if (!event.repeat) key.current = `key ${++changes}`;
    const node = newest.current.nodes.find(({ id }) => id === placing.selected);
    if (!node) return;
    const problem = refusal(handle, newest.current, node, placing);
    if (problem) return placing.explain(problem);
    if (!begin(handle, node.id, at)) return;
    const now = drag.current!;
    drag.current = null;
    now.name = key.current;
    const long = event.shiftKey ? 0.05 : 0.01;
    const ratio = RATIO[format];
    const [right, down] = step as Point;
    /** Up and right mean more. */
    const more = (right || -down) * long;
    const { origin, arrows } = now.handles;
    const away = ([x, y]: Point, by: number): Point => {
      const [dx, dy] = [(x - origin[0]) * ratio, y - origin[1]];
      const length = Math.hypot(dx, dy) || 1;
      return [x + (dx / length / ratio) * by, y + (dy / length) * by];
    };
    if (handle === "move") now.to = [at[0] + right * long, at[1] + down * long];
    else if (handle === "corner" || handle === "width" || handle === "height") now.to = away(at, more);
    else if (handle === "turn") {
      const start = node.rotation ?? [0, 0, 0];
      const by = (event.shiftKey ? 15 : 1) * (right || -down);
      const next =
        node.space === "2d"
          ? [start[0]!, start[1]!, start[2]! - by]
          : right
            ? [start[0]!, start[1]! + by, start[2]!]
            : [start[0]! - by, start[1]!, start[2]!];
      return explain(
        placing.doc.editScene((text) => setField(text, node.id, "rotation", next.map(inCircle)), now.name),
      );
    } else {
      const { way, seen } = arrows.find(({ axis }) => axis === handle)!;
      // An axis that is hardly seen still moves by a step that can be noticed.
      const by = more * Math.max(seen, 0.2);
      now.to = [at[0] + (way[0] / ratio) * by, at[1] + way[1] * by];
    }
    explain(now.apply(now));
  }

  return { busy, press, move, end, grab, onKey };
}
const inCircle = (degrees: number) => (((degrees % 360) + 540) % 360) - 180;

type Control = ReturnType<typeof usePlacing>;

/** The frame and the handles around the selected object. They are part of the page, never of a video. */
export function PlacingHandles({
  node,
  scene,
  format,
  where,
  handles: { origin, corners, arrows },
  height,
  control,
  readOnly,
  isOnlyHere,
}: {
  node: SceneNode;
  scene: Scene;
  format: Format;
  /** The name of the picture, for screen readers. */
  where: string;
  handles: Handles;
  /** Of the picture, in pixels. */
  height: number;
  control: Control;
  readOnly: boolean;
  /** Only this format changes, so only what a format can have for itself has handles. */
  isOnlyHere: boolean;
}) {
  const ratio = RATIO[format];
  const isFlat = node.space === "2d";
  const middle = (a: Point, b: Point): Point => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const at = ([x, y]: Point, [right, down]: Point = [0, 0]) => ({
    left: `calc(${x * 100}% + ${right}px)`,
    top: `calc(${y * 100}% + ${down}px)`,
  });
  const handle = (
    kind: Handle,
    label: string,
    point: Point,
    style: object,
    className = "",
    isExtra = false,
  ) => (
    <button
      key={`${kind} ${className}`}
      type="button"
      className={`scene-handle ${className}`}
      data-handle={kind}
      data-node={node.id}
      data-busy={control.busy === kind || undefined}
      aria-label={`${label} ${node.id}, ${where}`}
      // The other corners do the same, so the keyboard needs only one.
      {...(isExtra ? { tabIndex: -1, "aria-hidden": true } : {})}
      style={style}
      onPointerDown={(event) => control.grab(kind, event)}
      onKeyDown={(event) => control.onKey(kind, point, event)}
    />
  );
  const size: Size | null =
    isOnlyHere && node.type !== "light" ? { field: "scale", value: [1] } : sizeOf(scene, node);
  const [topLeft, topRight, bottomRight, bottomLeft] = corners ?? [];
  /** The way up from an object, in pixels. */
  const up = ((): Point => {
    if (!isFlat || !topLeft || !bottomLeft) return [0, -1];
    const [x, y] = [(topLeft[0] - bottomLeft[0]) * ratio, topLeft[1] - bottomLeft[1]];
    const length = Math.hypot(x, y);
    return length < 1e-6 ? [0, -1] : [x / length, y / length];
  })();
  // An object outside the picture can still be taken, at the nearest edge.
  const inside = ([x, y]: Point): Point => [
    Math.min(0.98, Math.max(0.02, x)),
    Math.min(0.98, Math.max(0.02, y)),
  ];
  const center = inside(origin);
  const line = (points: Point[]) => points.map(([x, y]) => `${x * 100},${y * 100}`).join(" ");
  const top = topLeft && topRight ? middle(topLeft, topRight) : null;
  return (
    <div className="scene-handles" role="group" aria-label={`Handles of ${node.id}, ${where}`}>
      {corners ? (
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={line(corners)} vectorEffect="non-scaling-stroke" />
        </svg>
      ) : null}
      {readOnly ? null : (
        <>
          {handle("move", "Move", origin, at(center), "is-move")}
          {arrows.map(({ axis, way, seen }) => {
            // At the edge of the picture, an arrow points the other way. It is dragged in the same way.
            const longest = Math.min(62, height / 5);
            const reach = 22 + Math.max(0, longest - 22) * seen;
            const isInside = (by: number) => {
              const [x, y] = [center[0] + (way[0] * by) / height / ratio, center[1] + (way[1] * by) / height];
              return x > 0.02 && x < 0.98 && y > 0.02 && y < 0.98;
            };
            const long = isInside(reach) || !isInside(-reach) ? reach : -reach;
            const tip: Point = [way[0] * long, way[1] * long];
            return (
              <span key={axis}>
                <span
                  className="scene-axis"
                  data-axis={axis}
                  style={{ ...at(center), width: Math.abs(long), rotate: `${Math.atan2(tip[1], tip[0])}rad` }}
                />
                {handle(axis, `Move along ${axis}:`, origin, at(center, tip), "is-axis")}
              </span>
            );
          })}
          {size && corners
            ? corners.map((corner, i) =>
                handle("corner", "Resize", corner, at(corner), `is-corner corner-${i}`, i !== 2),
              )
            : null}
          {size?.field === "size" && isFlat && topRight && bottomRight && bottomLeft ? (
            <>
              {handle(
                "width",
                "Width of",
                middle(topRight, bottomRight),
                at(middle(topRight, bottomRight)),
                "is-side",
              )}
              {handle(
                "height",
                "Height of",
                middle(bottomRight, bottomLeft),
                at(middle(bottomRight, bottomLeft)),
                "is-side",
              )}
            </>
          ) : null}
          {top && node.type !== "light" && !isOnlyHere
            ? handle("turn", "Turn", top, at(inside(top), [up[0] * 24, up[1] * 24]), "is-turn")
            : null}
        </>
      )}
    </div>
  );
}

import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import type { Format, Scene } from "@flipbook-md/motion/browser";
import { NumberField } from "../song/fields";
import { type Camera, cameraIn, filmed, FOV, otherOf, setCamera, shareCamera, type Tool } from "./camera";
import type { ProjectDocument } from "./document";
import { FORMAT_NAMES } from "./ObjectList";
import type { Objects } from "./objects";

const TOOLS: readonly (readonly [Tool, string])[] = [
  ["turn", "Turn"],
  ["move", "Move"],
  ["zoom", "Zoom"],
];
let changes = 0;

/** US-91: lies over a picture while its camera is changed there, with the pointer or the arrow keys. */
export function CameraTool({
  doc,
  scene,
  format,
  tool,
  explain,
}: {
  doc: ProjectDocument;
  scene: Scene;
  format: Format;
  tool: Tool;
  explain: (problem: { text: string } | null) => void;
}) {
  const drag = useRef<{ camera: Camera; name: string; from: [number, number]; to: [number, number] } | null>(
    null,
  );
  const waiting = useRef<number | null>(null);
  const key = useRef("");
  const [isBusy, setIsBusy] = useState(false);
  useEffect(() => () => cancelAnimationFrame(waiting.current ?? 0), []);

  const change = (camera: Camera, x: number, y: number, name: string) => {
    const refused = doc.editScene(
      (text, scene) => setCamera(text, scene, format, filmed(camera, tool, x, y)),
      name,
    );
    explain(refused ? { text: refused } : null);
  };
  const apply = () => {
    waiting.current = null;
    const now = drag.current;
    if (now) change(now.camera, now.to[0] - now.from[0], now.to[1] - now.from[1], now.name);
  };
  const pointOf = (event: PointerEvent): [number, number] => {
    const { height } = event.currentTarget.getBoundingClientRect();
    return [event.clientX / height, event.clientY / height];
  };
  function end(event: PointerEvent) {
    event.stopPropagation();
    if (waiting.current) {
      cancelAnimationFrame(waiting.current);
      apply();
    }
    drag.current = null;
    setIsBusy(false);
  }
  function onKey(event: KeyboardEvent) {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!step || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    if (!event.repeat) key.current = `camera key ${++changes}`;
    const long = event.shiftKey ? 0.1 : 0.02;
    change(cameraIn(scene, format).camera, step[0]! * long, step[1]! * long, key.current);
  }
  const name = TOOLS.find(([id]) => id === tool)![1];
  return (
    <button
      type="button"
      className="camera-tool"
      data-busy={isBusy || undefined}
      aria-label={`${name} the camera of ${FORMAT_NAMES[format]}. Drag, or use the arrow keys.`}
      onPointerDown={(event) => {
        event.stopPropagation();
        if (event.button !== 0) return;
        const at = pointOf(event);
        drag.current = {
          camera: cameraIn(scene, format).camera,
          name: `camera ${++changes}`,
          from: at,
          to: at,
        };
        setIsBusy(true);
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        event.stopPropagation();
        if (!drag.current) return;
        drag.current.to = pointOf(event);
        waiting.current ??= requestAnimationFrame(apply);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={onKey}
    />
  );
}

/** The camera of the chosen format, with every value. */
export function CameraPanel({
  doc,
  scene,
  objects: { scope, setScope, tool, setTool },
}: {
  doc: ProjectDocument;
  scene: Scene;
  objects: Objects;
}) {
  const [refused, setRefused] = useState<string | null>(null);
  if (scope === "both") {
    return (
      <fieldset className="song-settings camera-panel">
        <legend>Camera</legend>
        <small className="hint is-wide">
          Each format has its own view of what is in 3D. Which one do you want to change?
        </small>
        {(["9x16", "16x9"] as const).map((format) => (
          <button key={format} type="button" onClick={() => setScope(format)}>
            Only {FORMAT_NAMES[format]}
          </button>
        ))}
      </fieldset>
    );
  }
  const other = otherOf(scope);
  const { camera, from } = cameraIn(scene, scope);
  const hasOther = scene.framing[other]?.camera !== undefined;
  const isUsed = scene.nodes.some(({ space, type }) => space === "3d" && type !== "light");
  const set = (next: Partial<Camera>, drag?: string) =>
    doc.editScene(
      (text, scene) => setCamera(text, scene, scope, { ...cameraIn(scene, scope).camera, ...next }),
      drag,
    );
  const point = (field: "position" | "lookAt", title: string) =>
    ["x", "y", "z"].map((axis, i) => (
      <NumberField
        key={field + axis}
        label={`${title} ${axis}`}
        value={camera[field][i]!}
        onChange={(value) => set({ [field]: camera[field].map((old, at) => (at === i ? value : old)) })}
      />
    ));
  return (
    <fieldset className="song-settings camera-panel" data-testid="camera-panel">
      <legend>Camera of {FORMAT_NAMES[scope]}</legend>
      <small className="hint is-wide" data-testid="camera-from">
        {from === scope
          ? `${FORMAT_NAMES[scope]} has a camera of its own.`
          : from
            ? `${FORMAT_NAMES[scope]} has no camera of its own. It uses the one of ${FORMAT_NAMES[from]}. A change here gives it one.`
            : `${FORMAT_NAMES[scope]} has no camera of its own. It uses the default one. A change here gives it one.`}
        {isUsed ? "" : " The camera shows only what is in 3D, and this scene has nothing in 3D yet."}
      </small>
      <div className="camera-tools is-wide" role="group" aria-label="Change the camera in the picture">
        {TOOLS.map(([id, name]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tool === id}
            onClick={() => setTool(tool === id ? null : id)}
          >
            {name}
          </button>
        ))}
        {from === scope && hasOther ? (
          <button type="button" onClick={() => setRefused(doc.editScene((text) => shareCamera(text, scope)))}>
            Use the camera of {FORMAT_NAMES[other]}
          </button>
        ) : null}
      </div>
      {tool ? (
        <small className="hint is-wide">
          Drag in the picture of {FORMAT_NAMES[scope]}. Click {TOOLS.find(([id]) => id === tool)![1]} again
          when you are done.
        </small>
      ) : null}
      {point("position", "Camera")}
      {point("lookAt", "Looks at")}
      <NumberField
        label="Angle of view"
        unit="degrees"
        value={camera.fov}
        limit={{ min: 1, max: 170, why: "Use a number from 1 to 170." }}
        slider={{ ...FOV, step: 1 }}
        onChange={(fov, drag) => set({ fov }, drag)}
      />
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
    </fieldset>
  );
}

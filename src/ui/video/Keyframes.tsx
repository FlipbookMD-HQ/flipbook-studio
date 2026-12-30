import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import type { Animation, Scene } from "@flipbook-md/motion/browser";
import { ChoiceField, NumberField } from "../song/fields";
import type { Player } from "../song/player";
import { EASES } from "./AnimationPanel";
import {
  animationsFor,
  easeKey,
  freeTime,
  GOAL_NAMES,
  type Key,
  keyAt,
  moveKey,
  nearestBeat,
  type Property,
  removeKey,
  roundTime,
  setKey,
  valueOfKeys,
} from "./animations";
import type { NewTempo, ProjectDocument } from "./document";
import { nodeOf } from "./placement";
import { ValueFields } from "./ValueFields";

const precise = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${(Math.floor((seconds % 60) * 100 + 1e-6) / 100).toFixed(2).padStart(5, "0")}`;

/** The marker. It follows every picture while the song plays. */
function useMarker(player: Player) {
  const [marker, setMarker] = useState({ time: player.position, isPlaying: player.state !== "stopped" });
  useEffect(() => {
    let frame = 0;
    const show = () => {
      cancelAnimationFrame(frame);
      setMarker({ time: player.position, isPlaying: player.state !== "stopped" });
      if (player.state === "playing") frame = requestAnimationFrame(show);
    };
    const stop = player.subscribe(show);
    show();
    return () => {
      cancelAnimationFrame(frame);
      stop();
    };
  }, [player]);
  return marker;
}

type Keyed = Extract<Animation, { source: "keys" }>;
interface Lane {
  index: number;
  property: Property;
  keys: readonly Key[];
}
const isKeyed = (animation: Animation): animation is Keyed => animation.source === "keys";
/** Changes with one name are one step for Undo. */
let steps = 0;
/** More lines than this would only be grey. */
const MOST_LINES = 160;

/** US-68: the keyframes of the selected object, on the time of the scene. */
export function Keyframes({
  doc,
  scene,
  id,
  player,
  beats,
  beatsPerBar,
  readOnly,
}: {
  doc: ProjectDocument;
  scene: Scene;
  id: string;
  player: Player;
  /** Seconds. Empty without music. */
  beats: readonly number[];
  beatsPerBar: number;
  readOnly: boolean;
}) {
  const lanes = animationsFor(scene, id).flatMap(({ index, animation }): Lane[] =>
    isKeyed(animation) ? [{ index, property: animation.property as Property, keys: animation.keys }] : [],
  );
  if (!lanes.length) return null;
  return <Lanes {...{ doc, scene, id, player, beats, beatsPerBar, readOnly, lanes }} />;
}

function Lanes({
  doc,
  scene,
  id,
  player,
  beats,
  beatsPerBar,
  readOnly,
  lanes,
}: Parameters<typeof Keyframes>[0] & { lanes: readonly Lane[] }) {
  const { time: at, isPlaying } = useMarker(player);
  const now = Math.min(at, scene.duration);
  const [snaps, setSnaps] = useState(true);
  const [chosen, setChosen] = useState<Property | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [dragged, setDragged] = useState(false);
  const drag = useRef<{ lane: Lane; i: number; name: string; from: number; hasMoved: boolean } | null>(null);
  const key = useRef("");
  const lane = lanes.find(({ property }) => property === chosen) ?? lanes[0]!;
  const doesSnap = snaps && beats.length > 0;

  const inScene = beats.filter((beat) => beat <= scene.duration);
  const lines = inScene.length > MOST_LINES ? inScene.filter((_, i) => i % (beatsPerBar * 4) === 0) : inScene;
  const percent = (time: number) => `${(100 * Math.min(time, scene.duration)) / scene.duration}%`;
  const timeOf = (event: PointerEvent) => {
    const { left, width } = (event.target as Element).closest(".key-lane")!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - left) / width)) * scene.duration;
  };

  /** Moves a keyframe, and the marker with it, so that its picture is seen. */
  function moveTo({ index, keys }: Lane, i: number, wanted: number, name: string) {
    const time = freeTime(keys, i, wanted, scene);
    setRefused(doc.editScene((text, scene) => moveKey(text, scene, index, i, time), name));
    if (!isPlaying) player.seek(time);
  }
  function onMove(event: PointerEvent) {
    const held = drag.current;
    if (!held) return;
    event.stopPropagation();
    if (!held.hasMoved && Math.abs(event.clientX - held.from) < 3) return;
    held.hasMoved = true;
    setDragged(true);
    const time = timeOf(event);
    // The lane as it was at the start: only this keyframe moves.
    moveTo(held.lane, held.i, doesSnap ? nearestBeat(beats, time) : time, held.name);
  }
  function onKey(event: KeyboardEvent, lane: Lane, i: number) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      return setRefused(doc.editScene((text) => removeKey(text, lane.index, i)));
    }
    const way = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!way) return;
    event.preventDefault();
    if (!event.repeat) key.current = `keyframe key ${++steps}`;
    const { time } = lane.keys[i]!;
    const next = way > 0 ? beats.find((b) => b > time + 0.005) : beats.findLast((b) => b < time - 0.005);
    const step = event.shiftKey ? 1 / scene.fps : 0.1;
    moveTo(lane, i, doesSnap && !event.shiftKey ? (next ?? time) : time + way * step, key.current);
  }

  const here = keyAt(lane.keys, now, scene.fps);
  const held = lane.keys[here];
  const { space } = nodeOf(scene, id);
  const name = GOAL_NAMES[lane.property];
  return (
    <section className="keyframes" aria-label={`Keyframes of ${id}`} data-testid="keyframes">
      <div className="keyframes-bar">
        <h2>Keyframes of {id}</h2>
        {beats.length ? (
          <label className="choice">
            <input type="checkbox" checked={snaps} onChange={(event) => setSnaps(event.target.checked)} />{" "}
            Snap to the beat
          </label>
        ) : null}
      </div>
      {lanes.map((each) => (
        <div key={each.property} className="key-row">
          <button
            type="button"
            className="key-name"
            aria-pressed={each === lane}
            onClick={() => setChosen(each.property)}
          >
            {GOAL_NAMES[each.property]}
          </button>
          <div
            className="key-lane"
            data-testid={`lane-${each.property}`}
            data-dragged={dragged || undefined}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              setChosen(each.property);
              const time = timeOf(event);
              player.seek(doesSnap ? nearestBeat(inScene, time) : time);
            }}
          >
            {lines.map((beat) => (
              <span
                key={beat}
                className="key-beat"
                data-bar={beats.indexOf(beat) % beatsPerBar === 0 || undefined}
                style={{ left: percent(beat) }}
              />
            ))}
            <span className="key-marker" style={{ left: percent(now) }} />
            {each.keys.map(({ time }, i) => (
              <button
                key={i}
                type="button"
                className="key"
                disabled={readOnly}
                aria-label={`${GOAL_NAMES[each.property]}, keyframe ${i + 1} at ${precise(time)}`}
                aria-pressed={each === lane && i === here}
                style={{ left: percent(time) }}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  if (event.button !== 0) return;
                  setChosen(each.property);
                  drag.current = {
                    ...{ lane: each, i, from: event.clientX, hasMoved: false },
                    name: `keyframe ${++steps}`,
                  };
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={onMove}
                onPointerUp={() => {
                  drag.current = null;
                  setDragged(false);
                }}
                onPointerCancel={() => {
                  drag.current = null;
                  setDragged(false);
                }}
                onClick={() => {
                  setChosen(each.property);
                  const own = doc.getState().scene.scene?.animations[each.index];
                  const time = own && isKeyed(own) ? own.keys[i]?.time : undefined;
                  if (time !== undefined) player.seek(time);
                }}
                onKeyDown={(event) => onKey(event, each, i)}
              />
            ))}
          </div>
        </div>
      ))}
      {readOnly ? null : isPlaying ? (
        <p className="hint">Stop to change the values. Keyframes can also be moved while it plays.</p>
      ) : (
        <fieldset className="plain key-editor" data-testid="key-editor">
          <p className="hint">
            {held
              ? `The marker is on keyframe ${here + 1} of ${name}.`
              : `The marker is at ${precise(now)}, between keyframes. A new value here adds one.`}
          </p>
          <div className="node-fields">
            <ValueFields
              label={name}
              {...{ space }}
              property={lane.property}
              value={held?.value ?? valueOfKeys(lane.keys, now)}
              onChange={(value, drag) =>
                doc.editScene((text) => setKey(text, lane.index, now, value, scene.fps), drag)
              }
            />
            {held ? (
              <>
                <NumberField
                  label="Time"
                  unit="seconds"
                  value={held.time}
                  onChange={(wanted) => {
                    const time = freeTime(lane.keys, here, wanted, scene);
                    if (Math.abs(time - wanted) > 0.001)
                      return `There is no room at that time. The closest is ${time}.`;
                    const problem = doc.editScene((text, scene) =>
                      moveKey(text, scene, lane.index, here, time),
                    );
                    if (!problem) player.seek(time);
                    return problem;
                  }}
                />
                {here ? (
                  <ChoiceField
                    label="Way to it"
                    value={held.ease}
                    options={EASES}
                    onChange={(ease) =>
                      setRefused(doc.editScene((text) => easeKey(text, lane.index, here, ease)))
                    }
                  />
                ) : null}
                <button
                  type="button"
                  onClick={() => setRefused(doc.editScene((text) => removeKey(text, lane.index, here)))}
                >
                  Remove keyframe
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() =>
                  setRefused(
                    doc.editScene((text) =>
                      setKey(text, lane.index, roundTime(now), valueOfKeys(lane.keys, now), scene.fps),
                    ),
                  )
                }
              >
                Add keyframe here
              </button>
            )}
          </div>
        </fieldset>
      )}
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
    </section>
  );
}

/** After a change of the tempo, the keyframes stand beside other beats. */
export function TempoOffer({ doc, from, to }: NewTempo & { doc: ProjectDocument }) {
  const isSteady = from.length === 1 && to.length === 1;
  const [refused, setRefused] = useState<string | null>(null);
  return (
    <div className="scene-problem" role="status" data-testid="tempo-offer">
      {isSteady
        ? `The tempo changed from ${from[0]!.bpm} to ${to[0]!.bpm}.`
        : "The tempo of the song changed."}{" "}
      The keyframes of the scene kept their seconds, so some are on other beats now.{" "}
      <button type="button" onClick={() => setRefused(doc.moveKeysAlong())}>
        Move them with the beats
      </button>{" "}
      <button type="button" onClick={() => doc.keepKeys()}>
        Keep their seconds
      </button>
      {refused ? <p className="field-error">{refused}</p> : null}
    </div>
  );
}

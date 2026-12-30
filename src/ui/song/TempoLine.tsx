import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from "react";
import type { Score, TempoPoint } from "@flipbook-md/score/browser";
import { ChoiceField, NumberField } from "./fields";
import { placeOf } from "./Pattern";
import * as line from "./tempo";

/** The height of the line, in pixels. The styles use the same size. */
export const TEMPO = 72;
/** Free space above and below the line. */
const EDGE = 14;

/** Where a tempo is in the line, from its top. */
export const heightOf = (bpm: number, { low, high }: line.TempoRange): number =>
  EDGE + Math.min(1, Math.max(0, (high - bpm) / (high - low))) * (TEMPO - 2 * EDGE);

export const describePoint = (points: readonly TempoPoint[], i: number, beatsPerBar: number): string => {
  const { beat, bpm, curve } = points[i]!;
  const place = placeOf(beat, beatsPerBar).toLowerCase();
  return `Tempo ${i + 1} of ${points.length}: ${bpm} beats per minute, ${curve === "linear" ? "reached little by little at" : "from"} ${place}`;
};

/** Changes with one name are one step for Undo. */
let steps = 0;

/** What the tempo line does to the song. Each returns why it cannot, or null. */
export interface TempoEdits {
  set: (i: number, change: Partial<TempoPoint>, step?: string) => string | null;
  remove: (i: number) => string | null;
  refuse: (why: string) => void;
}

/** US-83: the points of the tempo line. The line itself is drawn with the bars. */
export function TempoPoints({
  score,
  chosen,
  last,
  range,
  size,
  readOnly,
  edits,
  beatOf,
  onChoose,
  onHold,
}: {
  score: Score;
  chosen: number | null;
  last: number;
  range: line.TempoRange;
  /** Pixels for a beat. */
  size: number;
  readOnly: boolean;
  edits: TempoEdits;
  beatOf: (event: { clientX: number }) => number;
  onChoose: (i: number) => void;
  /** During a drag the sizes stay, so that a point stays under the mouse. */
  onHold: (held: boolean) => void;
}) {
  const { tempo, beatsPerBar } = score;
  const drag = useRef<{
    i: number;
    name: string;
    points: readonly TempoPoint[];
    last: number;
    x: number;
    y: number;
    beat: number;
    /** A drag changes the place or the tempo, never both by accident. */
    way: "beat" | "bpm" | null;
  } | null>(null);
  const keyStep = useRef("");
  const group = useRef<HTMLDivElement>(null);
  /** The point that gets the keyboard, after the one that had it was removed. */
  const next = useRef<number | null>(null);
  useEffect(() => {
    if (next.current === null) return;
    group.current?.querySelectorAll<HTMLElement>(".tempo-point")[next.current]?.focus();
    next.current = null;
  }, [tempo]);

  function grab(event: PointerEvent<HTMLButtonElement>, i: number) {
    if (event.button !== 0) return;
    onChoose(i);
    if (readOnly) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      ...{ i, last, points: tempo, name: `tempo ${++steps}`, way: null },
      ...{ x: event.clientX, y: event.clientY, beat: beatOf(event) },
    };
    onHold(true);
  }
  function pull(event: PointerEvent) {
    const held = drag.current;
    if (!held) return;
    const [right, up] = [event.clientX - held.x, held.y - event.clientY];
    if (!held.way) {
      if (Math.max(Math.abs(right), Math.abs(up)) < 4) return;
      held.way = Math.abs(right) > Math.abs(up) ? "beat" : "bpm";
      if (held.way === "beat" && held.i === 0) edits.refuse(line.FIRST_STAYS);
    }
    const { i, points } = held;
    const start = points[i]!;
    if (held.way === "beat") {
      const beat = line.placeFor(points, i, start.beat + beatOf(event) - held.beat, held.last);
      if (beat !== tempo[i]?.beat) edits.set(i, { beat }, held.name);
      return;
    }
    const wanted = Math.round(start.bpm + (up * (range.high - range.low)) / (TEMPO - 2 * EDGE));
    const bpm = Math.max(line.SLOWEST, Math.min(line.FASTEST, wanted));
    if (bpm !== tempo[i]?.bpm) edits.set(i, { bpm }, held.name);
    if (bpm !== wanted) edits.refuse(line.TEMPO_LIMIT);
  }
  function drop() {
    drag.current = null;
    onHold(false);
  }

  function onKeyDown(event: KeyboardEvent, i: number) {
    if (readOnly || event.ctrlKey || event.metaKey || event.altKey) return;
    const { beat, bpm } = tempo[i]!;
    const across = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    const up = { ArrowDown: -1, ArrowUp: 1 }[event.key];
    const removes = event.key === "Delete" || event.key === "Backspace";
    if (!across && !up && !removes) return;
    event.preventDefault();
    onChoose(i);
    // A held key is one step.
    if (!event.repeat) keyStep.current = `tempo key ${++steps}`;
    if (removes) {
      if (!edits.remove(i)) next.current = i - 1;
    } else if (across) {
      if (i === 0) return edits.refuse(line.FIRST_STAYS);
      const wanted =
        (across < 0 ? Math.ceil(beat) : Math.floor(beat)) + across * (event.shiftKey ? beatsPerBar : 1);
      edits.set(i, { beat: line.placeFor(tempo, i, wanted, last) }, keyStep.current);
    } else {
      const wanted = bpm + up! * (event.shiftKey ? 10 : 1);
      if (wanted < line.SLOWEST || wanted > line.FASTEST) return edits.refuse(line.TEMPO_LIMIT);
      edits.set(i, { bpm: wanted }, keyStep.current);
    }
  }

  return (
    <div ref={group} role="group" aria-label="Tempo line">
      {tempo.map((point, i) => (
        <button
          key={i}
          type="button"
          className="tempo-point"
          data-testid="tempo-point"
          aria-label={describePoint(tempo, i, beatsPerBar)}
          aria-pressed={i === chosen}
          style={{ left: Math.max(8, point.beat * size), top: heightOf(point.bpm, range) }}
          onPointerDown={(event) => grab(event, i)}
          onPointerMove={pull}
          onPointerUp={drop}
          onPointerCancel={drop}
          onClick={() => onChoose(i)}
          onKeyDown={(event) => onKeyDown(event, i)}
        />
      ))}
    </div>
  );
}

/** The same changes with fields. */
export function TempoFields({
  score,
  index,
  edits,
  readOnly,
}: {
  score: Score;
  index: number;
  edits: TempoEdits;
  readOnly: boolean;
}) {
  const { tempo, beatsPerBar } = score;
  const { beat, bpm, curve } = tempo[index]!;
  const [before, after] = [tempo[index - 1], tempo[index + 1]];
  return (
    <fieldset className="song-settings" disabled={readOnly} data-testid="tempo-fields">
      <legend>
        Tempo {index + 1} of {tempo.length}
      </legend>
      <NumberField
        key={`speed ${index}`}
        label="Beats per minute"
        value={bpm}
        slider={{ min: line.SLOWEST, max: line.FASTEST }}
        limit={{ min: line.SLOWEST, max: line.FASTEST, why: line.TEMPO_LIMIT }}
        onChange={(bpm, drag) => edits.set(index, { bpm }, drag)}
      />
      {before ? (
        <>
          <NumberField
            key={`place ${index}`}
            label="On beat"
            hint={placeOf(beat, beatsPerBar)}
            value={beat + 1}
            onChange={(wanted) => {
              if (wanted - 1 <= before.beat || (after && wanted - 1 >= after.beat))
                return `Use a beat after ${before.beat + 1}${after ? ` and before ${after.beat + 1}` : ""}, where the other tempos are.`;
              return edits.set(index, { beat: wanted - 1 });
            }}
          />
          <ChoiceField
            label="Change"
            value={curve}
            options={[
              ["step", "At once"],
              ["linear", "Little by little"],
            ]}
            hint={
              curve === "linear"
                ? `From ${before.bpm} at ${placeOf(before.beat, beatsPerBar).toLowerCase()}.`
                : undefined
            }
            onChange={(curve) => edits.set(index, { curve })}
          />
          <div className="field">
            <span>Tempo change</span>
            <div className="timeline-actions">
              <button type="button" onClick={() => edits.remove(index)}>
                Remove tempo change
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="field">
          <span>On beat</span>
          <p>1</p>
          <small className="hint">{line.FIRST_STAYS}</small>
        </div>
      )}
    </fieldset>
  );
}

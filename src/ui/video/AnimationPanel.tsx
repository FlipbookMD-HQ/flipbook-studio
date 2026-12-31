import { useState } from "react";
import type { Animation, Ease, Scene, SceneNode, Track } from "@flipbook-md/motion/browser";
import { ChoiceField, NumberField } from "../song/fields";
import {
  animate,
  animationsFor,
  follow,
  type Goal,
  GOAL_NAMES,
  goalOf,
  goalsOf,
  type Property,
  removeAnimation,
  setInAnimation,
  type Source,
  sourcesFor,
  type Start,
  type Taken,
  takenBy,
  type Way,
} from "./animations";
import type { ProjectDocument } from "./document";
import type { Objects } from "./objects";
import { nodeOf } from "./placement";
import { ValueFields } from "./ValueFields";

const SOURCE_NAMES: Record<Source, string> = {
  beat: "The beat",
  note: "The notes of a part",
  energy: "How loud it is",
  keys: "Keyframes",
};
export const EASES: readonly (readonly [Ease, string])[] = [
  ["linear", "Even"],
  ["in", "Slow start"],
  ["out", "Slow end"],
  ["in-out", "Slow start and end"],
];
const ALL = "";

interface Props {
  doc: ProjectDocument;
  scene: Scene;
  id: string;
  objects: Objects;
  track: Track | null;
  clips: readonly string[];
  /** Where the marker is. */
  timeNow: () => number;
}

/** US-68: what moves the selected object, and what it follows. */
export function Animations({ doc, scene, id, objects, track, clips, timeNow }: Props) {
  const node = nodeOf(scene, id);
  const own = animationsFor(scene, id);
  const goals = goalsOf(node, clips).filter((goal) => sourcesFor(goal, track).length);
  const [wantedGoal, setGoal] = useState<Goal>("scale");
  const [wantedSource, setSource] = useState<Source>("beat");
  const goal = goals.includes(wantedGoal) ? wantedGoal : goals[0]!;
  const sources = sourcesFor(goal, track);
  const source = sources.includes(wantedSource) ? wantedSource : sources[0]!;
  const [taken, setTaken] = useState<(Taken & { goal: Goal; source: Source }) | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const start = (): Start => ({ track, clips, time: Math.min(timeNow(), scene.duration) });

  function add(goal: Goal, source: Source, way: Way = "new") {
    setTaken(null);
    let animated = id;
    const problem = doc.editScene((text, scene) => {
      const made = animate(text, scene, id, goal, source, start(), way);
      animated = made.id;
      return made.text;
    });
    setRefused(problem);
    if (problem) return;
    // Who makes keyframes wants a drag to change them.
    if (goal === "position" && source === "keys") objects.setDragsKeys(true);
    if (animated !== id) objects.select(animated);
  }
  function ask() {
    setRefused(null);
    const taken = takenBy(doc.getState().texts.scene, scene, id, goal);
    if (taken) setTaken({ ...taken, goal, source });
    else add(goal, source);
  }

  return (
    <section className="animations" aria-label={`Animations of ${id}`} data-testid="animations">
      <h3>Animations</h3>
      {track ? null : (
        <small className="hint">Without a song, there is no music to follow. Keyframes still work.</small>
      )}
      <div className="animation-add" role="group" aria-label="Add an animation">
        <ChoiceField
          label="Animate"
          value={goal}
          options={goals.map((goal) => [goal, GOAL_NAMES[goal]] as const)}
          onChange={(goal) => {
            setGoal(goal);
            setTaken(null);
          }}
        />
        <ChoiceField
          label="With"
          value={source}
          options={sources.map((source) => [source, SOURCE_NAMES[source]] as const)}
          onChange={(source) => {
            setSource(source);
            setTaken(null);
          }}
        />
        <button type="button" onClick={ask}>
          Add animation
        </button>
      </div>
      {taken ? (
        <div className="animation-taken" role="alert" data-testid="animation-taken">
          <p>
            {taken.why}
            {taken.noGroup ? ` ${taken.noGroup}` : ""}
          </p>
          <button type="button" onClick={() => add(taken.goal, taken.source, taken.instead)}>
            {taken.instead === "replace" ? "Replace it" : "Use the shared place in both"}
          </button>
          {taken.noGroup ? null : (
            <button type="button" onClick={() => add(taken.goal, taken.source, "group")}>
              {taken.instead === "replace"
                ? "Keep it, and animate a group around it"
                : "Keep the places, with a group"}
            </button>
          )}
          <button type="button" onClick={() => setTaken(null)}>
            Cancel
          </button>
        </div>
      ) : null}
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
      {own.map(({ index, animation }) => (
        <AnimationCard
          key={index}
          {...{ doc, node, animation, index, track, clips }}
          onFollow={(source) =>
            setRefused(doc.editScene((text, scene) => follow(text, scene, index, source, start())))
          }
        />
      ))}
    </section>
  );
}

function AnimationCard({
  doc,
  node,
  animation,
  index,
  track,
  clips,
  onFollow,
}: {
  doc: ProjectDocument;
  node: SceneNode;
  animation: Animation;
  index: number;
  track: Track | null;
  clips: readonly string[];
  onFollow: (source: Source) => void;
}) {
  const goal = goalOf(animation);
  const set = (field: string, value: Parameters<typeof setInAnimation>[3], drag?: string) =>
    doc.editScene((text) => setInAnimation(text, index, field, value), drag);
  const possible = sourcesFor(goal, track);
  const sources = possible.includes(animation.source) ? possible : [animation.source, ...possible];
  const values = (field: "from" | "to", label: string) =>
    "from" in animation ? (
      <ValueFields
        label={label}
        property={goal as Property}
        space={node.space}
        value={animation[field]}
        onChange={(value, drag) => set(field, value, drag)}
      />
    ) : null;
  const parts = animation.source === "note" ? track?.notes : track?.energy;
  const part = "part" in animation ? animation.part : undefined;
  const others: readonly (readonly [string, string])[] = (parts ?? []).map((id) => [id, id]);
  const event = animation.source === "note" ? "note" : "beat";
  // US-66: they have a loudness, but no notes.
  const recorded = track?.energy.filter((id) => !track.notes.includes(id)) ?? [];
  return (
    <fieldset className="animation-card" data-testid="animation">
      <legend>{GOAL_NAMES[goal]}</legend>
      <div className="node-fields">
        <ChoiceField
          label="Follows"
          value={animation.source}
          options={sources.map((source) => [source, SOURCE_NAMES[source]] as const)}
          onChange={onFollow}
        />
        {animation.source === "note" || animation.source === "energy" ? (
          <ChoiceField
            label="Part"
            value={part ?? ALL}
            options={[
              animation.source === "note" ? [ALL, "All parts"] : ["mix", "The whole song"],
              ...others,
              // A part without notes at this moment, for example.
              ...(part && part !== "mix" && !parts?.includes(part) ? [[part, part] as const] : []),
            ]}
            onChange={(part) => set("part", part || undefined)}
          />
        ) : null}
        {animation.source === "note" && recorded.length ? (
          <small className="hint">
            {recorded.join(", ")} {recorded.length === 1 ? "is a recording" : "are recordings"} without notes.
            To follow {recorded.length === 1 ? "it" : "them"}, choose {SOURCE_NAMES.energy.toLowerCase()}.
          </small>
        ) : null}
        {"clip" in animation ? (
          <ChoiceField
            label="Movement"
            hint="If two start at the same time, the last one in the list plays."
            value={animation.clip}
            options={(clips.includes(animation.clip) ? clips : [animation.clip, ...clips]).map(
              (clip) => [clip, clip] as const,
            )}
            onChange={(clip) => set("clip", clip)}
          />
        ) : null}
        {animation.source === "beat" ? (
          <>
            <NumberField
              label="Every"
              unit={animation.every === 1 ? "beat" : "beats"}
              value={animation.every}
              limit={{ min: 1, why: "Use 1 or more." }}
              onChange={(every) => (Number.isInteger(every) ? set("every", every) : "Use a whole number.")}
            />
            <NumberField
              label="First beat"
              hint="1 is the start of the song."
              value={animation.offset + 1}
              limit={{ min: 1, why: "Use 1 or more." }}
              onChange={(first) =>
                Number.isInteger(first) ? set("offset", first - 1) : "Use a whole number."
              }
            />
          </>
        ) : null}
        {animation.source === "energy" ? (
          <>
            {values("from", "When it is silent")}
            {values("to", "When it is loud")}
          </>
        ) : (
          <>
            {values("from", `On the ${event}`)}
            {values("to", "Then back to")}
          </>
        )}
        {"length" in animation ? (
          <>
            <NumberField
              label="Length"
              unit="seconds"
              value={animation.length}
              limit={{ min: 0.001, max: 300, why: "Use a number above 0, up to 300." }}
              slider={{ min: 0, max: 4, step: 0.01, square: true }}
              onChange={(length, drag) => set("length", length, drag)}
            />
            <ChoiceField
              label="Curve"
              value={animation.ease}
              options={EASES}
              onChange={(ease) => set("ease", ease)}
            />
          </>
        ) : null}
        {animation.source === "keys" ? (
          <p className="hint is-wide">
            {animation.keys.length === 1 ? "One keyframe" : `${animation.keys.length} keyframes`}, on the
            timeline under the picture.
          </p>
        ) : null}
        <button type="button" onClick={() => doc.editScene((text) => removeAnimation(text, index))}>
          Remove animation
        </button>
      </div>
    </fieldset>
  );
}

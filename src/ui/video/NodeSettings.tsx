import { type ReactNode, useId, useRef, useState } from "react";
import type { Scene, SceneNode } from "@flipbook-md/motion/browser";
import type { VideoFile } from "../../shared/api";
import { videoFileUrl } from "../api";
import { ChoiceField, NumberField, TextField } from "../song/fields";
import { ratioOf } from "./add-file";
import type { ProjectDocument } from "./document";
import { DEFAULT_TEXT_SIZE } from "./handles";
import { FORMAT_NAMES, KINDS } from "./ObjectList";
import {
  changeGroup,
  clearField,
  listNodes,
  moveBy,
  positionsOf,
  renameNode,
  setField,
  withInside,
} from "./nodes";
import type { Objects } from "./objects";
import { FORMATS, isAnimated, tidy } from "./placement";

/** A color. Every time its window opens is one step for Undo. */
let picks = 0;
export function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string, drag: string) => void;
}) {
  const pick = useRef("");
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="color"
        value={value}
        onFocus={() => (pick.current = `color ${++picks}`)}
        onClick={() => (pick.current = `color ${++picks}`)}
        onChange={(event) => onChange(event.target.value, pick.current)}
      />
    </label>
  );
}

const MOST_LETTERS = 500;
let writings = 0;
/** Text with lines. The picture follows while it is typed, and all of it is one step for Undo. */
function TextArea({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string, drag: string) => string | null;
}) {
  const id = useId();
  const writing = useRef("");
  const [refused, setRefused] = useState<{ draft: string; why: string } | null>(null);
  return (
    <div className="field is-wide">
      <label htmlFor={id}>Text</label>
      <textarea
        id={id}
        rows={2}
        value={refused?.draft ?? value}
        aria-invalid={Boolean(refused)}
        aria-describedby={refused ? `${id}-note` : undefined}
        onFocus={() => (writing.current = `text ${++writings}`)}
        onBlur={() => setRefused(null)}
        onChange={({ target: { value: draft } }) => {
          const why = !draft.trim()
            ? "A text needs at least one letter. The picture keeps the last one."
            : [...draft].length > MOST_LETTERS
              ? `A text can have at most ${MOST_LETTERS} letters.`
              : onChange(draft, writing.current);
          setRefused(why ? { draft, why } : null);
        }}
      />
      {refused ? (
        <small id={`${id}-note`} className="field-error" role="alert">
          {refused.why}
        </small>
      ) : null}
    </div>
  );
}

const AXES = ["x", "y", "z"] as const;
const POSITIVE = { min: 0.001, why: "Use a number above 0." };
const NOT_NEGATIVE = { min: 0, why: "Use 0 or more." };
/** Settings are gone from the file when they say what is true anyway. */
const NONE = "";

/** US-90: everything that the scene file can say about one object. */
export function NodeSettings({
  doc,
  video,
  text,
  scene,
  node,
  files,
  objects,
  movement,
  onFile,
}: {
  doc: ProjectDocument;
  video: string;
  text: string;
  scene: Scene;
  node: SceneNode;
  files: readonly VideoFile[];
  objects: Objects;
  /** Said when an animation decides the position. */
  movement: ReactNode;
  /** Asks for another file for this object. */
  onFile: () => void;
}) {
  const { id, type, space } = node;
  const isFlat = space === "2d";
  const set = (field: string, value: string | number | boolean | number[], drag?: string) =>
    doc.editScene((text) => setField(text, id, field, value), drag);
  const clear = (field: string) => doc.editScene((text) => clearField(text, id, field));
  const animated = (property: string) => isAnimated(scene, id, property);
  /** A value that an animation decides has no effect here. */
  const still = (property: string, label: string, field: ReactNode) =>
    animated(property) ? (
      <div className="field" key={label}>
        <span>{label}</span>
        <small className="hint">An animation decides this.</small>
      </div>
    ) : (
      field
    );

  const { own, layouts } = positionsOf(scene, id);
  const elsewhere = FORMATS.flatMap((format) => {
    const position = layouts[format];
    return position ? [`${FORMAT_NAMES[format]}: ${position.map(tidy).join(", ")}`] : [];
  });
  const rotation = node.rotation ?? [0, 0, 0];
  const nodes = listNodes(text);
  const inside = withInside(nodes, id).map((other) => other.id);
  const groups = nodes.filter(
    (other) => other.type === "group" && other.space === space && !inside.includes(other.id),
  );
  const size = node.size ?? (isFlat ? [1, 1] : [1, 1, 1]);
  const clips = files.find(({ src, type }) => src === node.src && type === "character")?.clips ?? [];
  const [refused, setRefused] = useState<string | null>(null);
  const names = ["Width", "Height", "Depth"];
  const sizes = size.map((value, i) => (
    <NumberField
      key={names[i]}
      label={names[i]!}
      value={value}
      limit={POSITIVE}
      onChange={(next) =>
        set(
          "size",
          size.map((old, at) => (at === i ? next : old)),
        )
      }
    />
  ));
  const color = still(
    "color",
    "Color",
    <ColorField
      label="Color"
      value={node.color ?? "#ffffff"}
      onChange={(value, drag) => set("color", value, drag)}
    />,
  );

  return (
    <div className="node-settings" data-testid="node-settings">
      <h3>
        {id} <span className="muted">{KINDS[type]}</span>
      </h3>
      <div className="node-fields">
        {type === "text" ? (
          <>
            <TextArea value={node.text ?? ""} onChange={(value, drag) => set("text", value, drag)} />
            <NumberField
              label="Letter size"
              value={node.textSize ?? DEFAULT_TEXT_SIZE}
              limit={POSITIVE}
              slider={{ min: 0.02, max: 1, step: 0.01, square: true }}
              onChange={(value, drag) => set("textSize", value, drag)}
            />
            <ChoiceField
              label="Lines"
              value={node.align ?? "center"}
              options={[
                ["left", "Start on the left"],
                ["center", "In the middle"],
                ["right", "End on the right"],
              ]}
              onChange={(value) => setRefused(set("align", value))}
            />
            {color}
          </>
        ) : null}
        {type === "shape" ? (
          <>
            <ChoiceField
              label="Shape"
              value={node.shape!}
              options={
                isFlat
                  ? [
                      ["rect", "Rectangle"],
                      ["circle", "Circle"],
                    ]
                  : [
                      ["box", "Box"],
                      ["sphere", "Ball"],
                      ["plane", "Flat panel"],
                    ]
              }
              onChange={(value) => setRefused(set("shape", value))}
            />
            {color}
            {node.shape === "plane" ? sizes.slice(0, 2) : sizes}
          </>
        ) : null}
        {type === "image" || type === "character" ? (
          <div className="field is-wide">
            <span>File</span>
            <span className="node-file">
              <span>{node.src}</span>
              <button type="button" onClick={onFile}>
                Choose another file
              </button>
            </span>
          </div>
        ) : null}
        {type === "image" ? (
          node.size ? (
            sizes
          ) : (
            <div className="field is-wide">
              <span>Size</span>
              <button
                type="button"
                onClick={() => {
                  const version = files.find(({ src }) => src === node.src)?.version;
                  ratioOf(videoFileUrl(video, node.src!, version)).then(
                    (ratio) => setRefused(set("size", [Math.max(0.001, tidy(ratio)), 1])),
                    () => setRefused("The picture could not be loaded."),
                  );
                }}
              >
                Set width and height
              </button>
            </div>
          )
        ) : null}
        {type === "character" ? (
          <ChoiceField
            label="Movement"
            hint="It repeats while no animation plays another one."
            value={node.idle ?? NONE}
            options={[[NONE, "Stand still"], ...clips.map((clip) => [clip, clip] as const)]}
            onChange={(value) => setRefused(value === NONE ? clear("idle") : set("idle", value))}
          />
        ) : null}
        {type === "light" ? (
          <>
            <ChoiceField
              label="Light"
              hint="Without any light of its own, a scene gets a sun and a sky."
              value={node.kind!}
              options={[
                ["point", "Lamp, from one point"],
                ["directional", "Sun, from one side"],
                ["ambient", "Sky, from everywhere"],
              ]}
              onChange={(value) => setRefused(set("kind", value))}
            />
            {still(
              "intensity",
              "Strength",
              <NumberField
                label="Strength"
                value={node.intensity ?? 1}
                limit={NOT_NEGATIVE}
                slider={{ min: 0, max: 40, step: 0.1, square: true }}
                onChange={(value, drag) => set("intensity", value, drag)}
              />,
            )}
            {color}
          </>
        ) : null}
        {node.kind === "ambient"
          ? null
          : still(
              "position",
              "Position",
              AXES.slice(0, own.length).map((axis, i) => (
                <NumberField
                  key={axis}
                  label={isFlat ? ["Across", "Up"][i]! : ["Across (x)", "Up (y)", "Near (z)"][i]!}
                  value={own[i]!}
                  onChange={(value) =>
                    doc.editScene((text, scene) =>
                      moveBy(
                        text,
                        id,
                        positionsOf(scene, id),
                        own.map((old, at) => (at === i ? value - old : 0)),
                      ),
                    )
                  }
                />
              )),
            )}
        {animated("position") ? <div className="field is-wide">{movement}</div> : null}
        {elsewhere.length && !animated("position") ? (
          <small className="hint is-wide">
            It has its own place in {elsewhere.join(" and ")}. A change here moves it there by the same
            distance.
          </small>
        ) : null}
        {type === "light"
          ? null
          : still(
              "rotation",
              "Turn",
              (isFlat ? [2] : [0, 1, 2]).map((i) => (
                <NumberField
                  key={i}
                  label={isFlat ? "Turn" : `Turn around ${AXES[i]}`}
                  unit="degrees"
                  value={rotation[i]!}
                  onChange={(value) =>
                    set(
                      "rotation",
                      rotation.map((old, at) => (at === i ? value : old)),
                    )
                  }
                />
              )),
            )}
        {type === "light" ? null : (
          <>
            {still(
              "scale",
              "Scale",
              <NumberField
                label="Scale"
                value={node.scale ?? 1}
                limit={NOT_NEGATIVE}
                slider={{ min: 0, max: 4, step: 0.01, square: true }}
                onChange={(value, drag) => set("scale", value, drag)}
              />,
            )}
            {still(
              "opacity",
              "Visibility",
              <NumberField
                label="Visibility"
                value={node.opacity ?? 1}
                limit={{ min: 0, max: 1, why: "Use a number from 0 to 1." }}
                slider={{ min: 0, max: 1, step: 0.01 }}
                onChange={(value, drag) => set("opacity", value, drag)}
              />,
            )}
          </>
        )}
        <TextField
          label="Name"
          value={id}
          onChange={(name) => {
            const refused = doc.editScene((text) => renameNode(text, id, name));
            if (!refused) objects.select(name);
            return refused;
          }}
        />
        {groups.length ? (
          <ChoiceField
            label="In group"
            value={node.parent ?? NONE}
            options={[[NONE, "None"], ...groups.map((group) => [group.id, group.id] as const)]}
            onChange={(value) =>
              setRefused(doc.editScene((text, scene) => changeGroup(text, scene, id, value || undefined)))
            }
          />
        ) : null}
      </div>
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
    </div>
  );
}

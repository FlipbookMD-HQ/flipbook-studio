import type { ReactNode } from "react";
import type { Format, Scene, SceneNode } from "@flipbook-md/motion/browser";
import { NumberField } from "../song/fields";
import type { ProjectDocument } from "./document";
import { shareLayout, moveIn, scaleIn, setVisibleIn } from "./nodes";
import { FORMAT_NAMES } from "./ObjectList";
import { FORMATS, isAnimated, positionIn } from "./placement";

/** What an object has for itself in one format, in words. */
const DIFFERS = { position: "place", scale: "size", visible: "visibility" } as const;
export function differencesIn(scene: Scene, id: string, format: Format): string[] {
  const layout = scene.framing[format]?.nodes[id] ?? {};
  return (Object.keys(DIFFERS) as (keyof typeof DIFFERS)[]).flatMap((field) =>
    layout[field] === undefined ? [] : [DIFFERS[field]],
  );
}

/** US-91: says where an object differs, with the way back to the shared values. */
export function Differences({ doc, scene, id }: { doc: ProjectDocument; scene: Scene; id: string }) {
  return FORMATS.map((format) => {
    const own = differencesIn(scene, id, format);
    if (!own.length) return null;
    const name = FORMAT_NAMES[format];
    return (
      <p key={format} className="format-differs is-wide" data-testid={`differs-${format}`}>
        In {name}, it has its own {own.join(own.length === 2 ? " and " : ", ")}.{" "}
        <button type="button" onClick={() => doc.editScene((text) => shareLayout(text, id, format))}>
          Use the shared values in {name}
        </button>
      </p>
    );
  });
}

/** The settings that one format can have for itself. */
export function FormatSettings({
  doc,
  scene,
  node,
  format,
  movement,
}: {
  doc: ProjectDocument;
  scene: Scene;
  node: SceneNode;
  format: Format;
  movement: ReactNode;
}) {
  const { id } = node;
  const name = FORMAT_NAMES[format];
  const layout = scene.framing[format]?.nodes[id];
  const position = positionIn(scene, node, format);
  const isVisible = layout?.visible ?? node.visible ?? true;
  return (
    <>
      <small className="hint is-wide">
        Only {name} changes now. Everything else about {id} is the same in both formats. Choose “Both formats”
        to change it.
      </small>
      {node.kind === "ambient" ? null : isAnimated(scene, id, "position") ? (
        <div className="field is-wide">
          <span>Position</span>
          <small className="hint">An animated position is the same in both formats.</small>
          {movement}
        </div>
      ) : (
        position.map((value, i) => (
          <NumberField
            key={i}
            label={node.space === "2d" ? ["Across", "Up"][i]! : ["Across (x)", "Up (y)", "Near (z)"][i]!}
            value={value}
            onChange={(next) =>
              doc.editScene((text) =>
                moveIn(
                  text,
                  id,
                  format,
                  position.map((old, at) => (at === i ? next : old)),
                ),
              )
            }
          />
        ))
      )}
      {node.type === "light" ? null : (
        <NumberField
          label={`Size in ${name}`}
          hint="1 is the shared size."
          value={layout?.scale ?? 1}
          limit={{ min: 0, why: "Use 0 or more." }}
          slider={{ min: 0, max: 4, step: 0.01, square: true }}
          onChange={(value, drag) => doc.editScene((text) => scaleIn(text, id, format, value), drag)}
        />
      )}
      <label className="choice">
        <input
          type="checkbox"
          checked={isVisible}
          onChange={() => doc.editScene((text) => setVisibleIn(text, id, format, !isVisible))}
        />{" "}
        Show in {name}
      </label>
    </>
  );
}

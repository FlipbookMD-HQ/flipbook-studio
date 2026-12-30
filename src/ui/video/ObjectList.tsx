import { type KeyboardEvent, useEffect, useRef } from "react";
import type { Format, Scene, SceneNode } from "@flipbook-md/motion/browser";
import type { Listed } from "./nodes";
import type { Objects } from "./objects";
import { FORMATS } from "./placement";

export const KINDS: Record<SceneNode["type"], string> = {
  character: "Character",
  image: "Picture",
  text: "Text",
  shape: "Shape",
  light: "Light",
  group: "Group",
};
export const FORMAT_NAMES: Record<Format, string> = { "9x16": "9:16", "16x9": "16:9" };

/** The formats that show an object. A hidden group is told on the group. */
export const shownIn = (scene: Scene, { id, visible }: Listed): Format[] =>
  FORMATS.filter((format) => scene.framing[format]?.nodes[id]?.visible ?? visible ?? true);

/** The objects of one group or of the whole scene, the front one first, with how deep they are. */
function rowsOf(
  nodes: readonly Listed[],
  space: Listed["space"],
  parent?: string,
  depth = 0,
): [Listed, number][] {
  return nodes
    .filter((node) => node.space === space && node.parent === parent)
    .reverse()
    .flatMap((node) => [[node, depth], ...rowsOf(nodes, space, node.id, depth + 1)]);
}

/** US-90: every object of the scene. It does with the keyboard what a click in the picture does. */
export function ObjectList({
  scene,
  objects: { nodes, selected, select, remove, scope, outside },
  readOnly,
  onShow,
  onReorder,
}: {
  scene: Scene;
  objects: Objects;
  readOnly: boolean;
  onShow: (id: string, isVisible: boolean) => void;
  onReorder: (id: string, way: "front" | "back") => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  function onKey(event: KeyboardEvent, id: string) {
    const way = { ArrowUp: -1, ArrowDown: 1 }[event.key];
    if (way && event.altKey && !readOnly) {
      event.preventDefault();
      return onReorder(id, way < 0 ? "front" : "back");
    }
    if (way) {
      event.preventDefault();
      const rows = [...list.current!.querySelectorAll<HTMLElement>(".object-name")];
      const next = rows[rows.indexOf(event.currentTarget as HTMLElement) + way];
      next?.focus();
      return next?.click();
    }
    if ((event.key === "Delete" || event.key === "Backspace") && !readOnly) {
      event.preventDefault();
      remove(id);
    }
  }

  const parts = [
    { space: "2d", title: "Flat, in front" },
    { space: "3d", title: "3D, behind" },
  ] as const;
  return (
    <div ref={list} className="object-list" data-testid="scene-objects">
      {nodes.length ? null : <p className="muted">This scene is empty. Add something to it.</p>}
      {parts.map(({ space, title }) => {
        const rows = rowsOf(nodes, space);
        if (!rows.length) return null;
        return (
          <section key={space} aria-label={title}>
            <h3>{title}</h3>
            <ul>
              {rows.map(([node, depth]) => {
                const shown = shownIn(scene, node);
                const isShown = scope === "both" ? shown.length > 0 : shown.includes(scope);
                const where = scope === "both" ? "" : ` in ${FORMAT_NAMES[scope]}`;
                const names = (formats: readonly Format[]) =>
                  formats.map((format) => FORMAT_NAMES[format]).join(" and ");
                const own = FORMATS.filter((format) => scene.framing[format]?.nodes[node.id]);
                const gone = FORMATS.filter((format) => outside[format]?.includes(node.id));
                const isBroken = !scene.nodes.some(({ id }) => id === node.id);
                return (
                  <li
                    key={node.id}
                    style={{ paddingLeft: depth * 16 }}
                    data-hidden={!shown.length || undefined}
                  >
                    <button
                      type="button"
                      className="object-name"
                      aria-pressed={selected === node.id}
                      onClick={() => select(node.id)}
                      onKeyDown={(event) => onKey(event, node.id)}
                    >
                      <strong>{node.id}</strong>
                      <span className="muted">
                        {KINDS[node.type]}
                        {isBroken
                          ? ", its file cannot be used"
                          : !shown.length
                            ? ", hidden"
                            : shown.length === 1
                              ? `, only in ${FORMAT_NAMES[shown[0]!]}`
                              : ""}
                        {own.length ? `, differs in ${names(own)}` : ""}
                        {gone.length ? `, outside ${names(gone)}` : ""}
                      </span>
                    </button>
                    {readOnly || isBroken ? null : (
                      <button
                        type="button"
                        className="object-show"
                        aria-label={`${isShown ? "Hide" : "Show"} ${node.id}${where}`}
                        onClick={() => onShow(node.id, !isShown)}
                      >
                        {isShown ? "Hide" : "Show"}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** A group does not go alone, so the page says what goes with it. */
export function RemoveGroup({ objects: { asking, setAsking, removeNow } }: { objects: Objects }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (asking && !dialog.current!.open) dialog.current!.showModal();
  }, [asking]);
  if (!asking) return null;
  // The group may come after what is in it.
  const inside = asking.filter(({ parent }) => asking.some(({ id }) => id === parent));
  const group = asking.find((node) => !inside.includes(node))!;
  const names = inside.map(({ id }) => id);
  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby="remove-group-title"
      onClose={() => setAsking(null)}
    >
      <h2 id="remove-group-title">Remove {group.id} and everything in it?</h2>
      <p>
        {names.length === 1 ? `${names[0]} goes with it.` : `These go with it: ${names.join(", ")}.`} You can
        undo it. To keep an object, take it out of the group first.
      </p>
      <div className="song-choice">
        <button type="button" className="primary" onClick={() => removeNow(group.id)}>
          Remove {asking.length} objects
        </button>
        <button type="button" onClick={() => setAsking(null)}>
          Keep them
        </button>
      </div>
    </dialog>
  );
}

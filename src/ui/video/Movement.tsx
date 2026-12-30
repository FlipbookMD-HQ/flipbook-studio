import type { Scene } from "@flipbook-md/motion/browser";
import type { ProjectDocument } from "./document";
import { groupNode } from "./nodes";
import type { Objects } from "./objects";
import { isKeyed } from "./placement";

/**
 * An animation decides where an object is, so dragging it would do nothing. A group around it can be
 * moved. In 2D, a position on the frame is measured in another way inside a group, which would change
 * the movement. There, the whole movement can be moved instead.
 */
export function Movement({
  doc,
  scene,
  id,
  objects: { scope, movesWhole, setMovesWhole, dragsKeys, setDragsKeys, select, explain },
}: {
  doc: ProjectDocument;
  scene: Scene;
  id: string;
  objects: Objects;
}) {
  const node = scene.nodes.find((node) => node.id === id);
  if (!node) return null;
  if (movesWhole === id) return <>Drag {id} to move its whole movement. How it moves stays the same.</>;
  const isOnFrame = node.space === "2d" && !node.parent;
  // A group can have a place of its own in one format. A movement on the frame cannot.
  if (isOnFrame && scope !== "both")
    return <>An animation decides where {id} is, so it has the same place in both formats.</>;
  const inGroup = () => {
    let group = "";
    const problem = doc.editScene((text, scene) => {
      const made = groupNode(text, scene, id);
      group = made.id;
      return made.text;
    });
    if (problem) return explain({ text: problem });
    select(group);
  };
  const hasKeys = isKeyed(scene, id, "position");
  return (
    <>
      {hasKeys && dragsKeys && scope === "both" ? (
        <>Drag {id} to change its keyframe at the marker, or to add one there. </>
      ) : (
        <>An animation decides where {id} is. </>
      )}
      {hasKeys && !dragsKeys && scope === "both" ? (
        <>
          <button
            type="button"
            onClick={() => {
              explain(null);
              setDragsKeys(true);
            }}
          >
            Change the keyframe at the marker
          </button>{" "}
        </>
      ) : null}
      {isOnFrame ? (
        <button
          type="button"
          onClick={() => {
            explain(null);
            setMovesWhole(id);
          }}
        >
          Move the whole movement
        </button>
      ) : (
        <button type="button" onClick={inGroup}>
          Put it in a group and move the group
        </button>
      )}
    </>
  );
}

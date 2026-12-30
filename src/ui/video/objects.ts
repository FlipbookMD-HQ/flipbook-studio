import { useCallback, useMemo, useState } from "react";
import type { Format } from "@flipbook-md/motion/browser";
import type { Tool } from "./camera";
import type { ProjectDocument } from "./document";
import { listNodes, type Listed, removeNode, withInside } from "./nodes";
import type { Problem } from "./ScenePlacing";
import type { Fit } from "./ScenePreview";

/** US-90: the selected object, which the list and the picture share. */
export function useObjects(doc: ProjectDocument, text: string, isValid: boolean) {
  const nodes = useMemo(() => (isValid ? listNodes(text) : []), [text, isValid]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [movesWhole, setMovesWhole] = useState<string | null>(null);
  const [problem, explain] = useState<Problem | null>(null);
  /** A group that is only removed after a question. */
  const [asking, setAsking] = useState<Listed[] | null>(null);
  const [fit, setFit] = useState<Fit | null>(null);
  /** US-91: the formats that a change of a place, a size or the visibility reaches. */
  const [scope, setScopeNow] = useState<Format | "both">("both");
  const [tool, setToolNow] = useState<Tool | null>(null);
  /** The objects that are not seen in a format at this moment. */
  const [outside, setOutside] = useState<Partial<Record<Format, readonly string[]>>>({});
  const setScope = useCallback((next: Format | "both") => {
    setScopeNow(next);
    setToolNow(null);
    setMovesWhole(null);
    explain(null);
  }, []);
  const setTool = useCallback((next: Tool | null) => {
    setToolNow(next);
    explain(null);
  }, []);
  const reportOutside = useCallback(
    (format: Format, ids: readonly string[]) =>
      setOutside((before) =>
        (before[format] ?? []).join() === ids.join() ? before : { ...before, [format]: ids },
      ),
    [],
  );
  /** US-68: whether a drag changes the keyframe at the marker. Chosen once, for every object. */
  const [dragsKeys, setDragsKeys] = useState(false);
  // Undo can take the selected object away, and Redo brings it back.
  const selected = nodes.some(({ id }) => id === chosen) ? chosen : null;

  const select = useCallback((id: string | null) => {
    setChosen(id);
    setMovesWhole(null);
    explain(null);
  }, []);
  const removeNow = useCallback(
    (id: string) => {
      const refused = doc.editScene((text) => removeNode(text, id));
      setAsking(null);
      explain(refused ? { text: refused } : null);
    },
    [doc],
  );
  const remove = useCallback(
    (id: string) => {
      const all = withInside(listNodes(doc.getState().texts.scene), id);
      if (all.length > 1) setAsking(all);
      else removeNow(id);
    },
    [doc, removeNow],
  );
  /** `name` is the step that added the character. */
  const fitNext = useCallback(
    (id: string, name: string) => setFit({ id, name, done: () => setFit(null) }),
    [],
  );
  return {
    ...{ nodes, selected, select, movesWhole, setMovesWhole, problem, explain },
    ...{ asking, setAsking, remove, removeNow, fit, fitNext },
    ...{ scope, setScope, tool, setTool, outside, reportOutside, dragsKeys, setDragsKeys },
  };
}
export type Objects = ReturnType<typeof useObjects>;

import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MergeView } from "@codemirror/merge";

const readOnly = (label: string) => [
  EditorView.editable.of(false),
  EditorState.readOnly.of(true),
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ "aria-label": label }),
];

/** A read-only side-by-side diff (CodeMirror merge view). */
export function DiffView({
  before,
  after,
  label,
  leftLabel = "Current",
  rightLabel = "Proposed",
}: {
  before: string;
  after: string;
  label: string;
  leftLabel?: string;
  rightLabel?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = new MergeView({
      parent: host.current!,
      a: { doc: before, extensions: readOnly(`${label}: ${leftLabel}`) },
      b: { doc: after, extensions: readOnly(`${label}: ${rightLabel}`) },
      collapseUnchanged: { margin: 3, minSize: 6 },
    });
    return () => view.destroy();
  }, [before, after, label, leftLabel, rightLabel]);
  return (
    <div className="diff" data-testid="diff">
      <div className="diff-heads" aria-hidden="true">
        <span>{leftLabel}</span>
        <span>{rightLabel}</span>
      </div>
      <div ref={host} />
    </div>
  );
}

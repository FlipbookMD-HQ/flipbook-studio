import { type ReactNode, type RefObject, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiRequestError } from "../api";
import type { ApiError } from "../../shared/api";
import { undoShortcut } from "../undo";
import type { Saver, SavingState } from "./saving";

export const asApiError = (error: Error): ApiError =>
  error instanceof ApiRequestError ? error.error : { code: "INTERNAL", message: error.message };

/** The server's answer to a failed request, or null when there was no answer. */
export function explain(error: unknown): ApiError | null {
  if (error instanceof ApiRequestError) return error.status > 501 ? null : error.error;
  // `fetch` throws this when nothing answers.
  return error instanceof TypeError ? null : asApiError(error as Error);
}

/** Calls back when what was just typed has reached the text. */
export type Settle = (then: () => void) => void;

/** Keeps the saver up to date, and listens to the keys for saving and undo. For songs and videos. */
export function useEditing<Text, Hash>({
  text,
  latest,
  saver,
  settleRef,
  readOnly,
  undo,
  redo,
}: {
  text: Text;
  latest: () => Text;
  saver: Saver<Text, Hash>;
  settleRef: RefObject<Settle | null>;
  readOnly: boolean;
  undo: () => void;
  redo: () => void;
}) {
  const queryClient = useQueryClient();
  const { saved } = saver.getState();
  useEffect(() => {
    if (!readOnly) saver.edit(text);
  }, [saver, readOnly, text]);
  useEffect(() => {
    saver.open();
    // The page may never come back, so do not wait for the usual second.
    const onHide = () => document.visibilityState === "hidden" && saver.flush();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      saver.close();
    };
  }, [saver]);
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ["workspace"] });
  }, [queryClient, saved]);
  useEffect(() => {
    if (readOnly) return;
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if (event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        // The field with the focus has already finished (see TextField), but its formula may still be
        // on its way to the engine and back.
        const save = () => {
          saver.edit(latest());
          if (!saver.isSaved(latest())) saver.save();
        };
        return settleRef.current ? settleRef.current(save) : save();
      }
      const step = undoShortcut(event);
      // A field keeps its own undo while something is being typed in it.
      if (!step || (event.target as Element).closest?.("[data-typing], textarea, [contenteditable]")) return;
      event.preventDefault();
      if (step === "undo") undo();
      else redo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saver, latest, settleRef, readOnly, undo, redo]);
}

/** Whether the work is saved, and the buttons for it. `children` are more buttons. */
export function EditingActions({
  state: { saving, away },
  dirty,
  readOnly,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onSave,
  children,
}: {
  state: SavingState<unknown, unknown>;
  dirty: boolean;
  readOnly: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  children?: ReactNode;
}) {
  return (
    <>
      <span className="muted" role="status" data-testid="save-state">
        {readOnly
          ? "Read-only"
          : away && dirty
            ? "Not saved. Studio is not answering; trying again…"
            : saving
              ? "Saving…"
              : dirty
                ? "Not saved"
                : "Saved"}
      </span>
      {readOnly ? null : (
        <>
          <button type="button" disabled={!canUndo} onClick={onUndo}>
            Undo
          </button>
          <button type="button" disabled={!canRedo} onClick={onRedo}>
            Redo
          </button>
          <button type="button" className="primary" disabled={!dirty || saving} onClick={onSave}>
            Save
          </button>
          {children}
        </>
      )}
    </>
  );
}

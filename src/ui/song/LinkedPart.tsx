import { useEffect, useRef, useState } from "react";

/** US-86: what the scenes of a project do with one part. */
export interface PartUses {
  /** Animations of the open scene, in words. */
  animations: string[];
  /** Files of other scenes that use it. Studio does not change them. */
  otherScenes: string[];
  /** Files of other scenes that cannot be read, so nobody knows. */
  unread: string[];
  /** The open scene has no mistake, so it can be changed. */
  canChange: boolean;
}
export interface PartLinks {
  /** Null when no scene uses the part. */
  usesOf(id: string): PartUses | null;
  /** Both change the song and the open scene as one step, and return why they cannot, or null. */
  rename(id: string, to: string): string | null;
  remove(id: string): string | null;
}

export interface LinkedChange {
  id: string;
  /** The new name, or null to remove the part. */
  to: string | null;
  uses: PartUses;
}

/** Asks before a change of the song that a scene would notice. */
export function LinkedPart({
  change: { id, to, uses },
  onBoth,
  onSong,
  onKeep,
}: {
  change: LinkedChange;
  /** Return why it cannot be done, or null. */
  onBoth: () => string | null;
  onSong: () => string | null;
  onKeep: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
  }, []);
  const { animations, otherScenes, unread, canChange } = uses;
  const follows = animations.length > 0;
  const both = follows && canChange;
  const why = !follows
    ? `This scene does not use ${id}, but another one does.`
    : !canChange
      ? "The scene has a mistake, so Studio cannot change it now. These animations would name a part that is gone:"
      : to === null
        ? "These animations follow it, and are removed with it. You can undo it."
        : `These animations follow it. They only go on working when they use the name ${to} too.`;
  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby="linked-part-title"
      data-testid="linked-part"
      onClose={onKeep}
    >
      <h2 id="linked-part-title">{to === null ? `Remove ${id}?` : `Rename ${id} to ${to}?`}</h2>
      <p>{why}</p>
      {follows ? (
        <ul>
          {animations.map((animation, i) => (
            <li key={i}>{animation}</li>
          ))}
        </ul>
      ) : null}
      {otherScenes.length ? (
        <p data-testid="linked-others">
          {follows ? "Other scenes use it too. " : ""}Studio does not change{" "}
          {otherScenes.length === 1 ? "this file" : "these files"}: {otherScenes.join(", ")}.
        </p>
      ) : null}
      {unread.length ? <p>Studio could not read {unread.join(", ")}, so look there yourself.</p> : null}
      {refused ? (
        <p className="field-error" role="alert">
          {refused}
        </p>
      ) : null}
      <div className="song-choice">
        {both ? (
          <button type="button" className="primary" onClick={() => setRefused(onBoth())}>
            {to === null ? "Remove the part and its animations" : "Rename it in the scene too"}
          </button>
        ) : null}
        {both && to === null ? null : (
          <button type="button" onClick={() => setRefused(onSong())}>
            {to === null
              ? follows
                ? "Remove it only from the song"
                : "Remove the part"
              : follows
                ? "Rename it only in the song"
                : "Rename the part"}
          </button>
        )}
        <button type="button" onClick={onKeep}>
          {to === null ? "Keep it" : "Cancel"}
        </button>
      </div>
    </dialog>
  );
}

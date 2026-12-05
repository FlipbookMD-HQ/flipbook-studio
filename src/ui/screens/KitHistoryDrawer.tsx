import { useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  VERSION_NOTE_MAX,
  type ApiError,
  type GitAuthor,
  type KitDoc,
  type KitHistoryState,
  type KitKind,
  type KitScope,
  type KitVersion,
} from "../../shared/api";
import {
  ApiRequestError,
  getKitUndoHistory,
  getKitVersionView,
  getKitVersions,
  initLibraryGit,
  putSettings,
  restoreKitVersion,
  saveKitVersion,
  undoKit,
} from "../api";
import { AuthorForm, GitErrorNotice } from "./HistoryPanel";

export const kitVersionsKey = (kind: KitKind, name: string) => ["kit-versions", kind, name] as const;
export const kitUndoKey = (kind: KitKind, name: string) => ["kit-undo", kind, name] as const;

export interface KitHistoryPreview {
  version: KitVersion;
  source: string;
  html: string;
}

export interface KitHistoryDrawerProps {
  kind: KitKind;
  name: string | null;
  scope: KitScope;
  creating?: boolean;
  deckId?: string;
  hasUnsavedEdits?: boolean;
  previewing?: KitHistoryPreview | null;
  onPreview?: (preview: KitHistoryPreview | null) => void;
  onCompare?: (initialFrom: string) => void;
  onRestored?: (kit: KitDoc) => void;
}

const asApiError = (error: unknown): ApiError =>
  error instanceof ApiRequestError
    ? error.error
    : { code: "INTERNAL", message: String((error as Error)?.message ?? error) };

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function saveBlockedReason(history: KitHistoryState, hasUnsavedEdits: boolean): string | null {
  if (hasUnsavedEdits) return "Save or discard your editor changes first.";
  if (history.state === "no-git" || history.state === "unsupported")
    return history.reason ?? "Version history isn't available.";
  if (history.state === "ready" && !history.dirty)
    return history.head ? `No changes since "${history.head.note}".` : "No changes to save.";
  return null;
}

export function KitPreviewBanner({
  previewing,
  onExit,
}: {
  previewing: KitHistoryPreview;
  onExit: () => void;
}) {
  return (
    <div className="notice kit-preview-banner" role="status" data-testid="kit-preview-banner">
      <span>
        Previewing version <code className="mono">{previewing.version.sha.slice(0, 7)}</code> —{" "}
        <strong>{previewing.version.note}</strong>
      </span>
      <button type="button" onClick={onExit} data-testid="kit-exit-preview">
        Exit preview
      </button>
    </div>
  );
}

/**
 * US-29: Kit version history drawer mounted in KitStageLayout's `historySlot`.
 */
export function KitHistoryDrawer({
  kind,
  name,
  scope,
  creating = false,
  deckId,
  hasUnsavedEdits = false,
  previewing = null,
  onPreview,
  onCompare,
  onRestored,
}: KitHistoryDrawerProps) {
  const [open, setOpen] = useState(false);
  const isLibraryKit = scope === "library" && !creating && Boolean(name);

  return (
    <div className="history-control kit-history-control">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        data-testid="kit-history-toggle"
      >
        {previewing ? "History (Previewing)" : "History"}
      </button>
      {open ? (
        <section
          className="history-panel kit-history-panel"
          aria-label="Kit version history"
          data-testid="kit-history-panel"
        >
          <div className="history-head">
            <h2>Version history</h2>
            <button type="button" className="link" onClick={() => setOpen(false)}>
              Close
            </button>
          </div>
          {creating ? (
            <p className="muted" data-testid="kit-history-state">
              Save this kit first to start saving versions.
            </p>
          ) : scope === "builtin" ? (
            <p className="muted" data-testid="kit-history-state">
              Built-in kits are read-only. Save as a copy in your library to version it.
            </p>
          ) : scope === "deck" ? (
            <p className="muted" data-testid="kit-history-state">
              Deck-local kit files are versioned with their deck.{" "}
              {deckId ? <Link to={`/decks/${encodeURIComponent(deckId)}`}>Open deck History</Link> : null}
            </p>
          ) : isLibraryKit && name ? (
            <LibraryKitHistoryBody
              kind={kind}
              name={name}
              hasUnsavedEdits={hasUnsavedEdits}
              previewing={previewing}
              onPreview={onPreview}
              onCompare={(sha) => {
                setOpen(false);
                onCompare?.(sha);
              }}
              onRestored={onRestored}
            />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function LibraryKitHistoryBody({
  kind,
  name,
  hasUnsavedEdits,
  previewing,
  onPreview,
  onCompare,
  onRestored,
}: {
  kind: KitKind;
  name: string;
  hasUnsavedEdits: boolean;
  previewing: KitHistoryPreview | null;
  onPreview?: (preview: KitHistoryPreview | null) => void;
  onCompare?: (initialFrom: string) => void;
  onRestored?: (kit: KitDoc) => void;
}) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [offeringInit, setOfferingInit] = useState(false);
  const [askingAuthor, setAskingAuthor] = useState(false);
  const [dirtyVersion, setDirtyVersion] = useState<KitVersion | null>(null);

  const versionsQuery = useInfiniteQuery({
    queryKey: kitVersionsKey(kind, name),
    queryFn: ({ pageParam }) => getKitVersions(kind, name, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });

  const undoQuery = useQuery({
    queryKey: kitUndoKey(kind, name),
    queryFn: () => getKitUndoHistory(kind, name),
  });

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: kitVersionsKey(kind, name) }),
      queryClient.invalidateQueries({ queryKey: kitUndoKey(kind, name) }),
    ]);
  };

  if (versionsQuery.isPending) return <p className="muted">Loading history…</p>;
  if (versionsQuery.isError) return <GitErrorNotice error={asApiError(versionsQuery.error)} />;

  const history = versionsQuery.data.pages[0]!.history;
  const versions = versionsQuery.data.pages.flatMap((page) => page.versions);
  const undo = undoQuery.data ?? { undo: null, redo: null };
  const blocked = saveBlockedReason(history, hasUnsavedEdits);

  const handleSave = async () => {
    if (history.state === "no-repo") {
      setOfferingInit(true);
      setError(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await saveKitVersion(kind, name, note.trim());
      setNote("");
      setAskingAuthor(false);
      await refresh();
    } catch (reason) {
      const apiErr = asApiError(reason);
      if (apiErr.code === "GIT_AUTHOR_MISSING") setAskingAuthor(true);
      else setError(apiErr);
    } finally {
      setBusy(false);
    }
  };

  const handleAuthorSubmit = async (author: GitAuthor) => {
    setBusy(true);
    setError(null);
    try {
      await putSettings({ git: { author } });
      await saveKitVersion(kind, name, note.trim());
      setNote("");
      setAskingAuthor(false);
      await refresh();
    } catch (reason) {
      setError(asApiError(reason));
    } finally {
      setBusy(false);
    }
  };

  const handleInit = async () => {
    setBusy(true);
    setError(null);
    try {
      await initLibraryGit();
      setOfferingInit(false);
      await refresh();
    } catch (reason) {
      setError(asApiError(reason));
    } finally {
      setBusy(false);
    }
  };

  const handlePreview = async (version: KitVersion) => {
    if (previewing?.version.sha === version.sha) {
      onPreview?.(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const view = await getKitVersionView(kind, name, version.sha);
      onPreview?.(view);
    } catch (reason) {
      setError(asApiError(reason));
    } finally {
      setBusy(false);
    }
  };

  const runRestore = async (version: KitVersion, expectHead: string, forceDiscard: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await restoreKitVersion(kind, name, version.sha, expectHead, forceDiscard);
      setDirtyVersion(null);
      onPreview?.(null);
      onRestored?.(res.kit);
      await refresh();
    } catch (reason) {
      const apiErr = asApiError(reason);
      if (apiErr.code === "KIT_DIRTY" && !forceDiscard) {
        setDirtyVersion(version);
      } else {
        setError(apiErr);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveFirstAndRestore = async () => {
    if (!dirtyVersion) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await saveKitVersion(kind, name, "");
      const res = await restoreKitVersion(kind, name, dirtyVersion.sha, saved.history.head!.sha, false);
      setDirtyVersion(null);
      onPreview?.(null);
      onRestored?.(res.kit);
      await refresh();
    } catch (reason) {
      const apiErr = asApiError(reason);
      if (apiErr.code === "GIT_AUTHOR_MISSING") {
        setDirtyVersion(null);
        setAskingAuthor(true);
      } else {
        setError(apiErr);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleUndoRedo = async (direction: "undo" | "redo") => {
    setBusy(true);
    setError(null);
    try {
      const res = await undoKit(kind, name, direction);
      onPreview?.(null);
      onRestored?.(res.kit);
      await refresh();
    } catch (reason) {
      setError(asApiError(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="kit-history-undo" role="group" aria-label="Kit restore undo">
        <button
          type="button"
          disabled={busy || hasUnsavedEdits || !undo.undo}
          title={undo.undo ?? "Nothing to undo"}
          onClick={() => void handleUndoRedo("undo")}
          data-testid="kit-history-undo"
        >
          Undo{undo.undo ? ` (${undo.undo})` : ""}
        </button>
        <button
          type="button"
          disabled={busy || hasUnsavedEdits || !undo.redo}
          title={undo.redo ?? "Nothing to redo"}
          onClick={() => void handleUndoRedo("redo")}
          data-testid="kit-history-redo"
        >
          Redo
        </button>
      </div>

      {history.state === "no-git" || history.state === "unsupported" ? (
        <p className="notice history-off" role="status" data-testid="kit-history-state">
          {history.reason}
        </p>
      ) : history.state === "no-repo" ? (
        <p className="muted" data-testid="kit-history-state">
          The library folder isn&apos;t in a git repository yet. Save version offers to set one up; nothing
          happens until you say yes.
        </p>
      ) : (
        <p className="muted history-repo" data-testid="kit-history-state">
          Versions are saved in <code data-testid="kit-history-repo-root">{history.repoRoot}</code>
        </p>
      )}

      {hasUnsavedEdits ? (
        <p className="notice" role="status" data-testid="kit-history-unsaved">
          Save or discard your editor changes first before saving a version, restoring, or undoing.
        </p>
      ) : null}

      <form
        className="history-save"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSave();
        }}
      >
        <input
          value={note}
          maxLength={VERSION_NOTE_MAX}
          placeholder="Optional note…"
          disabled={busy || hasUnsavedEdits || history.state === "no-git" || history.state === "unsupported"}
          onChange={(event) => setNote(event.target.value)}
          data-testid="kit-version-note"
        />
        <button
          type="submit"
          className="primary"
          disabled={busy || Boolean(blocked)}
          title={blocked ?? undefined}
          data-testid="kit-save-version"
        >
          Save version
        </button>
      </form>

      {offeringInit ? (
        <div
          className="history-offer"
          role="group"
          aria-label="Set up git in library"
          data-testid="kit-init-offer"
        >
          <p>
            To save versions of library kits, Studio can run <code>git init</code> in the library folder (no
            commit is made).
          </p>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void handleInit()}
            data-testid="kit-init-confirm"
          >
            Set up git in library
          </button>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => setOfferingInit(false)}
            data-testid="kit-init-cancel"
          >
            Not now
          </button>
        </div>
      ) : null}

      {askingAuthor ? (
        <AuthorForm
          busy={busy}
          error={error?.message ?? null}
          onSubmit={(author) => void handleAuthorSubmit(author)}
        />
      ) : null}

      {dirtyVersion ? (
        <div
          className="history-offer"
          role="alertdialog"
          aria-label="Uncommitted kit changes"
          data-testid="kit-dirty-dialog"
        >
          <p>
            This kit has uncommitted changes since its last version. Save them first or discard them before
            restoring <strong>{dirtyVersion.note}</strong>?
          </p>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void handleSaveFirstAndRestore()}
            data-testid="kit-dirty-save-first"
          >
            Save version first
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => history.head && void runRestore(dirtyVersion, history.head.sha, true)}
            data-testid="kit-dirty-discard"
          >
            Discard changes &amp; restore
          </button>
          <button
            type="button"
            className="link"
            disabled={busy}
            onClick={() => setDirtyVersion(null)}
            data-testid="kit-dirty-cancel"
          >
            Cancel
          </button>
        </div>
      ) : null}

      {error && !askingAuthor ? <GitErrorNotice error={error} /> : null}

      {history.state === "ready" ? (
        versions.length === 0 ? (
          <p className="muted" data-testid="kit-history-empty">
            No versions saved for this kit yet.
          </p>
        ) : (
          <ul className="history-timeline" data-testid="kit-history-timeline">
            {versions.map((v) => {
              const isPreviewing = previewing?.version.sha === v.sha;
              return (
                <li key={v.sha} data-testid="kit-version-item">
                  <div>
                    <span className="history-note">{v.note}</span>
                    <span className="history-meta">
                      {v.author} · {formatTime(v.time)} · <code className="mono">{v.sha.slice(0, 7)}</code>
                    </span>
                  </div>
                  <div className="kit-version-actions">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handlePreview(v)}
                      data-testid="kit-version-preview"
                    >
                      {isPreviewing ? "Exit preview" : "Preview"}
                    </button>
                    {onCompare ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onCompare(v.sha)}
                        data-testid="kit-version-compare"
                      >
                        Compare
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="history-restore"
                      disabled={busy || hasUnsavedEdits || !history.head}
                      onClick={() => history.head && void runRestore(v, history.head.sha, false)}
                      data-testid="kit-version-restore"
                    >
                      Restore
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )
      ) : null}

      {versionsQuery.hasNextPage ? (
        <button
          type="button"
          className="link"
          disabled={versionsQuery.isFetchingNextPage}
          onClick={() => void versionsQuery.fetchNextPage()}
        >
          {versionsQuery.isFetchingNextPage ? "Loading…" : "Load older versions"}
        </button>
      ) : null}
    </>
  );
}

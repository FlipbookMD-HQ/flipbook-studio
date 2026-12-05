import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ApiError,
  ComparedSlide,
  ComparedSlideSide,
  CompareSlideStatus,
  SlideRestoreResponse,
  Version,
  VersionRef,
} from "../../shared/api";
import {
  ApiRequestError,
  compareVersions,
  getLiveSlidePreview,
  getVersionPreview,
  restoreSlide,
} from "../api";
import { DECK_WRITTEN } from "../undo";
import { DiffView } from "./DiffView";
import { assetsKey } from "./ImagesPanel";
import { ErrorNotice } from "./Shell";
import { SINGLE_FILE_HELP } from "./VersionView";

// US-28: side-by-side deck version comparison stage & one-click slide restore.

const asApiError = (error: unknown): ApiError =>
  error instanceof ApiRequestError
    ? error.error
    : { code: "INTERNAL", message: String((error as Error)?.message ?? error) };

const STATUS_META: Record<CompareSlideStatus, { label: string; className: string }> = {
  same: { label: "same", className: "tag" },
  changed: { label: "changed", className: "tag accent" },
  added: { label: "added", className: "tag ok" },
  removed: { label: "removed", className: "tag danger" },
};

function refLabel(ref: VersionRef, version: Version | null, dirty = false): string {
  if (ref.kind === "now") return dirty ? "Now (unsaved changes)" : "Now (working deck)";
  return version ? `${version.note} (${ref.sha.slice(0, 7)})` : ref.sha.slice(0, 7);
}

function formatDirectives(directives: Record<string, string>): string {
  const entries = Object.entries(directives).sort(([a], [b]) => a.localeCompare(b));
  return entries.length ? entries.map(([k, v]) => `${k}: ${v}`).join(", ") : "(none)";
}

function CompareSidePreview({
  deckId,
  side,
  versionRef,
  label,
  emptyText,
  emptyTestId,
  iframeTestId,
  canRestore,
  restoreBlocked,
  restoring,
  onRestore,
  restoreTestId,
}: {
  deckId: string;
  side: ComparedSlideSide | null;
  versionRef: VersionRef;
  label: string;
  emptyText: string;
  emptyTestId: string;
  iframeTestId: string;
  canRestore: boolean;
  restoreBlocked: string | null;
  restoring: boolean;
  onRestore: () => void;
  restoreTestId: string;
}) {
  const sha = versionRef.kind === "version" ? versionRef.sha : null;
  const preview = useQuery({
    queryKey: ["compare-preview", deckId, sha ?? "now", side?.slideId ?? "none"],
    enabled: Boolean(side),
    queryFn: () => {
      if (!side) return Promise.resolve("");
      return sha ? getVersionPreview(deckId, sha, side.slideId) : getLiveSlidePreview(deckId, side.slideId);
    },
    staleTime: sha ? Infinity : 0,
  });

  return (
    <div className="compare-pane">
      <div className="compare-pane-head">
        <strong>{label}</strong>
        {canRestore && side ? (
          <button
            type="button"
            className="primary small"
            disabled={Boolean(restoreBlocked) || restoring}
            title={restoreBlocked ?? "Put this slide into the current deck as one undoable step"}
            data-testid={restoreTestId}
            onClick={onRestore}
          >
            {restoring ? "Restoring…" : "Restore into current deck"}
          </button>
        ) : null}
      </div>
      {!side ? (
        <div className="compare-empty-preview" data-testid={emptyTestId}>
          <p className="muted">{emptyText}</p>
        </div>
      ) : preview.isError ? (
        <div className="compare-empty-preview">
          <p className="muted">Preview unavailable: {asApiError(preview.error).message}</p>
        </div>
      ) : (
        <div className="compare-frame">
          <iframe
            title={`${label}: ${side.title || "Untitled"}`}
            sandbox=""
            srcDoc={preview.data ?? ""}
            tabIndex={-1}
            data-testid={iframeTestId}
          />
        </div>
      )}
    </div>
  );
}

function FieldDiffs({
  slide,
  leftLabel,
  rightLabel,
}: {
  slide: ComparedSlide;
  leftLabel: string;
  rightLabel: string;
}) {
  const l = slide.left?.draft ?? null;
  const r = slide.right?.draft ?? null;
  const fields: Array<{ label: string; before: string; after: string }> = [];

  if (slide.changedFields.includes("title") || (!l && r?.title) || (!r && l?.title)) {
    fields.push({ label: "Title", before: l?.title ?? "(none)", after: r?.title ?? "(none)" });
  }
  if (slide.changedFields.includes("template") || (!l && r?.template) || (!r && l?.template)) {
    fields.push({
      label: "Template",
      before: l?.template ?? "(default)",
      after: r?.template ?? "(default)",
    });
  }
  if (slide.changedFields.includes("type") || (!l && r?.type) || (!r && l?.type)) {
    fields.push({ label: "Type", before: l?.type ?? "(none)", after: r?.type ?? "(none)" });
  }
  if (slide.changedFields.includes("directives")) {
    fields.push({
      label: "Directives",
      before: l ? formatDirectives(l.directives) : "(none)",
      after: r ? formatDirectives(r.directives) : "(none)",
    });
  }
  if (slide.changedFields.includes("notes")) {
    fields.push({
      label: "Speaker notes",
      before: l?.notes || "(empty)",
      after: r?.notes || "(empty)",
    });
  }

  return (
    <div className="compare-diff-section" data-testid="compare-diff">
      {fields.length > 0 ? (
        <dl className="compare-field-diffs" data-testid="compare-field-diffs">
          {fields.map((f) => (
            <div key={f.label} className="compare-field-row">
              <dt>{f.label}</dt>
              <dd>
                <span className="compare-val-old" title={leftLabel}>
                  {f.before}
                </span>
                {" → "}
                <span className="compare-val-new" title={rightLabel}>
                  {f.after}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      <DiffView
        before={l?.markdown ?? ""}
        after={r?.markdown ?? ""}
        label="Markdown"
        leftLabel={leftLabel}
        rightLabel={rightLabel}
      />
    </div>
  );
}

export function VersionCompareStage({
  deckId,
  deckKind,
  versions,
  initialFrom,
  initialTo = "now",
  blocked,
  onClose,
  onRestored,
}: {
  deckId: string;
  deckKind: "folder" | "single";
  versions: Version[];
  initialFrom: string;
  initialTo?: string;
  blocked?: string | null;
  onClose: () => void;
  onRestored: (result: SlideRestoreResponse, title: string) => void;
}) {
  const queryClient = useQueryClient();
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [changedOnly, setChangedOnly] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<ApiError | null>(null);

  const comparison = useQuery({
    queryKey: ["deck-compare", deckId, from, to],
    queryFn: () => compareVersions(deckId, from, to),
    enabled: from !== to,
  });

  const data = comparison.data ?? null;
  const visibleSlides = data
    ? changedOnly
      ? data.slides.filter((s) => s.status !== "same")
      : data.slides
    : [];

  const activeSlide =
    (selectedKey ? visibleSlides.find((s) => s.key === selectedKey) : null) ??
    visibleSlides.find((s) => s.status !== "same") ??
    visibleSlides[0] ??
    null;

  const swap = () => {
    setFrom(to);
    setTo(from);
    setRestoreError(null);
  };

  const handleRestore = async (sha: string, side: ComparedSlideSide) => {
    if (blocked || restoring) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const result = await restoreSlide(deckId, sha, side.slideId);
      if (result.deck) queryClient.setQueryData(["deck", deckId], result.deck);
      else void queryClient.invalidateQueries({ queryKey: ["deck", deckId] });
      queryClient.setQueryData(["history", deckId], result.history);
      for (const queryKey of [
        ["versions", deckId],
        assetsKey(deckId),
        ["workspace"],
        ["deck-compare", deckId],
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
      window.dispatchEvent(new CustomEvent(DECK_WRITTEN, { detail: { deckId } }));
      onRestored(result, side.title);
    } catch (caught) {
      setRestoreError(asApiError(caught));
    } finally {
      setRestoring(false);
    }
  };

  const leftLabel = data ? refLabel(data.left.ref, data.left.version) : "Version A";
  const rightLabel = data ? refLabel(data.right.ref, data.right.version, data.right.dirty) : "Version B";

  return (
    <section className="compare-stage" aria-label="Compare deck versions" data-testid="compare-stage">
      <header className="compare-toolbar">
        <div className="compare-pickers">
          <label className="compare-select">
            <span className="muted">Left</span>
            <select
              aria-label="Left version"
              data-testid="compare-from"
              value={from}
              onChange={(event) => {
                setFrom(event.target.value);
                setRestoreError(null);
              }}
            >
              <option value="now">Now (working deck)</option>
              {versions.map((v) => (
                <option key={v.sha} value={v.sha}>
                  {v.note} ({v.sha.slice(0, 7)})
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="ghost small"
            data-testid="compare-swap"
            aria-label="Swap versions"
            onClick={swap}
          >
            ⇄ Swap
          </button>

          <label className="compare-select">
            <span className="muted">Right</span>
            <select
              aria-label="Right version"
              data-testid="compare-to"
              value={to}
              onChange={(event) => {
                setTo(event.target.value);
                setRestoreError(null);
              }}
            >
              <option value="now">Now (working deck)</option>
              {versions.map((v) => (
                <option key={v.sha} value={v.sha}>
                  {v.note} ({v.sha.slice(0, 7)})
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="compare-actions">
          <button
            type="button"
            className={changedOnly ? "ghost small active" : "ghost small"}
            aria-pressed={changedOnly}
            data-testid="compare-changed-only"
            onClick={() => setChangedOnly((v) => !v)}
          >
            Changed only
          </button>
          <button type="button" className="ghost small" data-testid="compare-close" onClick={onClose}>
            Back to editor
          </button>
        </div>
      </header>

      {data ? (
        <div className="compare-summary" data-testid="compare-summary">
          <span>{data.summary.changed} changed</span>
          <span>·</span>
          <span>{data.summary.added} added</span>
          <span>·</span>
          <span>{data.summary.removed} removed</span>
          <span>·</span>
          <span>{data.summary.same} unchanged</span>
          {blocked ? (
            <span className="compare-blocked-msg" data-testid="compare-restore-blocked">
              Restore disabled: {blocked}
            </span>
          ) : null}
        </div>
      ) : null}

      {deckKind === "single" ? (
        <p className="muted compare-single-note" data-testid="compare-single-file-help">
          {SINGLE_FILE_HELP}
        </p>
      ) : null}

      {from === to ? (
        <p className="notice" role="status" data-testid="compare-same-ref">
          Choose two different versions to compare.
        </p>
      ) : null}
      {comparison.isError ? <ErrorNotice error={asApiError(comparison.error)} /> : null}
      {restoreError ? <ErrorNotice error={restoreError} /> : null}
      {comparison.isLoading ? <p className="muted">Comparing versions…</p> : null}

      {data ? (
        <div className="compare-body">
          <aside className="compare-slide-list" aria-label="Compared slides">
            {visibleSlides.length === 0 ? (
              <div className="compare-identical" data-testid="compare-identical">
                <p className="muted">These two versions are identical.</p>
                <button type="button" className="link" onClick={() => setChangedOnly(false)}>
                  Show all unchanged slides
                </button>
              </div>
            ) : (
              <ol>
                {visibleSlides.map((slide) => {
                  const title = slide.right?.title || slide.left?.title || "Untitled";
                  const num = (slide.right?.index ?? slide.left?.index ?? 0) + 1;
                  const meta = STATUS_META[slide.status];
                  const isActive = activeSlide?.key === slide.key;
                  return (
                    <li key={slide.key}>
                      <button
                        type="button"
                        className={isActive ? "compare-slide-btn active" : "compare-slide-btn"}
                        data-testid="compare-slide-item"
                        data-key={slide.key}
                        data-status={slide.status}
                        onClick={() => setSelectedKey(slide.key)}
                      >
                        <span className="compare-slide-name">
                          {num}. {title}
                        </span>
                        <span className={meta.className} data-testid="compare-slide-status">
                          {meta.label}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
          </aside>

          <div className="compare-detail">
            {activeSlide ? (
              <>
                <div className="compare-previews" data-testid="compare-previews">
                  <CompareSidePreview
                    deckId={deckId}
                    side={activeSlide.left}
                    versionRef={data.left.ref}
                    label={leftLabel}
                    emptyText="Not in Left version (Added in Right)"
                    emptyTestId="compare-added-placeholder"
                    iframeTestId="compare-iframe-left"
                    canRestore={data.left.ref.kind === "version"}
                    restoreBlocked={blocked ?? null}
                    restoring={restoring}
                    restoreTestId="compare-restore-left"
                    onRestore={() => {
                      if (data.left.ref.kind === "version" && activeSlide.left) {
                        void handleRestore(data.left.ref.sha, activeSlide.left);
                      }
                    }}
                  />
                  <CompareSidePreview
                    deckId={deckId}
                    side={activeSlide.right}
                    versionRef={data.right.ref}
                    label={rightLabel}
                    emptyText="Not in Right version (Removed from Left)"
                    emptyTestId="compare-removed-placeholder"
                    iframeTestId="compare-iframe-right"
                    canRestore={data.right.ref.kind === "version"}
                    restoreBlocked={blocked ?? null}
                    restoring={restoring}
                    restoreTestId="compare-restore-right"
                    onRestore={() => {
                      if (data.right.ref.kind === "version" && activeSlide.right) {
                        void handleRestore(data.right.ref.sha, activeSlide.right);
                      }
                    }}
                  />
                </div>
                <FieldDiffs slide={activeSlide} leftLabel={leftLabel} rightLabel={rightLabel} />
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}

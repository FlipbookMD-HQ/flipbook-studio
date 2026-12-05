import { useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ApiError,
  KitComparison,
  KitComparisonSide,
  KitDiffStatus,
  KitDoc,
  KitKind,
  KitVersion,
  VersionRef,
} from "../../shared/api";
import { asBlueprint } from "../../shared/blueprintModel";
import {
  ApiRequestError,
  compareKitVersions,
  getKitVersions,
  restoreKitVersion,
  saveKitVersion,
} from "../api";
import { DiffView } from "./DiffView";
import { kitUndoKey, kitVersionsKey } from "./KitHistoryDrawer";
import { ErrorNotice } from "./Shell";

// US-35 (tech-spec D53): side-by-side library kit version comparison stage & 1-click undoable restore.

const asApiError = (error: unknown): ApiError =>
  error instanceof ApiRequestError
    ? error.error
    : { code: "INTERNAL", message: String((error as Error)?.message ?? error) };

const STATUS_META: Record<KitDiffStatus, { label: string; className: string }> = {
  same: { label: "same", className: "tag" },
  changed: { label: "changed", className: "tag accent" },
  added: { label: "added", className: "tag ok" },
  removed: { label: "removed", className: "tag danger" },
};

function refLabel(ref: VersionRef, version: KitVersion | null, dirty = false): string {
  if (ref.kind === "now") return dirty ? "Now (uncommitted changes)" : "Now (library file)";
  return version ? `${version.note} (${ref.sha.slice(0, 7)})` : ref.sha.slice(0, 7);
}

function MiniTemplateGrid({ parsed, testId }: { parsed: unknown; testId: string }) {
  const rec =
    parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  const col = Number(rec.column ?? 1);
  const row = Number(rec.row ?? 1);
  const width = Number(rec.width ?? 1);
  const height = Number(rec.height ?? 1);
  const cells = [1, 2, 3].flatMap((r) => [1, 2, 3].map((c) => ({ c, r })));
  return (
    <div
      className="kit-compare-grid"
      data-testid={testId}
      aria-label={`Grid ${col},${row} ${width}x${height}`}
    >
      {cells.map(({ c, r }) => {
        const active = c >= col && c < col + width && r >= row && r < row + height;
        return (
          <div
            key={`${c},${r}`}
            className={active ? "kit-compare-grid-cell active" : "kit-compare-grid-cell"}
          />
        );
      })}
    </div>
  );
}

function BlueprintFlowPreview({ parsed, testId }: { parsed: unknown; testId: string }) {
  const bp = asBlueprint(parsed);
  if (!bp) return <p className="muted">Unable to parse blueprint flow.</p>;
  return (
    <ol className="bp-flow-strip kit-compare-flow" data-testid={testId}>
      {bp.pages.map((step, index) => {
        const label = step.any ? step.any.join(" | ") : (step.type ?? "—");
        const repeat = step.repeat
          ? typeof step.repeat === "number"
            ? `×${step.repeat}`
            : `${step.repeat.min ?? 1}–${step.repeat.max ?? "∞"}`
          : "×1";
        const tpl = step.type ? bp.types[step.type]?.template : undefined;
        return (
          <li key={`${label}-${index}`} className="bp-flow-card">
            <span className="num mono">
              Step {index + 1} · {repeat}
            </span>
            <strong>{label || "unassigned"}</strong>
            <small className="muted mono">{tpl ?? "any template"}</small>
          </li>
        );
      })}
    </ol>
  );
}

function CompareKitPane({
  kind,
  side,
  label,
  iframeTestId,
  extraTestId,
  canRestore,
  restoreBlocked,
  restoring,
  restoreTestId,
  onRestore,
}: {
  kind: KitKind;
  side: KitComparisonSide;
  label: string;
  iframeTestId: string;
  extraTestId: string;
  canRestore: boolean;
  restoreBlocked: string | null;
  restoring: boolean;
  restoreTestId: string;
  onRestore: () => void;
}) {
  return (
    <div className="compare-pane">
      <div className="compare-pane-head">
        <strong>{label}</strong>
        {canRestore ? (
          <button
            type="button"
            className="primary small"
            disabled={Boolean(restoreBlocked) || restoring}
            title={restoreBlocked ?? "Restore this version into the library as one undoable step"}
            data-testid={restoreTestId}
            onClick={onRestore}
          >
            {restoring ? "Restoring…" : "Restore"}
          </button>
        ) : null}
      </div>

      {kind === "blueprint" ? (
        <div className="kit-compare-flow-wrap">
          <BlueprintFlowPreview parsed={side.parsed} testId={extraTestId} />
        </div>
      ) : (
        <>
          {kind === "template" ? <MiniTemplateGrid parsed={side.parsed} testId={extraTestId} /> : null}
          {side.html ? (
            <div className="compare-frame">
              <iframe
                title={`${label} preview`}
                sandbox=""
                srcDoc={side.html}
                tabIndex={-1}
                data-testid={iframeTestId}
              />
            </div>
          ) : (
            <div className="compare-empty-preview">
              <p className="muted">Preview unavailable for this version.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export interface KitCompareStageProps {
  kind: KitKind;
  name: string;
  initialFrom: string;
  initialTo?: string;
  hasUnsavedEdits?: boolean;
  onClose: () => void;
  onRestored: (kit: KitDoc) => void;
}

export function KitCompareStage({
  kind,
  name,
  initialFrom,
  initialTo = "now",
  hasUnsavedEdits = false,
  onClose,
  onRestored,
}: KitCompareStageProps) {
  const queryClient = useQueryClient();
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [changedOnly, setChangedOnly] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<ApiError | null>(null);
  const [dirtySha, setDirtySha] = useState<string | null>(null);

  const versionsQuery = useInfiniteQuery({
    queryKey: kitVersionsKey(kind, name),
    queryFn: ({ pageParam }) => getKitVersions(kind, name, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
  });

  const comparison = useQuery({
    queryKey: ["kit-compare", kind, name, from, to],
    queryFn: () => compareKitVersions(kind, name, from, to),
    enabled: from !== to,
  });

  const history = versionsQuery.data?.pages[0]?.history ?? null;
  const versions = versionsQuery.data?.pages.flatMap((page) => page.versions) ?? [];
  const data: KitComparison | null = comparison.data ?? null;

  const swap = () => {
    setFrom(to);
    setTo(from);
    setRestoreError(null);
    setDirtySha(null);
  };

  const refreshAfterRestore = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: kitVersionsKey(kind, name) }),
      queryClient.invalidateQueries({ queryKey: kitUndoKey(kind, name) }),
      queryClient.invalidateQueries({ queryKey: ["kit-compare", kind, name] }),
    ]);
  };

  const runRestore = async (sha: string, forceDiscard: boolean) => {
    if (hasUnsavedEdits || restoring || !history?.head) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const res = await restoreKitVersion(kind, name, sha, history.head.sha, forceDiscard);
      setDirtySha(null);
      await refreshAfterRestore();
      onRestored(res.kit);
      onClose();
    } catch (caught) {
      const apiErr = asApiError(caught);
      if (apiErr.code === "KIT_DIRTY" && !forceDiscard) {
        setDirtySha(sha);
      } else {
        setRestoreError(apiErr);
      }
    } finally {
      setRestoring(false);
    }
  };

  const handleSaveFirstAndRestore = async () => {
    if (!dirtySha) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const saved = await saveKitVersion(kind, name, "");
      const res = await restoreKitVersion(kind, name, dirtySha, saved.history.head!.sha, false);
      setDirtySha(null);
      await refreshAfterRestore();
      onRestored(res.kit);
      onClose();
    } catch (caught) {
      setRestoreError(asApiError(caught));
    } finally {
      setRestoring(false);
    }
  };

  const restoreBlocked = hasUnsavedEdits
    ? "Save or discard your editor changes first."
    : !history?.head
      ? "No saved version head available."
      : null;

  const leftLabel = data ? refLabel(data.left.ref, data.left.version) : "Version A";
  const rightLabel = data ? refLabel(data.right.ref, data.right.version, data.right.dirty) : "Version B";

  const visibleTokenDiffs = data
    ? changedOnly
      ? data.tokenDiffs.filter((t) => t.status !== "same")
      : data.tokenDiffs
    : [];
  const visibleStructuralDiffs = data
    ? changedOnly
      ? data.structuralDiffs.filter((d) => d.status !== "same")
      : data.structuralDiffs
    : [];

  return (
    <section
      className="compare-stage kit-compare-stage"
      aria-label="Compare kit versions"
      data-testid="kit-compare-stage"
    >
      <header className="compare-toolbar">
        <div className="compare-pickers">
          <label className="compare-select">
            <span className="muted">Left</span>
            <select
              aria-label="Left version"
              data-testid="kit-compare-from"
              value={from}
              onChange={(event) => {
                setFrom(event.target.value);
                setRestoreError(null);
                setDirtySha(null);
              }}
            >
              <option value="now">Now (library file)</option>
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
            data-testid="kit-compare-swap"
            aria-label="Swap versions"
            onClick={swap}
          >
            ⇄ Swap
          </button>

          <label className="compare-select">
            <span className="muted">Right</span>
            <select
              aria-label="Right version"
              data-testid="kit-compare-to"
              value={to}
              onChange={(event) => {
                setTo(event.target.value);
                setRestoreError(null);
                setDirtySha(null);
              }}
            >
              <option value="now">Now (library file)</option>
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
            data-testid="kit-compare-changed-only"
            onClick={() => setChangedOnly((v) => !v)}
          >
            Changed only
          </button>
          <button type="button" className="ghost small" data-testid="kit-compare-close" onClick={onClose}>
            Back to editor
          </button>
        </div>
      </header>

      {hasUnsavedEdits ? (
        <p className="notice compare-blocked-msg" role="status" data-testid="kit-compare-restore-blocked">
          Restore disabled: Save or discard your editor changes first.
        </p>
      ) : null}

      {dirtySha ? (
        <div
          className="history-offer"
          role="alertdialog"
          aria-label="Uncommitted kit changes"
          data-testid="kit-compare-dirty-dialog"
        >
          <p>
            This kit has uncommitted changes in the library. Save them as a version first or discard them
            before restoring?
          </p>
          <button
            type="button"
            className="primary"
            disabled={restoring}
            onClick={() => void handleSaveFirstAndRestore()}
            data-testid="kit-compare-dirty-save-first"
          >
            Save version first
          </button>
          <button
            type="button"
            disabled={restoring}
            onClick={() => void runRestore(dirtySha, true)}
            data-testid="kit-compare-dirty-discard"
          >
            Discard changes &amp; restore
          </button>
          <button
            type="button"
            className="link"
            disabled={restoring}
            onClick={() => setDirtySha(null)}
            data-testid="kit-compare-dirty-cancel"
          >
            Cancel
          </button>
        </div>
      ) : null}

      {from === to ? (
        <p className="notice" role="status" data-testid="kit-compare-same-ref">
          Choose two different versions to compare.
        </p>
      ) : null}
      {comparison.isError ? <ErrorNotice error={asApiError(comparison.error)} /> : null}
      {restoreError ? <ErrorNotice error={restoreError} /> : null}
      {comparison.isLoading ? <p className="muted">Comparing versions…</p> : null}

      {data ? (
        <div className="kit-compare-body">
          {data.identical ? (
            <p className="muted" data-testid="kit-compare-identical">
              These two versions are identical.
            </p>
          ) : null}

          <div className="compare-previews" data-testid="kit-compare-previews">
            <CompareKitPane
              kind={kind}
              side={data.left}
              label={leftLabel}
              iframeTestId="kit-compare-iframe-left"
              extraTestId={kind === "template" ? "kit-compare-grid-left" : "kit-compare-flow-left"}
              canRestore={data.left.ref.kind === "version"}
              restoreBlocked={restoreBlocked}
              restoring={restoring}
              restoreTestId="kit-compare-restore-left"
              onRestore={() => {
                if (data.left.ref.kind === "version") void runRestore(data.left.ref.sha, false);
              }}
            />
            <CompareKitPane
              kind={kind}
              side={data.right}
              label={rightLabel}
              iframeTestId="kit-compare-iframe-right"
              extraTestId={kind === "template" ? "kit-compare-grid-right" : "kit-compare-flow-right"}
              canRestore={data.right.ref.kind === "version"}
              restoreBlocked={restoreBlocked}
              restoring={restoring}
              restoreTestId="kit-compare-restore-right"
              onRestore={() => {
                if (data.right.ref.kind === "version") void runRestore(data.right.ref.sha, false);
              }}
            />
          </div>

          {kind === "theme" ? (
            <section className="kit-compare-diff-section" aria-label="CSS token changes">
              <h3>Theme tokens</h3>
              {visibleTokenDiffs.length === 0 ? (
                <p className="muted">No token changes.</p>
              ) : (
                <table className="kit-compare-table" data-testid="kit-compare-token-diffs">
                  <thead>
                    <tr>
                      <th>Token</th>
                      <th>Status</th>
                      <th>{leftLabel}</th>
                      <th>{rightLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTokenDiffs.map((token) => {
                      const meta = STATUS_META[token.status];
                      return (
                        <tr
                          key={token.id}
                          data-testid="kit-compare-token-row"
                          data-token={token.name}
                          data-status={token.status}
                          className={token.status !== "same" ? "kit-compare-row-changed" : undefined}
                        >
                          <td>
                            <code className="mono">{token.name}</code>
                            {token.selector !== ":root" && token.selector !== ":host" ? (
                              <span className="muted"> in {token.selector}</span>
                            ) : null}
                          </td>
                          <td>
                            <span className={meta.className}>{meta.label}</span>
                          </td>
                          <td>
                            <code className="mono">{token.before ?? "—"}</code>
                          </td>
                          <td>
                            <code className="mono">{token.after ?? "—"}</code>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>
          ) : (
            <section className="kit-compare-diff-section" aria-label="Structural changes">
              <h3>
                {kind === "template"
                  ? "Grid & placement"
                  : kind === "blueprint"
                    ? "Types & flow"
                    : "Media kit sections"}
              </h3>
              {visibleStructuralDiffs.length === 0 ? (
                <p className="muted">No structural changes.</p>
              ) : (
                <table className="kit-compare-table" data-testid="kit-compare-structural-diffs">
                  <thead>
                    <tr>
                      <th>Section</th>
                      <th>Field</th>
                      <th>Status</th>
                      <th>{leftLabel}</th>
                      <th>{rightLabel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleStructuralDiffs.map((diff) => {
                      const meta = STATUS_META[diff.status];
                      return (
                        <tr
                          key={`${diff.section}:${diff.label}`}
                          data-testid="kit-compare-structural-row"
                          data-status={diff.status}
                          className={diff.status !== "same" ? "kit-compare-row-changed" : undefined}
                        >
                          <td className="mono muted">{diff.section}</td>
                          <td>
                            <code className="mono">{diff.label}</code>
                          </td>
                          <td>
                            <span className={meta.className}>{meta.label}</span>
                          </td>
                          <td>
                            <code className="mono">{diff.before ?? "—"}</code>
                          </td>
                          <td>
                            <code className="mono">{diff.after ?? "—"}</code>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>
          )}

          <div className="kit-compare-source-diff" data-testid="kit-compare-source-diff">
            <DiffView
              before={data.left.source}
              after={data.right.source}
              label={kind === "theme" ? "CSS" : "YAML"}
              leftLabel={leftLabel}
              rightLabel={rightLabel}
            />
          </div>
        </div>
      ) : null}
    </section>
  );
}

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Shell } from "./Shell";

export type StageZoomMode = "fit" | 0.75 | 1 | 1.25;

const ZOOM_PRESETS: Array<{ label: string; value: StageZoomMode }> = [
  { label: "Fit", value: "fit" },
  { label: "75%", value: 0.75 },
  { label: "100%", value: 1 },
  { label: "125%", value: 1.25 },
];

/** Compute the zoom-to-fit scale for a stage frame inside its viewport. */
export function computeStageScale(
  viewportWidth: number,
  viewportHeight: number,
  baseWidth = 960,
  baseHeight = 640,
  padding = 40,
): number {
  if (viewportWidth <= 0 || viewportHeight <= 0) return 1;
  const availW = Math.max(120, viewportWidth - padding);
  const availH = Math.max(120, viewportHeight - padding);
  const raw = Math.min(availW / baseWidth, availH / baseHeight, 1.25);
  return Math.max(0.25, Math.round(raw * 100) / 100);
}

export interface KitStageLayoutProps {
  crumb: ReactNode;
  title: string;
  subtitle?: ReactNode;
  /** Unified top action bar items (Draft, Duplicate, Save as copy…, Rename, Save). */
  actions?: ReactNode;
  /** Explicit header slot for US-29 kit version history button/drawer toggle. */
  historySlot?: ReactNode;
  /** Left inspector pane contents. */
  inspector: ReactNode;
  inspectorLabel?: string;
  /** Optional notices/banners above the inspector body. */
  notices?: ReactNode;
  /** Sandboxed iframe HTML for the centered sample stage. */
  previewHtml?: string | null;
  previewTitle?: string;
  previewTestId?: string;
  previewEmpty?: ReactNode;
  /** Optional notices above the stage viewport. */
  stageNotices?: ReactNode;
  /** Optional custom stage content instead of the iframe (e.g. Blueprint live check). */
  stageContent?: ReactNode;
  stageLabel?: string;
  stageWidth?: number;
  stageHeight?: number;
  /** Optional modal dialogs (Save as copy, Rename, Leave without saving). */
  dialogs?: ReactNode;
}

/**
 * Shared Canva & Google Slides split-stage layout for all four Kit editors
 * (ThemeEditor, TemplateEditor, BlueprintScreen, MediaKitScreen).
 */
export function KitStageLayout({
  crumb,
  title,
  subtitle,
  actions,
  historySlot,
  inspector,
  inspectorLabel,
  notices,
  previewHtml,
  previewTitle = "Kit preview",
  previewTestId = "kit-preview",
  previewEmpty = <p className="muted">Rendering preview…</p>,
  stageNotices,
  stageContent,
  stageLabel = "Sample stage",
  stageWidth = 960,
  stageHeight = 640,
  dialogs,
}: KitStageLayoutProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<StageZoomMode>("fit");
  const [fitScale, setFitScale] = useState(1);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setFitScale(computeStageScale(rect.width, rect.height, stageWidth, stageHeight));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [stageWidth, stageHeight]);

  const effectiveScale = zoom === "fit" ? fitScale : zoom;

  return (
    <Shell
      wide
      crumb={crumb}
      actions={
        <>
          {actions}
          <div className="kit-history-slot" data-testid="kit-history-slot">
            {historySlot}
          </div>
        </>
      }
    >
      <div className="kit-stage-layout" data-testid="kit-stage-layout">
        <aside className="kit-inspector" aria-label={inspectorLabel ?? `${title} inspector`}>
          <div className="kit-inspector-head">
            <h1>{title}</h1>
            {subtitle ? <div className="kit-inspector-sub">{subtitle}</div> : null}
          </div>
          {notices ? <div className="kit-inspector-notices">{notices}</div> : null}
          <div className="kit-inspector-body">{inspector}</div>
        </aside>

        <section className="kit-stage" aria-label={stageLabel}>
          <div className="kit-stage-toolbar" data-testid="kit-stage-toolbar">
            <span className="kit-stage-label">{stageLabel}</span>
            <div className="kit-zoom-controls" role="group" aria-label="Stage zoom">
              {ZOOM_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className={zoom === preset.value ? "zoom-btn active" : "zoom-btn"}
                  aria-pressed={zoom === preset.value}
                  onClick={() => setZoom(preset.value)}
                >
                  {preset.label}
                </button>
              ))}
              <span className="kit-zoom-readout mono" data-testid="kit-zoom-readout">
                {Math.round(effectiveScale * 100)}%
              </span>
            </div>
          </div>

          {stageNotices ? <div className="kit-stage-notices">{stageNotices}</div> : null}

          <div className="kit-stage-viewport" ref={viewportRef}>
            {stageContent ? (
              <div
                className="kit-stage-custom"
                style={{
                  transform: zoom === "fit" ? undefined : `scale(${effectiveScale})`,
                  transformOrigin: "top center",
                }}
              >
                {stageContent}
              </div>
            ) : previewHtml ? (
              <div
                className="kit-stage-sizer"
                style={{
                  width: `${Math.round(stageWidth * effectiveScale)}px`,
                  height: `${Math.round(stageHeight * effectiveScale)}px`,
                }}
              >
                <div
                  className="kit-stage-frame"
                  style={{
                    width: `${stageWidth}px`,
                    height: `${stageHeight}px`,
                    transform: `scale(${effectiveScale})`,
                  }}
                >
                  <iframe title={previewTitle} sandbox="" srcDoc={previewHtml} data-testid={previewTestId} />
                </div>
              </div>
            ) : (
              <div className="kit-stage-empty">{previewEmpty}</div>
            )}
          </div>
        </section>
      </div>
      {dialogs}
    </Shell>
  );
}

import { useEffect, useRef, useState } from "react";
import type { ApiError, SourceMapBlock, SourceMapBlockKind, Violation } from "../../shared/api";
import { ErrorNotice } from "./Shell";
import { SlideViolations } from "./Violations";

const KIND_LABELS: Record<SourceMapBlockKind, string> = {
  heading: "Heading",
  paragraph: "Paragraph",
  list_item: "List item",
  blockquote: "Quote",
  code: "Code",
};

function blockPreviewText(text: string): string {
  const firstLine = text.split("\n")[0]?.trim() ?? "";
  if (!firstLine) return "(empty)";
  return firstLine.length > 90 ? `${firstLine.slice(0, 89)}…` : firstLine;
}

export interface StageAspect {
  id: string;
  label: string;
  ratio: string;
  width: number;
  height: number;
}

export const STAGE_ASPECTS: StageAspect[] = [
  { id: "instagram", label: "Portrait (4:5)", ratio: "4:5", width: 1080, height: 1350 },
  { id: "tiktok", label: "Vertical (9:16)", ratio: "9:16", width: 1080, height: 1920 },
  { id: "x", label: "Square (1:1)", ratio: "1:1", width: 1080, height: 1080 },
  { id: "linkedin-landscape", label: "Landscape (1.91:1)", ratio: "1.91:1", width: 1200, height: 627 },
];

export type ZoomMode = "fit" | 0.75 | 1 | 1.25;

export const ZOOM_OPTIONS: { value: ZoomMode; label: string }[] = [
  { value: "fit", label: "Fit" },
  { value: 0.75, label: "75%" },
  { value: 1, label: "100%" },
  { value: 1.25, label: "125%" },
];

/**
 * Computes the CSS transform scale so a slide of `slideWidth × slideHeight` fits cleanly inside
 * `containerWidth × containerHeight` in "fit" mode, or uses the explicit zoom percentage.
 */
export function computeStageScale(
  containerWidth: number,
  containerHeight: number,
  slideWidth: number,
  slideHeight: number,
  zoom: ZoomMode,
  padding = 48,
): number {
  if (zoom !== "fit") return zoom;
  if (containerWidth <= 0 || containerHeight <= 0 || slideWidth <= 0 || slideHeight <= 0) {
    return 0.5;
  }
  const availW = Math.max(120, containerWidth - padding);
  const availH = Math.max(120, containerHeight - padding);
  const fit = Math.min(availW / slideWidth, availH / slideHeight);
  return Math.max(0.15, Math.min(1.5, Number(fit.toFixed(4))));
}

export function aspectById(id: string | null | undefined): StageAspect {
  return STAGE_ASPECTS.find((a) => a.id === id) ?? STAGE_ASPECTS[0]!;
}

export function StageCanvas({
  preview,
  previewError,
  templateError,
  slideIndex,
  slideCount,
  slideTitle,
  aspectId,
  onAspectChange,
  zoom,
  onZoomChange,
  slideViolations,
  hasBlueprint,
  locked,
  onPrevSlide,
  onNextSlide,
  sourceMap = [],
  onJumpToLine,
}: {
  preview: string | null;
  previewError: ApiError | null;
  templateError: string | null;
  slideIndex: number;
  slideCount: number;
  slideTitle: string;
  aspectId: string;
  onAspectChange: (id: string) => void;
  zoom: ZoomMode;
  onZoomChange: (zoom: ZoomMode) => void;
  slideViolations: Violation[];
  hasBlueprint: boolean;
  locked: boolean;
  onPrevSlide: () => void;
  onNextSlide: () => void;
  sourceMap?: SourceMapBlock[];
  onJumpToLine?: (line: number) => void;
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ width: 800, height: 640 });
  const [inspectOpen, setInspectOpen] = useState(false);
  const [altHeld, setAltHeld] = useState(false);

  useEffect(() => {
    if (!onJumpToLine) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Alt") setAltHeld(true);
      if (event.key === "Escape") setInspectOpen(false);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Alt") setAltHeld(false);
    };
    const onBlur = () => setAltHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [onJumpToLine]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      setContainerSize({ width: el.clientWidth, height: el.clientHeight });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const aspect = aspectById(aspectId);
  const scale = computeStageScale(
    containerSize.width,
    containerSize.height,
    aspect.width,
    aspect.height,
    zoom,
  );
  const scaledW = Math.round(aspect.width * scale);
  const scaledH = Math.round(aspect.height * scale);

  return (
    <section className="stage-canvas" aria-label="Preview" data-testid="stage-canvas">
      <div className="stage-toolbar">
        <div className="stage-nav">
          <button
            type="button"
            className="ghost small"
            disabled={locked || slideIndex <= 0}
            title={locked ? "Save or discard your changes first." : "Previous slide"}
            onClick={onPrevSlide}
            aria-label="Previous slide"
          >
            ←
          </button>
          <span className="mono stage-counter" data-testid="stage-counter">
            Slide {slideIndex + 1} / {slideCount}
          </span>
          <button
            type="button"
            className="ghost small"
            disabled={locked || slideIndex >= slideCount - 1}
            title={locked ? "Save or discard your changes first." : "Next slide"}
            onClick={onNextSlide}
            aria-label="Next slide"
          >
            →
          </button>
        </div>

        <div className="stage-controls">
          <label className="stage-select-label">
            <span className="sr-only">Stage aspect</span>
            <select
              aria-label="Stage aspect"
              data-testid="stage-aspect"
              value={aspect.id}
              onChange={(event) => onAspectChange(event.target.value)}
            >
              {STAGE_ASPECTS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>

          <div className="segmented small" role="group" aria-label="Stage zoom" data-testid="stage-zoom">
            {ZOOM_OPTIONS.map((option) => (
              <button
                key={String(option.value)}
                type="button"
                aria-pressed={zoom === option.value}
                onClick={() => onZoomChange(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>

          {onJumpToLine ? (
            <button
              type="button"
              className="ghost small"
              data-testid="stage-jump-toggle"
              aria-pressed={inspectOpen}
              title="Select a slide block to jump to its Markdown line (or Alt+Click the stage)"
              onClick={() => setInspectOpen((open) => !open)}
            >
              Jump to line
            </button>
          ) : null}
        </div>
      </div>

      {hasBlueprint && slideViolations.length ? (
        <div className="stage-violations-banner">
          <SlideViolations violations={slideViolations} />
        </div>
      ) : null}

      <div className="stage-viewport" ref={viewportRef} data-testid="stage-viewport">
        <div
          className="stage-frame-wrap"
          style={{ width: `${scaledW}px`, height: `${scaledH}px` }}
          data-scale={scale}
          data-aspect={aspect.ratio}
        >
          {/* Rendered slide HTML only ever appears here: no allow-scripts, no allow-same-origin. */}
          <iframe
            title="Slide preview"
            aria-label={`Slide ${slideIndex + 1}: ${slideTitle || "Untitled"}`}
            sandbox=""
            srcDoc={preview ?? ""}
            data-testid="preview"
            style={{
              width: `${aspect.width}px`,
              height: `${aspect.height}px`,
              transform: `scale(${scale})`,
              transformOrigin: "top left",
            }}
          />
          {onJumpToLine && altHeld && !inspectOpen ? (
            <div
              className="stage-alt-capture"
              aria-hidden="true"
              onClick={(event) => {
                if (event.altKey) {
                  event.preventDefault();
                  setInspectOpen(true);
                }
              }}
            />
          ) : null}
        </div>

        {onJumpToLine && inspectOpen ? (
          <div
            className="stage-jump-overlay"
            role="region"
            aria-label="Slide block inspector"
            data-testid="stage-jump-overlay"
          >
            <div className="stage-jump-head">
              <strong>Jump to Markdown line</strong>
              <button
                type="button"
                className="ghost small"
                aria-label="Close block inspector"
                onClick={() => setInspectOpen(false)}
              >
                ✕
              </button>
            </div>
            {sourceMap.length ? (
              <ul className="stage-jump-list">
                {sourceMap.map((block, index) => (
                  <li key={`${block.kind}-${block.line}-${index}`}>
                    <button
                      type="button"
                      className="stage-jump-item"
                      data-testid="source-map-block"
                      data-kind={block.kind}
                      data-line={block.line}
                      data-end-line={block.endLine}
                      onClick={() => onJumpToLine(block.line)}
                    >
                      <span className="stage-jump-kind">{KIND_LABELS[block.kind]}</span>
                      <span className="mono stage-jump-line">
                        L{block.line}
                        {block.endLine > block.line ? `–${block.endLine}` : ""}
                      </span>
                      <span className="stage-jump-text">{blockPreviewText(block.text)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted stage-jump-empty">No mapped blocks on this slide.</p>
            )}
          </div>
        ) : null}
      </div>

      {previewError && !templateError ? (
        <div className="stage-error">
          <ErrorNotice error={previewError} />
        </div>
      ) : null}
    </section>
  );
}

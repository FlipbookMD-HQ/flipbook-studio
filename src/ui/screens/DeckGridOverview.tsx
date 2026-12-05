import { useState, type CSSProperties } from "react";
import type { SlideDoc, Violation } from "../../shared/api";
import { ViolationBadge, violationsFor } from "./Violations";

export function DeckGridOverview({
  slides,
  violations,
  hasBlueprint,
  currentSlideId,
  dirty,
  onSelectSlide,
}: {
  slides: SlideDoc[];
  violations: Violation[];
  hasBlueprint: boolean;
  currentSlideId: string;
  dirty: boolean;
  onSelectSlide: (slideId: string) => void;
}) {
  const [zoom, setZoom] = useState(1);

  return (
    <section className="deck-grid-overview" aria-label="Grid view" data-testid="deck-grid-overview">
      <div className="sorter-head mono">
        <strong>GRID VIEW</strong>
        <span className="muted">
          {slides.length} {slides.length === 1 ? "slide" : "slides"}
        </span>
        <span className="spacer" />
        <span className="segmented small" aria-label="Grid zoom">
          {[0.6, 1, 1.25].map((z) => (
            <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)}>
              {Math.round(z * 100)}%
            </button>
          ))}
        </span>
      </div>
      {dirty ? (
        <p className="hint" data-testid="grid-dirty-hint">
          Save or discard your changes first before opening a different slide.
        </p>
      ) : null}
      <ol
        className="slide-grid"
        style={
          {
            gridTemplateColumns: `repeat(auto-fill, ${270 * zoom}px)`,
            "--thumb-scale": 0.25 * zoom,
          } as CSSProperties
        }
      >
        {slides.map((slide) => {
          const count = hasBlueprint ? violationsFor(violations, slide).length : 0;
          const isCurrent = slide.id === currentSlideId;
          const blocked = dirty && !isCurrent;
          return (
            <li
              key={slide.id}
              className={
                count
                  ? isCurrent
                    ? "slide-thumb has-issues current"
                    : "slide-thumb has-issues"
                  : isCurrent
                    ? "slide-thumb current"
                    : "slide-thumb"
              }
              data-testid="slide-thumb"
            >
              <button
                type="button"
                className="thumb-link thumb-button"
                aria-current={isCurrent ? "page" : undefined}
                disabled={blocked}
                title={blocked ? "Save or discard your changes first." : undefined}
                onClick={() => onSelectSlide(slide.id)}
              >
                <div className="thumb-head mono">
                  <span className="num">{String(slide.index + 1).padStart(2, "0")}</span>
                  {slide.template ? <span className="tag accent">{slide.template}</span> : null}
                  <span className="spacer" />
                  {hasBlueprint ? <ViolationBadge count={count} /> : null}
                </div>
                <div className="frame">
                  {/* Rendered slide HTML only ever appears here: no allow-scripts, no allow-same-origin. */}
                  <iframe
                    title={`Slide ${slide.index + 1}: ${slide.title}`}
                    sandbox=""
                    srcDoc={slide.html}
                    loading="lazy"
                    tabIndex={-1}
                  />
                </div>
                <p className="meta">
                  {slide.index + 1}. {slide.title || "Untitled"}
                </p>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

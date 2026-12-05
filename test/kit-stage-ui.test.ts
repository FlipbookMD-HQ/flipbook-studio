import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { KitStageLayout, computeStageScale } from "../src/ui/screens/KitStageLayout.js";

function renderStage(props: Partial<Parameters<typeof KitStageLayout>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ["/kits/themes/library/default"] },
      createElement(KitStageLayout, {
        crumb: createElement("span", null, "Themes · default"),
        title: "default",
        inspector: createElement("div", null, "Inspector body"),
        ...props,
      }),
    ),
  );
}

describe("KitStageLayout & computeStageScale (US-32 · 1.1.1)", () => {
  it("computes zoom-to-fit scale clamped between 0.25 and 1.25", () => {
    expect(computeStageScale(0, 0)).toBe(1);
    expect(computeStageScale(1000, 680, 960, 640, 40)).toBe(1);
    expect(computeStageScale(520, 400, 960, 640, 40)).toBe(0.5);
    expect(computeStageScale(1600, 1200, 960, 640, 40)).toBe(1.25);
    expect(computeStageScale(100, 100, 960, 640, 40)).toBe(0.25);
  });

  it("renders unified top bar with History slot, left inspector, and zoom controls", () => {
    const html = renderStage({
      actions: createElement("button", { type: "button" }, "Save"),
      historySlot: createElement("button", { type: "button" }, "History"),
      previewHtml: "<main>Sample</main>",
      previewTestId: "theme-preview",
    });
    expect(html).toContain('data-testid="kit-stage-layout"');
    expect(html).toContain('data-testid="kit-history-slot"');
    expect(html).toContain(">History<");
    expect(html).toContain(">Save<");
    expect(html).toContain(">Inspector body<");
    expect(html).toContain('data-testid="kit-stage-toolbar"');
    expect(html).toContain(">Fit<");
    expect(html).toContain(">75%<");
    expect(html).toContain(">100%<");
    expect(html).toContain(">125%<");
    expect(html).toContain('data-testid="kit-zoom-readout"');
    expect(html).toContain('sandbox=""');
    expect(html).toContain('data-testid="theme-preview"');
  });

  it("renders custom stageContent when provided (e.g. Blueprint live check)", () => {
    const html = renderStage({
      stageContent: createElement("div", { "data-testid": "deck-check" }, "Every slide passes."),
    });
    expect(html).toContain('data-testid="deck-check"');
    expect(html).toContain("Every slide passes.");
    expect(html).not.toContain("<iframe");
  });
});

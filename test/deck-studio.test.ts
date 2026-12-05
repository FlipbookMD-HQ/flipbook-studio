import fs from "node:fs/promises";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { encodeDeckId } from "../src/server/paths.js";
import { DeckGridOverview } from "../src/ui/screens/DeckGridOverview.js";
import { SpeakerNotesDrawer } from "../src/ui/screens/SpeakerNotesDrawer.js";
import { STAGE_ASPECTS, computeStageScale } from "../src/ui/screens/StageCanvas.js";
import { STUDIO_TOOLS, ToolRail } from "../src/ui/screens/ToolRail.js";
import { headers, makeApp, tempDir, write } from "./helpers.js";

describe("StageCanvas scaling (US-31 · M1.1)", () => {
  it("fits 9:16 and 1.91:1 slides inside the viewport without clipping", () => {
    const containerW = 900;
    const containerH = 600;
    const tiktok = STAGE_ASPECTS.find((a) => a.id === "tiktok")!;
    const linkedin = STAGE_ASPECTS.find((a) => a.id === "linkedin-landscape")!;

    const tiktokScale = computeStageScale(containerW, containerH, tiktok.width, tiktok.height, "fit");
    expect(tiktok.width * tiktokScale).toBeLessThanOrEqual(containerW - 48 + 1);
    expect(tiktok.height * tiktokScale).toBeLessThanOrEqual(containerH - 48 + 1);

    const linkedinScale = computeStageScale(containerW, containerH, linkedin.width, linkedin.height, "fit");
    expect(linkedin.width * linkedinScale).toBeLessThanOrEqual(containerW - 48 + 1);
    expect(linkedin.height * linkedinScale).toBeLessThanOrEqual(containerH - 48 + 1);
  });

  it("uses exact zoom multipliers for 75%, 100%, and 125%", () => {
    expect(computeStageScale(900, 600, 1080, 1350, 0.75)).toBe(0.75);
    expect(computeStageScale(900, 600, 1080, 1350, 1)).toBe(1);
    expect(computeStageScale(900, 600, 1080, 1350, 1.25)).toBe(1.25);
  });
});

describe("ToolRail (US-31 · M1.2)", () => {
  it("renders all 6 contextual tools and marks the active one", () => {
    const html = renderToStaticMarkup(
      createElement(ToolRail, { active: "media", violationCount: 3, onSelect: () => {} }),
    );
    for (const tool of STUDIO_TOOLS) {
      expect(html).toContain(`data-testid="tool-${tool.id}"`);
      expect(html).toContain(tool.label.replaceAll("&", "&amp;"));
    }
    expect(html).toContain('data-testid="tool-media"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data-testid="tool-violations-badge"');
    expect(html).toContain(">3<");
  });
});

describe("SpeakerNotesDrawer & DeckGridOverview (US-31 · M1.3)", () => {
  it("renders SpeakerNotesDrawer only when open", () => {
    const closed = renderToStaticMarkup(
      createElement(SpeakerNotesDrawer, { open: false, notes: "Hi", onToggle: () => {}, onChange: () => {} }),
    );
    expect(closed).toBe("");

    const open = renderToStaticMarkup(
      createElement(SpeakerNotesDrawer, {
        open: true,
        notes: "Speaker cue",
        onToggle: () => {},
        onChange: () => {},
      }),
    );
    expect(open).toContain('data-testid="speaker-notes-drawer"');
    expect(open).toContain("Speaker cue");
  });

  it("locks non-current slides in Grid view when dirty", () => {
    const slides = [
      {
        id: "s1",
        index: 0,
        title: "One",
        template: "cover",
        type: "cover",
        html: "<p>1</p>",
        draft: {
          markdown: "# One",
          template: "cover",
          type: "cover",
          notes: "",
          title: "One",
          directives: {},
        },
        file: "slides/01.md",
        source: "slides/01.md",
        violations: [],
        sourceMap: [],
      },
      {
        id: "s2",
        index: 1,
        title: "Two",
        template: "default",
        type: null,
        html: "<p>2</p>",
        draft: { markdown: "# Two", template: null, type: null, notes: "", title: "Two", directives: {} },
        file: "slides/02.md",
        source: "slides/02.md",
        violations: [],
        sourceMap: [],
      },
    ];
    const html = renderToStaticMarkup(
      createElement(DeckGridOverview, {
        slides,
        violations: [],
        hasBlueprint: false,
        currentSlideId: "s1",
        dirty: true,
        onSelectSlide: () => {},
      }),
    );
    expect(html).toContain('data-testid="grid-dirty-hint"');
    expect(html).toContain("Save or discard your changes first.");
  });
});

describe("PATCH /api/decks/:id (US-31 · M1.2)", () => {
  it("updates deck title and theme while preserving YAML comments, and supports conflict + undo", async () => {
    const root = await tempDir();
    await write(root, {
      "talk/presentation.yml":
        "# Keep this comment\ntitle: Original Title\ntheme: default\nslides:\n  - slides/01.slide.md\n",
      "talk/slides/01.slide.md": "# Slide 1\n",
    });
    const app = await makeApp(root);
    const id = encodeDeckId("talk");
    const getRes = await app.request(`/api/decks/${id}`, { headers: headers() });
    const deck = await getRes.json();
    const baseHash = deck.hashes["presentation.yml"];

    const patchRes = await app.request(`/api/decks/${id}`, {
      method: "PATCH",
      headers: headers({ "content-type": "application/json" }),
      body: JSON.stringify({ baseHash, title: "Updated Title" }),
    });
    expect(patchRes.status).toBe(200);
    const updated = await patchRes.json();
    expect(updated.title).toBe("Updated Title");

    const onDisk = await fs.readFile(path.join(root, "talk/presentation.yml"), "utf8");
    expect(onDisk).toContain("# Keep this comment");
    expect(onDisk).toContain("title: Updated Title");

    // Stale hash returns 409 FILE_CONFLICT.
    const conflictRes = await app.request(`/api/decks/${id}`, {
      method: "PATCH",
      headers: headers({ "content-type": "application/json" }),
      body: JSON.stringify({ baseHash, title: "Stale" }),
    });
    expect(conflictRes.status).toBe(409);

    // Undo restores the original title.
    const undoRes = await app.request(`/api/decks/${id}/undo`, {
      method: "POST",
      headers: headers(),
    });
    expect(undoRes.status).toBe(200);
    const afterUndo = await fs.readFile(path.join(root, "talk/presentation.yml"), "utf8");
    expect(afterUndo).toContain("title: Original Title");
  });
});

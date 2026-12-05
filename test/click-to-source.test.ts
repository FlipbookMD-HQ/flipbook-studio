import { EditorState } from "@codemirror/state";
import { EditorView } from "codemirror";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DeckDetailSchema, PreviewResponseSchema } from "../src/shared/api.js";
import { encodeDeckId } from "../src/server/paths.js";
import { scrollEditorToLine } from "../src/ui/screens/MarkdownEditor.js";
import { StageCanvas } from "../src/ui/screens/StageCanvas.js";
import { headers, makeApp, tempDir, write } from "./helpers.js";

describe("US-38 click-to-source API & UI helpers", () => {
  it("returns sourceMap blocks on deck detail and slide preview responses", async () => {
    const dir = await tempDir();
    await write(dir, {
      "deck/presentation.yml": "title: Source Map Deck\nslides:\n  - slides/01.md\n",
      "deck/slides/01.md": [
        "# Heading One",
        "",
        "Intro paragraph.",
        "",
        "- First bullet",
        "- Second bullet",
        "",
        "> A short quote",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
      ].join("\n"),
    });

    const app = await makeApp(dir);
    const id = encodeDeckId("deck");

    const deckRes = await app.request(`/api/decks/${id}`, { headers: headers() });
    expect(deckRes.status).toBe(200);
    const deck = DeckDetailSchema.parse(await deckRes.json());
    const slide = deck.slides[0]!;
    expect(slide.sourceMap).toEqual([
      { line: 1, endLine: 1, kind: "heading", text: "Heading One" },
      { line: 3, endLine: 3, kind: "paragraph", text: "Intro paragraph." },
      { line: 5, endLine: 5, kind: "list_item", text: "First bullet" },
      { line: 6, endLine: 6, kind: "list_item", text: "Second bullet" },
      { line: 8, endLine: 8, kind: "blockquote", text: "A short quote" },
      { line: 10, endLine: 12, kind: "code", text: "const x = 1;" },
    ]);

    const previewRes = await app.request(`/api/decks/${id}/preview`, {
      method: "POST",
      headers: headers({ "content-type": "application/json" }),
      body: JSON.stringify({
        slideId: slide.id,
        draft: {
          ...slide.draft,
          markdown: "# Updated Heading\n\nNew paragraph.",
        },
      }),
    });
    expect(previewRes.status).toBe(200);
    const preview = PreviewResponseSchema.parse(await previewRes.json());
    expect(preview.sourceMap).toEqual([
      { line: 1, endLine: 1, kind: "heading", text: "Updated Heading" },
      { line: 3, endLine: 3, kind: "paragraph", text: "New paragraph." },
    ]);

    const savedPreviewRes = await app.request(`/api/decks/${id}/preview`, {
      method: "POST",
      headers: headers({ "content-type": "application/json" }),
      body: JSON.stringify({ slideId: slide.id, draft: null }),
    });
    expect(savedPreviewRes.status).toBe(200);
    const savedPreview = PreviewResponseSchema.parse(await savedPreviewRes.json());
    expect(savedPreview.sourceMap).toEqual(slide.sourceMap);
  });

  it("keeps strict sandbox='' on StageCanvas iframe and renders Jump to line toggle only when editable", () => {
    const baseProps = {
      preview: "<html><body><h1>Hi</h1></body></html>",
      previewError: null,
      templateError: null,
      slideIndex: 0,
      slideCount: 1,
      slideTitle: "Hi",
      aspectId: "instagram",
      onAspectChange: () => {},
      zoom: "fit" as const,
      onZoomChange: () => {},
      slideViolations: [],
      hasBlueprint: false,
      locked: false,
      onPrevSlide: () => {},
      onNextSlide: () => {},
      sourceMap: [{ line: 1, endLine: 1, kind: "heading" as const, text: "Hi" }],
    };

    const editableHtml = renderToStaticMarkup(
      createElement(StageCanvas, { ...baseProps, onJumpToLine: () => {} }),
    );
    expect(editableHtml).toContain('sandbox=""');
    expect(editableHtml).not.toContain("allow-scripts");
    expect(editableHtml).not.toContain("allow-same-origin");
    expect(editableHtml).toContain('data-testid="stage-jump-toggle"');

    const viewerHtml = renderToStaticMarkup(createElement(StageCanvas, baseProps));
    expect(viewerHtml).toContain('sandbox=""');
    expect(viewerHtml).not.toContain('data-testid="stage-jump-toggle"');
  });

  it("scrollEditorToLine selects the target line, clamps out-of-range lines, and focuses the editor", () => {
    const dispatched: unknown[] = [];
    const state = EditorState.create({ doc: "# Title\n\nSecond line\n- Third line" });
    const fakeView = {
      state,
      dispatch: vi.fn((spec: unknown) => {
        dispatched.push(spec);
      }),
      focus: vi.fn(),
    } as unknown as EditorView;

    scrollEditorToLine(fakeView, 3);
    const line3 = state.doc.line(3);
    expect(dispatched[0]).toMatchObject({
      selection: { anchor: line3.from, head: line3.to },
    });
    expect(fakeView.focus).toHaveBeenCalledTimes(1);

    scrollEditorToLine(fakeView, 999);
    const lastLine = state.doc.line(4);
    expect(dispatched[1]).toMatchObject({
      selection: { anchor: lastLine.from, head: lastLine.to },
    });
  });
});

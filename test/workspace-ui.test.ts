import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { DeckSummary } from "../src/shared/api.js";
import { DeckCard, WorkspaceEmptyState } from "../src/ui/screens/WorkspaceScreen.js";

function renderInProviders(element: ReturnType<typeof createElement>): string {
  const client = new QueryClient();
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element)),
  );
}

describe("WorkspaceScreen visual DeckCard & EmptyState (US-30 · 1.2.1)", () => {
  const validDeck: DeckSummary = {
    id: "dGFsaw",
    path: "talk",
    kind: "folder",
    title: "Quarterly Review",
    slideCount: 4,
    group: "marvel_content_place",
    deckKits: ["theme"],
    coverPreviewUrl: "/api/decks/dGFsaw/cover-preview",
    error: null,
  };

  const brokenDeck: DeckSummary = {
    id: "YnJva2Vu",
    path: "broken-deck",
    kind: "folder",
    title: "broken-deck",
    slideCount: 0,
    group: null,
    deckKits: [],
    coverPreviewUrl: null,
    error: {
      code: "DECK_LOAD_FAILED",
      message: "Missing slides/missing.slide.md",
      path: "broken-deck",
    },
  };

  it("renders a valid DeckCard with sandboxed cover-preview iframe, kit badge, Open, and Duplicate", () => {
    const html = renderInProviders(createElement(DeckCard, { deck: validDeck }));
    expect(html).toContain('data-testid="deck-card"');
    expect(html).toContain("Quarterly Review");
    expect(html).toContain("4 slides");
    expect(html).toContain("marvel_content_place");
    expect(html).toContain('sandbox=""');
    expect(html).toContain('src="/api/decks/dGFsaw/cover-preview"');
    expect(html).toContain(">Open<");
    expect(html).toContain(">Duplicate<");
  });

  it("renders a broken DeckCard with path and error message without an iframe", () => {
    const html = renderInProviders(createElement(DeckCard, { deck: brokenDeck }));
    expect(html).toContain('class="deck-card broken"');
    expect(html).toContain("broken-deck");
    expect(html).toContain("Missing slides/missing.slide.md");
    expect(html).not.toContain("<iframe");
  });

  it("renders the refreshed empty state with New deck action", () => {
    const html = renderInProviders(
      createElement(WorkspaceEmptyState, { root: "/tmp/decks", onCreate: () => {} }),
    );
    expect(html).toContain('data-testid="empty-state"');
    expect(html).toContain("No decks in this folder yet");
    expect(html).toContain("/tmp/decks");
    expect(html).toContain(">New deck<");
  });
});

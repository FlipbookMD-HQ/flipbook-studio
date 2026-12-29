import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { Workspace } from "../src/shared/api.js";
import { ThemesScreen } from "../src/ui/screens/ThemesScreen.js";
import { TemplatesScreen } from "../src/ui/screens/TemplatesScreen.js";
import { BlueprintsScreen } from "../src/ui/screens/BlueprintsScreen.js";
import { MediaKitsScreen } from "../src/ui/screens/MediaKitsScreen.js";

function renderWithWorkspace(
  component: () => ReturnType<typeof createElement>,
  workspace: Workspace,
): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["workspace"], workspace);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, null, createElement(component)),
    ),
  );
}

const emptyWorkspace: Workspace = {
  root: "/tmp/ws",
  songs: [],
  videos: [],
  decks: [],
  library: {
    themes: [],
    templates: [],
    blueprints: [],
    groups: [],
  },
};

const populatedWorkspace: Workspace = {
  ...emptyWorkspace,
  decks: [
    {
      id: "dGFsaw",
      path: "talk",
      kind: "folder",
      title: "Quarterly Talk",
      slideCount: 3,
      group: null,
      deckKits: ["theme", "blueprint"],
      coverPreviewUrl: null,
      error: null,
    },
    {
      id: "bm9icA",
      path: "nobp",
      kind: "folder",
      title: "Draft Deck",
      slideCount: 1,
      group: null,
      deckKits: [],
      coverPreviewUrl: null,
      error: null,
    },
  ],
  library: {
    themes: [
      { kind: "theme", name: "brand-dark", scope: "library" },
      { kind: "theme", name: "marvel-jarvis", scope: "builtin" },
    ],
    templates: [
      { kind: "template", name: "quote", scope: "library" },
      { kind: "template", name: "cover", scope: "builtin" },
    ],
    blueprints: [{ kind: "blueprint", name: "talk-bp", scope: "library" }],
    groups: [
      { kind: "group", name: "launch_kit", scope: "library", description: "Launch slides" },
      { kind: "group", name: "marvel_content_guide", scope: "builtin", description: "Built-in guide" },
    ],
  },
};

describe("Kit browse screens (US-32 · 1.1.1)", () => {
  it("renders empty states for Themes, Templates, Blueprints, and Media kits", () => {
    expect(renderWithWorkspace(ThemesScreen, emptyWorkspace)).toContain("No themes yet");
    expect(renderWithWorkspace(TemplatesScreen, emptyWorkspace)).toContain("No library templates yet.");
    const bpEmpty = renderWithWorkspace(BlueprintsScreen, emptyWorkspace);
    expect(bpEmpty).toContain("No library blueprints yet.");
    expect(bpEmpty).toContain("No folder decks in this workspace yet.");
    expect(renderWithWorkspace(MediaKitsScreen, emptyWorkspace)).toContain("No library media kits yet.");
  });

  it("renders Library, Deck, and Built-in cards with scope badges, Duplicate, and Draft with AI", () => {
    const themes = renderWithWorkspace(ThemesScreen, populatedWorkspace);
    expect(themes).toContain("brand-dark");
    expect(themes).toContain("Quarterly Talk (presentation.css)");
    expect(themes).toContain("marvel-jarvis");
    expect(themes).toContain(">Library<");
    expect(themes).toContain(">Deck<");
    expect(themes).toContain(">Built-in<");
    expect(themes).toContain("Duplicate brand-dark");
    expect(themes).toContain("Duplicate marvel-jarvis");
    expect(themes).toContain("Draft with AI");

    const templates = renderWithWorkspace(TemplatesScreen, populatedWorkspace);
    expect(templates).toContain("quote");
    expect(templates).toContain("cover");
    expect(templates).toContain("Duplicate quote");
    expect(templates).toContain("Draft with AI");

    const blueprints = renderWithWorkspace(BlueprintsScreen, populatedWorkspace);
    expect(blueprints).toContain("talk-bp");
    expect(blueprints).toContain("Duplicate talk-bp");
    expect(blueprints).toContain("blueprint.yml");
    expect(blueprints).toContain("No blueprint");
    expect(blueprints).toContain("Draft with AI");

    const media = renderWithWorkspace(MediaKitsScreen, populatedWorkspace);
    expect(media).toContain("launch_kit");
    expect(media).toContain("marvel_content_guide");
    expect(media).toContain("Duplicate launch_kit");
    expect(media).toContain("Duplicate marvel_content_guide");
    expect(media).toContain("Draft with AI");
  });
});

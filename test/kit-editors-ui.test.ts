import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { KitDoc, Workspace } from "../src/shared/api.js";
import { ThemeEditor } from "../src/ui/screens/ThemeEditor.js";
import { TemplateEditor } from "../src/ui/screens/TemplateEditor.js";
import { BlueprintScreen } from "../src/ui/screens/BlueprintScreen.js";
import { MediaKitScreen } from "../src/ui/screens/MediaKitScreen.js";

const workspace: Workspace = {
  root: "/tmp/ws",
  songs: [],
  videos: [],
  decks: [
    {
      id: "dGFsaw",
      path: "talk",
      kind: "folder",
      title: "Talk",
      slideCount: 2,
      group: null,
      deckKits: [],
      coverPreviewUrl: null,
      error: null,
    },
  ],
  library: {
    themes: [{ kind: "theme", name: "dusk", scope: "library" }],
    templates: [{ kind: "template", name: "quote", scope: "library" }],
    blueprints: [{ kind: "blueprint", name: "talk", scope: "library" }],
    groups: [{ kind: "group", name: "launch_kit", scope: "library", description: "Launch" }],
  },
};

function renderRoute(
  initialEntry: string,
  routePath: string,
  component: () => ReturnType<typeof createElement>,
  seed: (client: QueryClient) => void,
): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["workspace"], workspace);
  seed(client);
  const router = createMemoryRouter([{ path: routePath, element: createElement(component) }], {
    initialEntries: [initialEntry],
  });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })),
  );
}

describe("Refactored Kit editors inside KitStageLayout (US-32 · 1.2.1)", () => {
  it("renders ThemeEditor inside KitStageLayout with built-in copy flow", () => {
    const doc: KitDoc = {
      ref: { kind: "theme", name: "marvel-jarvis", scope: "builtin" },
      source: ":host {\n  --slide-accent: #7eefff;\n}\n",
      hash: "h1",
      builtIn: true,
      invalid: null,
      usedBy: [],
      parsed: null,
    };
    const html = renderRoute(
      "/kits/themes/builtin/marvel-jarvis",
      "/kits/themes/:scope/:name",
      ThemeEditor,
      (c) => c.setQueryData(["kit", "theme", "builtin", "marvel-jarvis"], doc),
    );
    expect(html).toContain('data-testid="kit-stage-layout"');
    expect(html).toContain('data-testid="kit-stage-toolbar"');
    expect(html).toContain("Built-in — save as copy");
    expect(html).toContain("--slide-accent");
  });

  it("renders TemplateEditor inside KitStageLayout with 3x3 GridEditor", () => {
    const html = renderRoute("/kits/templates/new", "/kits/templates/new", TemplateEditor, () => {});
    expect(html).toContain('data-testid="kit-stage-layout"');
    expect(html).toContain('data-testid="grid-editor"');
    expect(html).toContain("Template preview");
  });

  it("renders BlueprintScreen inside KitStageLayout with page sequence and deck check", () => {
    const doc: KitDoc = {
      ref: { kind: "blueprint", name: "talk", scope: "library" },
      source: "pages:\n  - type: cover\ntypes:\n  cover:\n    template: cover\n",
      hash: "h2",
      builtIn: false,
      invalid: null,
      usedBy: [],
      parsed: null,
    };
    const html = renderRoute(
      "/kits/blueprints/library/talk",
      "/kits/blueprints/library/:name",
      BlueprintScreen,
      (c) => c.setQueryData(["kit", "blueprint", "library", "talk"], doc),
    );
    expect(html).toContain('data-testid="kit-stage-layout"');
    expect(html).toContain("Page sequence");
    expect(html).toContain('data-testid="deck-check"');
  });

  it("renders MediaKitScreen inside KitStageLayout with section tabs and built-in read-only notice", () => {
    const doc: KitDoc = {
      ref: { kind: "group", name: "marvel_content_guide", scope: "builtin" },
      source:
        "description: Guide\ncanvas: midnight\nthemes:\n  - marvel-jarvis\nstyle: marvel-jarvis\ntemplates:\n  marvel_content_guide_cover:\n    column: 1\n    row: 1\n    width: 3\n    height: 3\n    align: center\nblueprint:\n  types:\n    cover:\n      template: marvel_content_guide_cover\n  pages:\n    - type: cover\n",
      hash: "h3",
      builtIn: true,
      invalid: null,
      usedBy: [],
      parsed: null,
    };
    const html = renderRoute(
      "/kits/media/builtin/marvel_content_guide",
      "/kits/media/builtin/:name",
      MediaKitScreen,
      (c) => c.setQueryData(["kit", "group", "builtin", "marvel_content_guide"], doc),
    );
    expect(html).toContain('data-testid="kit-stage-layout"');
    expect(html).toContain('data-testid="builtin-note"');
    expect(html).toContain(">Overview<");
    expect(html).toContain(">Chrome<");
    expect(html).toContain(">Save as copy<");
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import {
  DirtyLeaveDialog,
  NAV_ITEMS,
  Shell,
  isNavActive,
  shouldBlockNavigation,
} from "../src/ui/screens/Shell.js";
import { AccountMenu } from "../src/ui/screens/AccountMenu.js";
import { ConflictDialog } from "../src/ui/screens/ConflictDialog.js";

function renderShell(path: string, props: Omit<Parameters<typeof Shell>[0], "children"> = {}): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [path] },
      createElement(Shell, { ...props, children: createElement("p", null, "Body") }),
    ),
  );
}

describe("Shell navigation & slots (US-30 · 1.1.2)", () => {
  it("renders all six primary nav links and highlights the active route", () => {
    const cases: Array<[string, string]> = [
      ["/", "Decks"],
      ["/decks/abc", "Decks"],
      ["/kits/themes", "Themes"],
      ["/kits/themes/library/default", "Themes"],
      ["/kits/templates", "Templates"],
      ["/kits/blueprints", "Blueprints"],
      ["/kits/media", "Media kits"],
      ["/settings", "Settings"],
    ];

    for (const [route, expectedLabel] of cases) {
      const activeItems = NAV_ITEMS.filter((item) => isNavActive(item, route));
      expect(activeItems.map((i) => i.label)).toEqual([expectedLabel]);

      const html = renderShell(route);
      for (const item of NAV_ITEMS) {
        expect(html).toContain(`>${item.label}<`);
      }
      const activeMatch = new RegExp(`<a[^>]*class="[^"]*active[^"]*"[^>]*>.*?${expectedLabel}.*?</a>`);
      expect(html).toMatch(activeMatch);
    }
  });

  it("renders breadcrumb, actions, and explicit account menu slot", () => {
    const html = renderShell("/", {
      crumb: createElement("span", null, "workspace/talk"),
      actions: createElement("button", { type: "button" }, "New deck"),
      account: createElement("span", null, "Ada (Admin)"),
    });
    expect(html).toContain('data-testid="shell-crumb"');
    expect(html).toContain("workspace/talk");
    expect(html).toContain('data-testid="shell-actions"');
    expect(html).toContain("New deck");
    expect(html).toContain('data-testid="account-slot"');
    expect(html).toContain("Ada (Admin)");
  });

  it("keeps the account slot present even when no account menu is passed", () => {
    const html = renderShell("/");
    expect(html).toContain('data-testid="account-slot"');
    expect(html).not.toContain('data-testid="shell-crumb"');
    expect(html).not.toContain('data-testid="shell-actions"');
  });
});

describe("Dirty-route guard & leave prompt", () => {
  it("blocks navigation only when dirty and moving to a different pathname", () => {
    expect(shouldBlockNavigation(false, "/decks/a", "/settings")).toBe(false);
    expect(shouldBlockNavigation(true, "/decks/a", "/decks/a")).toBe(false);
    expect(shouldBlockNavigation(true, "/decks/a", "/settings")).toBe(true);
  });

  it("renders the unsaved-changes leave prompt only when open", () => {
    const closed = renderToStaticMarkup(
      createElement(DirtyLeaveDialog, { open: false, onStay: () => {}, onLeave: () => {} }),
    );
    expect(closed).toBe("");

    const open = renderToStaticMarkup(
      createElement(DirtyLeaveDialog, { open: true, onStay: () => {}, onLeave: () => {} }),
    );
    expect(open).toContain('role="dialog"');
    expect(open).toContain("Unsaved changes");
    expect(open).toContain("Stay");
    expect(open).toContain("Leave page");
  });
});

describe("AccountMenu & ConflictDialog (US-34)", () => {
  it("hides AccountMenu in solo mode (no auth context)", () => {
    const html = renderToStaticMarkup(createElement(AccountMenu));
    expect(html).toBe("");
  });

  it("renders ConflictDialog with disk vs local text and Reload, Overwrite, and Cancel", () => {
    const html = renderToStaticMarkup(
      createElement(ConflictDialog, {
        disk: {
          draft: {
            template: "default",
            markdown: "# Disk version",
            type: null,
            notes: "",
            title: null,
            directives: {},
          },
          hash: "abc",
        },
        mine: {
          template: "default",
          markdown: "# Local version",
          type: null,
          notes: "",
          title: null,
          directives: {},
        },
        onOverwrite: () => {},
        onReload: () => {},
        onCancel: () => {},
      }),
    );
    expect(html).toContain('data-testid="disk-version"');
    expect(html).toContain("# Disk version");
    expect(html).toContain('data-testid="local-version"');
    expect(html).toContain("# Local version");
    expect(html).toContain("Cancel");
    expect(html).toContain("Reload (discard my changes)");
    expect(html).toContain("Overwrite with mine");
  });
});

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { startStudio, stopStudio } from "./support/studio";

const PORT = 4424;

let tmpDir: string;
let studioUrl: string;
let stop: (() => Promise<void>) | undefined;

test.beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "flipbook-us38-e2e-"));
  const workspace = path.join(tmpDir, "ws");
  const configDir = path.join(tmpDir, "config");
  const deckDir = path.join(workspace, "click-source-deck");
  await fs.mkdir(path.join(deckDir, "slides"), { recursive: true });
  await fs.mkdir(configDir, { recursive: true });

  await fs.writeFile(
    path.join(deckDir, "presentation.yml"),
    "title: Click To Source\nslides:\n  - slides/01-blocks.md\n",
    "utf8",
  );
  await fs.writeFile(
    path.join(deckDir, "slides", "01-blocks.md"),
    [
      "# Main Heading",
      "",
      "Opening paragraph line.",
      "",
      "- First list item",
      "- Second list item",
      "",
      "> Quoted insight",
      "",
      "```js",
      "console.log('hello');",
      "```",
      "",
    ].join("\n"),
    "utf8",
  );

  const started = await startStudio(workspace, configDir, PORT);
  studioUrl = started.url;
  stop = () => stopStudio(started.child);
});

test.afterAll(async () => {
  if (stop) await stop();
  if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true });
});

test("toggles Jump to line overlay, opens collapsed Write drawer, and jumps CodeMirror to the clicked block", async ({
  page,
}) => {
  const deckId = Buffer.from("click-source-deck", "utf8").toString("base64url");
  await page.goto(`${studioUrl}decks/${deckId}/slides/${encodeURIComponent("slides/01-blocks.md")}`);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");

  // Preview iframe keeps strict sandbox="".
  const previewFrame = page.getByTestId("preview");
  await expect(previewFrame).toHaveAttribute("sandbox", "");

  // Collapse the Write drawer to verify click-to-source re-opens it.
  await page.getByRole("button", { name: "Collapse drawer" }).click();
  await expect(page.getByTestId("drawer-write")).toHaveCount(0);

  // Open the opt-in Jump to line overlay.
  await page.getByTestId("stage-jump-toggle").click();
  const overlay = page.getByTestId("stage-jump-overlay");
  await expect(overlay).toBeVisible();

  const blocks = overlay.getByTestId("source-map-block");
  await expect(blocks).toHaveCount(6);
  await expect(blocks.nth(0)).toHaveAttribute("data-kind", "heading");
  await expect(blocks.nth(1)).toHaveAttribute("data-kind", "paragraph");
  await expect(blocks.nth(2)).toHaveAttribute("data-kind", "list_item");
  await expect(blocks.nth(4)).toHaveAttribute("data-kind", "blockquote");
  await expect(blocks.nth(5)).toHaveAttribute("data-kind", "code");

  // Click the blockquote block (line 8).
  await blocks.nth(4).click();

  // Write drawer opens and CodeMirror focuses & selects line 8 ("> Quoted insight").
  await expect(page.getByTestId("drawer-write")).toBeVisible();
  const cmContent = page.getByTestId("markdown-editor").locator(".cm-content");
  await expect(cmContent).toBeFocused();
  await expect(page.getByTestId("markdown-editor").locator(".cm-activeLine")).toContainText(
    "> Quoted insight",
  );

  // Pressing Escape closes the overlay, and Alt+Click on the stage opens it again.
  await page.keyboard.press("Escape");
  await expect(overlay).toHaveCount(0);

  await page.keyboard.down("Alt");
  await page.locator(".stage-alt-capture").click({ modifiers: ["Alt"] });
  await page.keyboard.up("Alt");
  await expect(overlay).toBeVisible();

  // Click the fenced code block (line 10).
  await overlay.getByTestId("source-map-block").nth(5).click();
  await expect(page.getByTestId("markdown-editor").locator(".cm-activeLine")).toContainText("```js");
});

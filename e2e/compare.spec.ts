import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startStudio, stopStudio } from "./support/studio";

// US-28: Side-by-side deck version compare & one-click slide restore (port 4417).
const DECK = Buffer.from("talk", "utf8").toString("base64url");
const S2 = "slides/02_point.slide.md";
const S3 = "slides/03_point.slide.md";
const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>';

let root: string;
let deckDir: string;
let gitEnv: NodeJS.ProcessEnv;
let studio: Awaited<ReturnType<typeof startStudio>> | null = null;

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: deckDir, env: { ...process.env, ...gitEnv }, encoding: "utf8" });
const read = (relative: string) => fs.readFile(path.join(deckDir, relative), "utf8");
const exists = (relative: string) =>
  fs.access(path.join(deckDir, relative)).then(
    () => true,
    () => false,
  );

test.beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "studio-compare-e2e-")));
  deckDir = path.join(root, "ws", "talk");
  await fs.cp(path.resolve("fixtures/ws/blueprint-talk"), deckDir, { recursive: true });
  await fs.mkdir(path.join(deckDir, "assets"), { recursive: true });
  await fs.writeFile(path.join(deckDir, "assets", "chart.svg"), LOGO);
  await fs.appendFile(path.join(deckDir, S2), "\n\n![Chart](../assets/chart.svg)\n");
  const home = path.join(root, "home");
  await fs.mkdir(home);
  gitEnv = {
    HOME: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_GLOBAL: path.join(home, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Test Author");
  git("config", "user.email", "test@example.com");
  const configDir = path.join(root, "config");
  await fs.mkdir(configDir, { mode: 0o700, recursive: true });
  studio = await startStudio(path.join(root, "ws"), configDir, 4417, path.join(root, "library"), gitEnv);
});

test.afterEach(async () => {
  if (studio) await stopStudio(studio.child);
  studio = null;
});

const panel = (page: Page) => page.getByTestId("history-panel");
const undoButton = (page: Page) => page.getByTestId("undo-controls").getByRole("button", { name: /^Undo/ });

async function openHistory(page: Page) {
  if (!(await panel(page).isVisible())) await page.getByTestId("tool-history").click();
  await expect(panel(page)).toHaveAttribute("data-state", "ready");
}

async function openWrite(page: Page) {
  if (!(await page.getByLabel("Markdown").isVisible())) await page.getByTestId("tool-write").click();
  await expect(page.getByLabel("Markdown")).toBeVisible();
}

async function openSlide(page: Page, slideId: string) {
  await page.goto(`${studio!.url}decks/${DECK}/slides/${encodeURIComponent(slideId)}`);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
}

test("compares v1 vs Now and v1 vs v2, filters changed slides, restores slide + missing image, and undoes", async ({
  page,
}) => {
  const originalS2 = await read(S2);

  // Before any version exists, Compare is disabled with explanation.
  await openSlide(page, S2);
  await openHistory(page);
  await expect(page.getByTestId("history-compare-btn")).toBeDisabled();
  await expect(page.getByTestId("history-compare-empty")).toBeVisible();

  // Save v1.
  await panel(page).getByLabel("Note (optional)").fill("v1");
  await panel(page).getByRole("button", { name: "Save version" }).click();
  await expect(page.getByTestId("history-version")).toHaveCount(1);
  const v1Sha = git("rev-parse", "HEAD").trim();

  // Edit slide 2 and remove its image, save on disk, then save v2.
  await panel(page).getByRole("button", { name: "Close" }).click();
  await openWrite(page);
  await page.getByLabel("Markdown").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("# Slide 2 in v2\n\nReplaced content without image.");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await fs.rm(path.join(deckDir, "assets", "chart.svg"));

  await openHistory(page);
  await panel(page).getByLabel("Note (optional)").fill("v2");
  await panel(page).getByRole("button", { name: "Save version" }).click();
  await expect(page.getByTestId("history-version")).toHaveCount(2);
  const v2Sha = git("rev-parse", "HEAD").trim();

  // Edit slide 3 in Now (saved) so Now differs from v2.
  await panel(page).getByRole("button", { name: "Close" }).click();
  await openSlide(page, S3);
  await openWrite(page);
  await page.getByLabel("Markdown").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText("\nEdited in Now.");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");

  // Unsaved edit in editor disables Restore inside Compare.
  await page.getByLabel("Markdown").click();
  await page.keyboard.insertText(" unsaved");
  await openHistory(page);
  await page.getByTestId("history-compare-btn").click();
  await expect(page.getByTestId("compare-stage")).toBeVisible();

  // Select v1 vs Now.
  await page.getByTestId("compare-from").selectOption(v1Sha);
  await page.getByTestId("compare-to").selectOption("now");
  await expect(page.getByTestId("compare-summary")).toContainText("2 changed");
  await expect(page.getByTestId("compare-restore-blocked")).toContainText("Save or discard your edits first");

  // Select slide 2 and verify restore is disabled while dirty.
  await page.getByTestId("compare-slide-item").filter({ hasText: "2." }).click();
  await expect(page.getByTestId("compare-restore-left")).toBeDisabled();

  // Close compare, discard unsaved edit by reloading slide, reopen compare.
  await page.getByTestId("compare-close").click();
  await page.goto(`${studio!.url}decks/${DECK}/slides/${encodeURIComponent(S2)}`);
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await openHistory(page);
  await page.getByTestId("history-compare-btn").click();

  // Compare v1 vs v2, filter Changed only.
  await page.getByTestId("compare-from").selectOption(v1Sha);
  await page.getByTestId("compare-to").selectOption(v2Sha);
  await expect(page.getByTestId("compare-summary")).toContainText("1 changed");

  await page.getByTestId("compare-changed-only").click();
  await expect(page.getByTestId("compare-slide-item")).toHaveCount(1);
  await expect(page.getByTestId("compare-slide-item").first()).toHaveAttribute("data-key", S2);

  // Check both sandboxed iframes & diff view render.
  await expect(page.getByTestId("compare-iframe-left")).toHaveAttribute("sandbox", "");
  await expect(page.getByTestId("compare-iframe-right")).toHaveAttribute("sandbox", "");
  await expect(page.getByTestId("diff")).toBeVisible();

  // Swap v1 and v2 and verify summary stays 1 changed.
  await page.getByTestId("compare-swap").click();
  await expect(page.getByTestId("compare-from")).toHaveValue(v2Sha);
  await expect(page.getByTestId("compare-to")).toHaveValue(v1Sha);
  await page.getByTestId("compare-swap").click();

  // Restore slide 2 from v1 (Left) into Now; missing chart.svg comes back too.
  await page.getByTestId("compare-restore-left").click();
  await expect(page.getByTestId("compare-stage")).toBeHidden();
  expect(await read(S2)).toBe(originalS2);
  expect(await exists("assets/chart.svg")).toBe(true);
  expect(git("rev-parse", "HEAD").trim()).toBe(v2Sha);

  // Undo the restore in one step.
  await expect(undoButton(page)).toHaveAttribute("aria-label", /^Undo: Restore slide/);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(
    page.getByTestId("undo-controls").getByRole("button", { name: /^Redo: Restore slide/ }),
  ).toBeEnabled();
  expect(await read(S2)).toContain("Replaced content without image.");
  expect(await exists("assets/chart.svg")).toBe(false);
});

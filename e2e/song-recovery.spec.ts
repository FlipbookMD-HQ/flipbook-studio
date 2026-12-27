import { spawn, type ChildProcess } from "node:child_process";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// US-62: nothing the user made is lost. This Studio has its own server, because it is stopped here.

const PORT = 4426;
const STUDIO = `http://127.0.0.1:${PORT}/`;
const WORKSPACE = path.resolve(".e2e-songs-recovery");
const CONFIG = path.resolve(".e2e-config", String(PORT));
const FILE = path.join(WORKSPACE, "my-song/track.score.yml");
let server: ChildProcess;

async function start() {
  server = spawn(
    process.execPath,
    ["bin/flipbook-studio.js", WORKSPACE, "--no-open", "--port", String(PORT)],
    { env: { ...process.env, FLIPBOOK_HOME: "fixtures/library", FLIPBOOK_STUDIO_CONFIG_DIR: CONFIG } },
  );
  await expect
    .poll(
      () =>
        fetch(STUDIO)
          .then((r) => r.ok)
          .catch(() => false),
      { timeout: 10_000 },
    )
    .toBe(true);
}
/** Like a crash: Studio gets no chance to tidy up. */
async function crash() {
  const gone = new Promise((resolve) => server.once("exit", resolve));
  server.kill("SIGKILL");
  await gone;
}

test.beforeEach(async () => {
  await rm(CONFIG, { recursive: true, force: true });
  await rm(WORKSPACE, { recursive: true, force: true });
  await cp("fixtures/songs", WORKSPACE, { recursive: true });
  await start();
});
test.afterEach(crash);

const open = async (page: Page) => {
  await page.goto(STUDIO);
  await page.getByRole("link", { name: "Morning song" }).click();
};
const setSeed = async (page: Page, seed: string) => {
  await page.getByLabel("Seed").fill(seed);
  await page.getByLabel("Seed").press("Enter");
};
const state = (page: Page) => page.getByTestId("save-state");
const copied = (page: Page) =>
  page.waitForResponse((r) => r.url().endsWith("/draft") && r.request().method() === "PUT" && r.ok());

test("undo and redo bring back the song and its sound", async ({ page }) => {
  await open(page);
  const sound = page.getByLabel("Position");
  await expect(sound).toHaveAttribute("max", "8");
  await page.getByLabel("Length").fill("4");
  await page.getByLabel("Length").press("Enter");
  await expect(sound).toHaveAttribute("max", "4");
  await page.getByLabel("Scale").selectOption("dorian");

  // Also with the focus still in a control that has nothing to undo itself.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByLabel("Scale")).toHaveValue("minor_pentatonic");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByLabel("Length")).toHaveValue("8");
  await expect(sound).toHaveAttribute("max", "8");
  await expect(state(page)).toHaveText("Saved");
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(sound).toHaveAttribute("max", "4");

  // While typing, undo belongs to the field.
  await page.getByLabel("Seed").pressSequentially("5");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByLabel("Length")).toHaveValue("4");
  await page.getByLabel("Seed").press("Escape");

  // After a save, undo makes the song unsaved again.
  await page.getByRole("button", { name: "Save" }).click();
  await expect(state(page)).toHaveText("Saved");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel("Length")).toHaveValue("8");
  await expect(state(page)).toHaveText("Not saved");
});

test("offers unsaved work after Studio stops suddenly", async ({ page, context }) => {
  const before = await readFile(FILE, "utf8");
  await open(page);
  const copy = copied(page);
  await setSeed(page, "31");
  await copy;
  await crash();
  await page.close();
  await start();

  const again = await context.newPage();
  await open(again);
  await expect(again.getByRole("heading", { level: 1 })).toHaveText("You have unsaved work in this song");
  expect(await readFile(FILE, "utf8")).toBe(before);
  await again.getByRole("button", { name: "Restore my work" }).click();
  await expect(again.getByLabel("Seed")).toHaveValue("31");
  await expect(state(again)).toHaveText("Not saved");
  await again.getByRole("button", { name: "Save" }).click();
  await expect(state(again)).toHaveText("Saved");
  expect(await readFile(FILE, "utf8")).toBe(before.replace("seed:   7 ", "seed:   31 "));

  await open(again);
  await expect(again.getByLabel("Seed")).toHaveValue("31");
});

test("discards unsaved work when asked", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await open(page);
  const copy = copied(page);
  await setSeed(page, "31");
  await copy;
  await open(page);
  await page.getByRole("button", { name: "Discard my work" }).click();
  await expect(page.getByLabel("Seed")).toHaveValue("7");
  await open(page);
  await expect(page.getByLabel("Seed")).toHaveValue("7");
});

test("shows both versions when the file changed as well", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await open(page);
  const copy = copied(page);
  await setSeed(page, "31");
  await copy;
  const theirs = (await readFile(FILE, "utf8")).replace("seed:   7 ", "seed:   99 ");
  await writeFile(FILE, theirs);
  await open(page);
  await expect(page.getByTestId("disk-version")).toContainText("seed:   99");
  await expect(page.getByTestId("local-version")).toContainText("seed:   31");
  expect(await readFile(FILE, "utf8")).toBe(theirs);
  await page.getByRole("button", { name: "Restore my work" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(state(page)).toHaveText("Saved");
  expect(await readFile(FILE, "utf8")).toContain("seed:   31");
});

test("goes on editing while Studio is away, and saves when it is back", async ({ page }) => {
  await open(page);
  await expect(page.getByLabel("Position")).toBeEnabled();
  await crash();
  await setSeed(page, "31");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(state(page)).toContainText("Studio is not answering");
  await page.getByLabel("Scale").selectOption("dorian");
  await expect(page.getByLabel("Scale")).toHaveValue("dorian");
  // The new Studio has another launch token, which the open page has to pick up.
  await start();
  await expect.poll(() => readFile(FILE, "utf8"), { timeout: 15_000 }).toContain("seed:   31");
  // What came after pressing Save is still the user's to save.
  await expect(state(page)).toHaveText("Not saved");
  expect(await readFile(FILE, "utf8")).toContain("minor_pentatonic");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(state(page)).toHaveText("Saved");
  expect(await readFile(FILE, "utf8")).toContain("dorian");
});

test("two tabs: the second save asks, and either version can win", async ({ page, context }) => {
  await open(page);
  const other = await context.newPage();
  await open(other);
  await expect(other.getByLabel("Seed")).toHaveValue("7");
  await setSeed(page, "11");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(state(page)).toHaveText("Saved");

  await setSeed(other, "22");
  await other.getByRole("button", { name: "Save" }).click();
  const conflict = other.getByRole("dialog", { name: "Changed on disk" });
  await expect(conflict.getByTestId("disk-version")).toContainText("seed:   11");
  await expect(conflict.getByTestId("local-version")).toContainText("seed:   22");
  await conflict.getByRole("button", { name: "Use the version on disk" }).click();
  await expect(other.getByLabel("Seed")).toHaveValue("11");
  await expect(state(other)).toHaveText("Saved");
  // Nothing is lost by choosing: undo has the other version.
  await other.getByRole("button", { name: "Undo" }).click();
  await expect(other.getByLabel("Seed")).toHaveValue("22");
  await other.getByRole("button", { name: "Save" }).click();
  await expect(state(other)).toHaveText("Saved");

  await setSeed(page, "33");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Overwrite with mine" }).click();
  await expect(state(page)).toHaveText("Saved");
  expect(await readFile(FILE, "utf8")).toContain("seed:   33");
});

test("does not open a changed file that has a mistake", async ({ page }) => {
  await open(page);
  await setSeed(page, "22");
  await writeFile(FILE, "version: 1\nseed: x\n");
  await page.getByRole("button", { name: "Save" }).click();
  const conflict = page.getByRole("dialog", { name: "Changed on disk" });
  await expect(conflict).toContainText("The version on disk has a mistake");
  await expect(conflict.getByRole("button", { name: "Use the version on disk" })).toBeDisabled();
  await conflict.getByRole("button", { name: "Overwrite with mine" }).click();
  await expect(state(page)).toHaveText("Saved");
  expect(await readFile(FILE, "utf8")).toContain("seed:   22");
});

test("asks before the page closes with unsaved work", async ({ page }) => {
  await open(page);
  await setSeed(page, "31");
  const asked = page.waitForEvent("dialog");
  void page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await expect(page.getByLabel("Seed")).toHaveValue("31");
});

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

const STUDIO = "http://127.0.0.1:4425/";
const WORKSPACE = path.resolve(".e2e-songs");

test.describe.configure({ mode: "serial" });

test("creates a song, changes it, saves it and opens it again", async ({ page }) => {
  await page.goto(STUDIO);
  await page.getByRole("button", { name: "+ New song" }).click();
  const dialog = page.getByRole("dialog", { name: "New song" });
  await dialog.getByLabel("Title").fill("First light");
  await expect(dialog.getByLabel("Folder")).toHaveValue("first-light");
  await dialog.getByRole("button", { name: "Create song" }).click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("First light");
  await expect(page.getByTestId("song-part")).toHaveCount(3);
  await expect(page.getByTestId("save-state")).toHaveText("Saved");

  const file = path.join(WORKSPACE, "first-light/track.score.yml");
  const before = await readFile(file, "utf8");
  await page.getByLabel("Tempo beats per minute").fill("96");
  await page.getByLabel("Tempo beats per minute").press("Enter");
  await expect(page.getByTestId("save-state")).toHaveText("Not saved");
  await page.getByLabel("Scale").selectOption("dorian");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  expect(await readFile(file, "utf8")).toBe(
    before.replace("bpm: 120", "bpm: 96").replace("mode: minor_pentatonic", "mode: dorian"),
  );

  await page.getByRole("link", { name: "Flipbook Studio home" }).click();
  await page.getByTestId("song-card").filter({ hasText: "First light" }).getByRole("link").click();
  await expect(page.getByLabel("Tempo beats per minute")).toHaveValue("96");
  await expect(page.getByLabel("Scale")).toHaveValue("dorian");
});

test("keeps comments and spacing, and saves a number still being typed with the keyboard", async ({
  page,
}) => {
  const file = path.join(WORKSPACE, "my-song/track.score.yml");
  const before = await readFile(file, "utf8");
  await page.goto(STUDIO);
  await page.getByRole("link", { name: "Morning song" }).click();
  await page.getByLabel("Seed", { exact: true }).fill("12");
  await page.getByLabel("Seed", { exact: true }).press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  await expect.poll(() => readFile(file, "utf8")).toBe(before.replace("seed:   7 ", "seed:   12 "));
});

test("explains a value it cannot use and keeps the last good one", async ({ page }) => {
  await page.goto(STUDIO);
  await page.getByRole("link", { name: "Morning song" }).click();
  await page.getByLabel("Length seconds").fill("301");
  await page.getByLabel("Length seconds").press("Enter");
  await expect(page.getByRole("alert")).toContainText("at most 300");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  await page.getByLabel("Length seconds").press("Escape");
  await expect(page.getByLabel("Length seconds")).toHaveValue("8");
});

test("does not flatten a song that changes its tempo", async ({ page }) => {
  await page.goto(STUDIO);
  await page.getByTestId("song-card").filter({ hasText: "changes" }).getByRole("link").click();
  await expect(page.getByTestId("tempo-changes")).toHaveText("100 from beat 0, 140 from beat 8");
});

test("warns before leaving unsaved changes, and never saves over another program's", async ({ page }) => {
  const file = path.join(WORKSPACE, "my-song/track.score.yml");
  await page.goto(STUDIO);
  await page.getByRole("link", { name: "Morning song" }).click();
  await page.getByLabel("Seed", { exact: true }).fill("5");
  await page.getByLabel("Seed", { exact: true }).press("Enter");
  const theirs = `${await readFile(file, "utf8")}# from another program\n`;
  await writeFile(file, theirs);
  await page.getByRole("button", { name: "Save" }).click();
  const conflict = page.getByRole("dialog", { name: "Changed on disk" });
  await expect(conflict.getByTestId("disk-version")).toContainText("# from another program");
  await conflict.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Not saved");
  expect(await readFile(file, "utf8")).toBe(theirs);
  await page.getByRole("link", { name: "Flipbook Studio home" }).click();
  await expect(page.getByRole("dialog", { name: "Unsaved changes" })).toBeVisible();
  await page.getByRole("button", { name: "Stay" }).click();
  await expect(page.getByLabel("Seed", { exact: true })).toHaveValue("5");
});

test("shows the line of a mistake, and opens the song once it is fixed", async ({ page }) => {
  const file = path.join(WORKSPACE, "broken.score.yml");
  const before = await readFile(file, "utf8");
  await page.goto(STUDIO);
  await page.getByTestId("song-card").filter({ hasText: "broken" }).getByRole("link").click();
  const broken = page.getByTestId("song-broken");
  await expect(broken).toContainText("line 3");
  await expect(broken).toContainText("duration: 900");
  expect(await readFile(file, "utf8")).toBe(before);
  await writeFile(file, before.replace("duration: 900", "duration: 9"));
  await expect(page.getByLabel("Length seconds")).toHaveValue("9");
});

test("plays, jumps, repeats, changes the tempo while playing, and stops", async ({ page }) => {
  await page.goto(STUDIO);
  await page.getByTestId("song-card").filter({ hasText: "band" }).getByRole("link").click();
  const position = page.getByLabel("Position");
  await expect(position).toBeEnabled();
  const now = async () => Number(await position.inputValue());

  await page.getByRole("heading", { level: 1 }).click();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await expect.poll(now).toBeGreaterThan(0.3);

  await position.fill("8");
  await expect.poll(now).toBeGreaterThan(8.2);

  await page.getByRole("combobox", { name: "from bar" }).selectOption("2");
  await page.getByRole("combobox", { name: "to bar" }).selectOption("2");
  await page.getByLabel("Repeat").check();
  await expect(page.getByTestId("song-position")).toContainText("Bar 2,");
  // Longer than one bar, so it went round at least once.
  await page.waitForTimeout(2600);
  await expect(page.getByTestId("song-position")).toContainText("Bar 2,");

  await page.getByLabel("Tempo beats per minute").fill("150");
  await page.getByLabel("Tempo beats per minute").press("Space");
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await page.getByLabel("Tempo beats per minute").fill("150");
  await page.getByLabel("Tempo beats per minute").press("Enter");
  // At 150 beats a minute, the second bar is from 1.6 to 3.2 seconds. At the old tempo it starts at
  // 2.29, so an earlier place shows that the new sound plays.
  await expect(position).toHaveAttribute("max", "16");
  await expect.poll(now, { intervals: [50] }).toBeLessThan(2.28);
  await expect(page.getByTestId("song-position")).toContainText("Bar 2,");

  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
  const stopped = await now();
  await page.waitForTimeout(200);
  expect(await now()).toBe(stopped);
  await page.getByLabel("Repeat").uncheck();
  await page.getByRole("button", { name: "Back to start" }).click();
  expect(await now()).toBe(0);
  await position.press("ArrowRight");
  await expect(page.getByTestId("song-position")).toContainText("Bar 1, beat 2");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
});

test("says why there is no sound, and still edits", async ({ page }) => {
  await page.addInitScript(() => {
    window.AudioContext = class {
      constructor() {
        throw new Error("no audio");
      }
    } as unknown as typeof AudioContext;
  });
  await page.goto(STUDIO);
  await page.getByTestId("song-card").filter({ hasText: "band" }).getByRole("link").click();
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("alert")).toContainText("could not start the sound");
  await page.getByLabel("Seed", { exact: true }).fill("77");
  await page.getByLabel("Seed", { exact: true }).press("Enter");
  await expect(page.getByTestId("save-state")).toHaveText("Not saved");
});

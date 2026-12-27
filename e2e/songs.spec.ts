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
  await page.getByLabel("Tempo").fill("96");
  await page.getByLabel("Tempo").press("Enter");
  await expect(page.getByTestId("save-state")).toHaveText("Not saved");
  await page.getByLabel("Scale").selectOption("dorian");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  expect(await readFile(file, "utf8")).toBe(
    before.replace("bpm: 120", "bpm: 96").replace("mode: minor_pentatonic", "mode: dorian"),
  );

  await page.getByRole("link", { name: "Flipbook Studio home" }).click();
  await page.getByTestId("song-card").filter({ hasText: "First light" }).getByRole("link").click();
  await expect(page.getByLabel("Tempo")).toHaveValue("96");
  await expect(page.getByLabel("Scale")).toHaveValue("dorian");
});

test("keeps comments and spacing, and saves a number still being typed with the keyboard", async ({
  page,
}) => {
  const file = path.join(WORKSPACE, "my-song/track.score.yml");
  const before = await readFile(file, "utf8");
  await page.goto(STUDIO);
  await page.getByRole("link", { name: "Morning song" }).click();
  await page.getByLabel("Seed").fill("12");
  await page.getByLabel("Seed").press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  await expect.poll(() => readFile(file, "utf8")).toBe(before.replace("seed:   7 ", "seed:   12 "));
});

test("explains a value it cannot use and keeps the last good one", async ({ page }) => {
  await page.goto(STUDIO);
  await page.getByRole("link", { name: "Morning song" }).click();
  await page.getByLabel("Length").fill("90");
  await page.getByLabel("Length").press("Enter");
  await expect(page.getByRole("alert")).toContainText("at most 60");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  await page.getByLabel("Length").press("Escape");
  await expect(page.getByLabel("Length")).toHaveValue("8");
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
  await page.getByLabel("Seed").fill("5");
  await page.getByLabel("Seed").press("Enter");
  const theirs = `${await readFile(file, "utf8")}# from another program\n`;
  await writeFile(file, theirs);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("changed outside Studio");
  await expect(page.getByTestId("save-state")).toHaveText("Not saved");
  expect(await readFile(file, "utf8")).toBe(theirs);
  await page.getByRole("link", { name: "Flipbook Studio home" }).click();
  await expect(page.getByRole("dialog", { name: "Unsaved changes" })).toBeVisible();
  await page.getByRole("button", { name: "Stay" }).click();
  await expect(page.getByLabel("Seed")).toHaveValue("5");
});

test("shows the line of a mistake, and opens the song once it is fixed", async ({ page }) => {
  const file = path.join(WORKSPACE, "broken.score.yml");
  const before = await readFile(file, "utf8");
  await page.goto(STUDIO);
  await page.getByTestId("song-card").filter({ hasText: "broken" }).getByRole("link").click();
  const broken = page.getByTestId("song-broken");
  await expect(broken).toContainText("line 3");
  await expect(broken).toContainText("duration: 90");
  expect(await readFile(file, "utf8")).toBe(before);
  await writeFile(file, before.replace("duration: 90", "duration: 9"));
  await expect(page.getByLabel("Length")).toHaveValue("9");
});

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createEngine, parseScore } from "@flipbook-md/score/browser";
import { ownStudio } from "./own-studio";

// US-83: the tempo of a song is a line on the timeline.

const studio = ownStudio(4436);
const CHANGES = path.join(studio.workspace, "changes.score.yml");
test.beforeEach(studio.fresh);
test.afterEach(studio.crash);

const engine = createEngine(
  await readFile(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
);

async function open(page: Page, title: string) {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(studio.url);
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByLabel("Position")).toBeEnabled();
}
const points = (page: Page) => page.getByTestId("tempo-point");
const names = (page: Page) => points(page).evaluateAll((all) => all.map((one) => one.ariaLabel));
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const fields = (page: Page) => page.getByTestId("tempo-fields");
const alert = (page: Page) => page.getByTestId("timeline").getByRole("alert");
const save = async (page: Page, file = CHANGES) => {
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  return parseScore(await readFile(file, "utf8")).score!;
};
async function fill(page: Page, label: string, value: string) {
  await fields(page).getByLabel(label, { exact: true }).fill(value);
  await page.keyboard.press("Enter");
}
/** Drags a point by some pixels, slowly enough to be seen. */
async function drag(page: Page, i: number, x: number, y: number) {
  await points(page).nth(i).scrollIntoViewIfNeeded();
  const box = (await points(page).nth(i).boundingBox())!;
  const [left, top] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(left, top);
  await page.mouse.down();
  for (let step = 1; step <= 6; step++) await page.mouse.move(left + (x * step) / 6, top + (y * step) / 6);
  await page.mouse.up();
}

test("adds, changes and removes tempos, and every bar stays where it is heard", async ({ page }) => {
  await open(page, "changes");
  expect(await names(page)).toEqual([
    "Tempo 1 of 2: 100 beats per minute, from bar 1, beat 1",
    "Tempo 2 of 2: 140 beats per minute, reached little by little at bar 3, beat 1",
  ]);
  // The marker is at the start, which has a tempo already, so the next free bar gets one.
  await button(page, "Add a tempo change").click();
  await expect(points(page)).toHaveCount(3);
  await expect(fields(page).getByLabel("On beat", { exact: true })).toHaveValue("5");
  await expect(fields(page).getByLabel("Beats per minute", { exact: true })).toHaveValue("120");
  await fill(page, "Beats per minute", "200");
  await fields(page).getByLabel("Change").selectOption({ label: "At once" });
  await fill(page, "On beat", "7");
  let song = await save(page);
  expect(song.tempo).toEqual([
    { beat: 0, bpm: 100, curve: "step" },
    { beat: 6, bpm: 200, curve: "step" },
    { beat: 8, bpm: 140, curve: "linear" },
  ]);
  expect(await readFile(CHANGES, "utf8")).toContain("  - { beat: 8, bpm: 140, curve: linear }\n");

  // A click on a bar goes to the time when the engine plays it.
  const { plan } = await engine;
  const { beatTimes } = plan(song);
  const ruler = page.getByTestId("timeline-ruler");
  const space = (await ruler.boundingBox())!;
  const track = (await page.locator(".track-space").boundingBox())!;
  expect(space.width).toBe(track.width);
  await expect
    .poll(async () => {
      const last = (await points(page).nth(2).boundingBox())!;
      const beat = (last.x + last.width / 2 - space.x) / 8;
      await ruler.click({ position: { x: 12 * beat + 1, y: 10 } });
      return Math.abs(Number(await page.getByLabel("Position").inputValue()) - beatTimes[12]!);
    })
    .toBeLessThan(0.05);
  await expect(page.getByTestId("song-position")).toContainText("Bar 4, beat 1");

  await button(page, "Remove tempo change").click();
  await expect(points(page)).toHaveCount(2);
  song = await save(page);
  expect(song.tempo.map(({ beat }) => beat)).toEqual([0, 8]);
});

test("drags a tempo in one direction at a time, as one step", async ({ page }) => {
  await open(page, "changes");
  const before = await names(page);
  const width = (await page.locator(".track-space").boundingBox())!.width;
  const left = async (i: number) =>
    Number.parseFloat((await points(page).nth(i).getAttribute("style"))!.slice(5));
  const beat = (await left(1)) / 8;
  expect(width / beat).toBeGreaterThan(16);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await drag(page, 1, beat * 2.2, 6);
  await expect(points(page).nth(1)).toHaveAccessibleName(/140 beats per minute.*bar 3, beat 3$/);
  await button(page, "Undo").click();
  expect(await names(page)).toEqual(before);
  await drag(page, 1, 3, 20);
  await expect(points(page).nth(1)).toHaveAccessibleName(/bar 3, beat 1$/);
  await expect(points(page).nth(1)).not.toHaveAccessibleName(/140/);
  await button(page, "Undo").click();
  expect(await names(page)).toEqual(before);
  // It stops at the fastest tempo, and the first one never moves away from the start.
  await drag(page, 1, 0, -400);
  await expect(points(page).nth(1)).toHaveAccessibleName(/300 beats/);
  await expect(alert(page)).toHaveText("Use a tempo from 20 to 300 beats per minute.");
  await button(page, "Undo").click();
  await drag(page, 0, 80, 0);
  await expect(alert(page)).toContainText("The first tempo stays at the start");
  expect(await names(page)).toEqual(before);
  // An empty place gets a new one.
  await page.getByTestId("tempo-line").dblclick({ position: { x: beat * 12.5, y: 60 } });
  await expect(points(page).nth(2)).toHaveAccessibleName(
    "Tempo 3 of 3: 140 beats per minute, from bar 4, beat 1",
  );
});

test("works with the keyboard, and keeps the last good tempo", async ({ page }) => {
  await open(page, "changes");
  await points(page).nth(1).focus();
  for (const key of ["ArrowRight", "Shift+ArrowUp", "ArrowDown"]) await page.keyboard.press(key);
  await expect(points(page).nth(1)).toHaveAccessibleName(/149 beats per minute.*bar 3, beat 2$/);
  await expect(page.getByTestId("timeline-said")).toContainText("Tempo 2 of 2: 149");
  await page.keyboard.press("Shift+ArrowLeft");
  await expect(points(page).nth(1)).toHaveAccessibleName(/bar 2, beat 2$/);
  for (let i = 0; i < 4; i++) await button(page, "Undo").click();
  await expect(button(page, "Undo")).toBeDisabled();

  for (const wrong of ["19", "301"]) {
    await points(page).nth(1).click();
    await fill(page, "Beats per minute", wrong);
    await expect(alert(page)).toHaveText("Use a tempo from 20 to 300 beats per minute.");
    await expect(points(page).nth(1)).toHaveAccessibleName(/140 beats/);
    await page.keyboard.press("Escape");
  }
  await points(page).nth(0).focus();
  for (const key of ["ArrowRight", "Delete"]) {
    await page.keyboard.press(key);
    await expect(alert(page)).toContainText("The first tempo stays at the start");
  }
  await points(page).nth(1).focus();
  await page.keyboard.press("Delete");
  await expect(points(page)).toHaveCount(1);
  await expect(points(page).first()).toBeFocused();
  await expect(alert(page)).toHaveCount(0);
  // With one tempo, the field above is back.
  await expect(page.getByLabel("Tempo beats per minute")).toHaveValue("100");
});

test("shows a song with 64 tempos", async ({ page }) => {
  const all = Array.from({ length: 64 }, (_, i) => `{ beat: ${i * 2}, bpm: ${i % 2 ? 240 : 60} }`);
  const text = await readFile(CHANGES, "utf8");
  await writeFile(
    CHANGES,
    text.replace(/tempo:\n.*\n.*\n/, `tempo: [${all.join(", ")}]\n`).replace("duration: 12", "duration: 90"),
  );
  await open(page, "changes");
  await expect(points(page)).toHaveCount(64);
  await button(page, "Add a tempo change").click();
  await expect(alert(page)).toHaveText("A song can have at most 64 tempos. Remove one first.");
  await button(page, "Zoom in").click();
  await drag(page, 1, 0, 15);
  await expect(points(page).nth(1)).not.toHaveAccessibleName(/240/);
  expect((await save(page)).tempo).toHaveLength(64);
});

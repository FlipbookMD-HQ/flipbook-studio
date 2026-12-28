import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createEngine } from "@flipbook-md/score/browser";
import { fileURLToPath } from "node:url";
import { ownStudio } from "./own-studio";

// US-81: a part is built from rules, and its notes are seen and heard.

const studio = ownStudio(4427);
const FILE = path.join(studio.workspace, "my-song/track.score.yml");
test.beforeAll(studio.fresh);
test.afterAll(studio.crash);

const open = async (page: Page, title = "Morning song") => {
  await page.goto(studio.url);
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByTestId("pattern-summary")).toBeVisible();
};
/** Some names end with a unit. */
const field = (page: Page, name: string) =>
  page.getByRole("textbox", { name: new RegExp(`^${name}( (beats|steps|octaves|times))?$`) });
const type = async (page: Page, name: string, value: string) => {
  await field(page, name).fill(value);
  await field(page, name).press("Enter");
};
const slider = (page: Page, name: string) => page.getByRole("slider", { name: `${name} slider` });
const notes = (page: Page) =>
  page.locator(".pattern-note").evaluateAll((all) =>
    all.map((note) => ({
      x: Number(note.getAttribute("x")),
      pitch: Number(note.getAttribute("data-pitch")),
    })),
  );
const pitches = async (page: Page) => (await notes(page)).map((note) => note.pitch).join(" ");
const summary = (page: Page) => page.getByTestId("pattern-summary");
/** Where notes start, in beats: 8 seconds at 120 beats per minute. */
const beats = async (page: Page) => {
  const width = Number(await page.locator(".pattern svg").getAttribute("width"));
  return (await notes(page)).map(({ x }) => Math.round((x / width) * 16 * 1e4) / 1e4);
};

const engine = createEngine(
  await readFile(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
);

test("shows and plays a new pattern when hits and steps change", async ({ page }) => {
  await open(page);
  await expect(summary(page)).toHaveText("20 notes, from A2 to A4, in 4 bars");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByTestId("pattern-now")).toBeVisible();
  await type(page, "Hits", "4");
  await expect(summary(page)).toContainText("16 notes");
  // It went on playing, now with an even beat.
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  expect((await beats(page)).slice(0, 4)).toEqual([0, 1, 2, 3]);
  await type(page, "Steps", "8");
  await expect(summary(page)).toContainText("32 notes");
  await expect(page.getByTestId("pattern-now")).toBeVisible();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByTestId("pattern-now")).toHaveCount(0);

  await type(page, "Turn", "1");
  await expect.poll(async () => (await beats(page))[0]).toBe(0.25);
  await type(page, "Step length", "1/2");
  await expect.poll(async () => (await beats(page))[0]).toBe(0.5);
});

test("draws exactly the engine's notes for every rule", async ({ page }) => {
  await open(page);
  const check = async () => {
    await page.keyboard.press("ControlOrMeta+s");
    await expect(page.getByTestId("save-state")).toHaveText("Saved");
    const { parse, plan } = await engine;
    const wanted = plan(parse(await readFile(FILE, "utf8")).score!).notes;
    await expect.poll(() => pitches(page)).toBe(wanted.map((note) => note.pitch).join(" "));
    for (const [i, beat] of (await beats(page)).entries()) expect(beat).toBeCloseTo(wanted[i]!.time * 2, 3);
    return wanted;
  };
  const all = new Set<string>();
  const heard = async () => all.add(JSON.stringify(await check()));
  await page.getByLabel("Memory").selectOption({ label: "The last two notes" });
  await heard();
  await page.getByLabel("Melody rule").selectOption("logistic");
  await heard();
  await type(page, "Chaos", "3.2");
  await heard();
  await page.getByLabel("Melody rule").selectOption("lsystem");
  await heard();
  await type(page, "Start with", "AB+");
  await type(page, "B becomes", "AA--");
  await heard();
  await page.getByRole("button", { name: "Add a rule for C" }).click();
  await type(page, "C becomes", "B");
  await page.getByRole("button", { name: "Remove the rule for A" }).click();
  await expect(field(page, "A becomes")).toHaveCount(0);
  await type(page, "Growth", "2");
  await heard();
  await page.getByLabel("Rhythm rule").selectOption("steps");
  await heard();
  await page.getByRole("button", { name: "Step 2: rest" }).click();
  await page.getByRole("button", { name: "Step 2: hit" }).click();
  await expect(page.getByRole("button", { name: "Step 2: loud hit" })).toBeVisible();
  const colours = await page
    .locator(".step-button")
    .evaluateAll((all) => all.map((step) => getComputedStyle(step).backgroundColor));
  // Hit, loud hit and rest look different.
  expect(new Set(colours.slice(0, 3)).size).toBe(3);
  await type(page, "Steps", "12");
  await heard();
  await type(page, "Chance", "0.5");
  await type(page, "Note length", "0.3");
  await type(page, "Octave", "1");
  await heard();
  const before = await pitches(page);
  await page.getByLabel("Melody rule").selectOption("notes");
  // Written notes start as the ones that were heard.
  expect(before.startsWith((await pitches(page)).split(" ").slice(0, 8).join(" "))).toBe(true);
  await type(page, "Notes", "Bb3, C4 E4");
  await expect(field(page, "Notes")).toHaveValue("Bb3 C4 E4");
  await heard();
  expect(all.size).toBe(10);
  expect(await readFile(FILE, "utf8")).toContain("# My notes: keep this comment.");

  // Changing the kind of rule can be undone.
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel("Melody rule")).toHaveValue("lsystem");
  await expect.poll(() => pitches(page)).toBe(before);
});

test("stops at a limit, explains it, and goes on playing the last good pattern", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await studio.crash();
  await studio.fresh();
  await open(page);
  const before = await pitches(page);
  await type(page, "Hits", "17");
  await expect(page.getByRole("alert")).toHaveText("There are only 16 steps. Add steps to have more hits.");
  await expect(slider(page, "Hits")).toHaveValue("5");
  expect(await pitches(page)).toBe(before);
  await field(page, "Hits").press("Escape");

  await slider(page, "Steps").press("Home");
  await expect(field(page, "Steps")).toHaveValue("5");
  await expect(page.getByRole("alert")).toHaveText("The 5 hits need 5 steps. Lower the hits first.");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field(page, "Steps")).toHaveValue("16");

  for (const [name, value, hint] of [
    ["Step length", "17", "at most 16"],
    ["Note length", "0", "at least 0.05"],
    ["Chance", "2", "at most 1"],
    ["Octave", "5", "at most 4"],
    ["Range", "2.5", "whole number"],
    ["Turn", "x", "Type a number"],
    ["Part seed", "-1", "at least 0"],
  ] as const) {
    await type(page, name, value);
    await expect(page.getByRole("alert")).toContainText(hint);
    await field(page, name).press("Escape");
  }
  await page.getByLabel("Melody rule").selectOption("notes");
  await type(page, "Notes", "A3 H4");
  await expect(page.getByRole("alert")).toContainText("such as A2");
  await field(page, "Notes").press("Escape");

  // Only the engine can tell that this grows too much. The earlier notes stay.
  await page.getByLabel("Melody rule").selectOption("lsystem");
  await type(page, "A becomes", "AAAAAAAAAA");
  // Only A is left, so every note is the same.
  await expect(summary(page)).toContainText("all ");
  const good = await pitches(page);
  await type(page, "Growth", "12");
  await expect(page.getByRole("alert")).toContainText("Use fewer iterations");
  expect(await pitches(page)).toBe(good);
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled();
});

test("takes back a whole drag of a slider with one undo", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await studio.crash();
  await studio.fresh();
  await open(page);
  await slider(page, "Hits").scrollIntoViewIfNeeded();
  const box = (await slider(page, "Hits").boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width * 0.31, y);
  await page.mouse.down();
  for (const part of [0.4, 0.5, 0.6, 0.7, 0.8]) await page.mouse.move(box.x + box.width * part, y);
  await page.mouse.up();
  expect(Number(await field(page, "Hits").inputValue())).toBeGreaterThan(9);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(field(page, "Hits")).toHaveValue("5");
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
});

test("tries variations of one part and goes back to any of them", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await open(page, "band");
  const parts = page.getByTestId("song-part").getByRole("button");
  const other = parts.filter({ hasText: "strings" });
  const bell = parts.filter({ hasText: "bell" });
  await other.click();
  const untouched = await pitches(page);
  await bell.click();
  const seeds = page.getByRole("group", { name: "Tried since you opened the song" }).getByRole("button");
  await expect(seeds).toHaveCount(1);
  const found = [await pitches(page)];
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: "New variation" }).click();
    await expect.poll(async () => found.includes(await pitches(page))).toBe(false);
    found.push(await pitches(page));
  }
  await expect(seeds).toHaveCount(4);
  await other.click();
  expect(await pitches(page)).toBe(untouched);
  await bell.click();

  // The newest is first.
  await seeds.nth(1).click();
  await expect.poll(() => pitches(page)).toBe(found[2]);
  await expect(seeds.nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => pitches(page)).toBe(found[3]);
  await seeds.nth(2).click();
  const seed = await seeds.nth(2).innerText();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  expect(await readFile(path.join(studio.workspace, "band.score.yml"), "utf8")).toContain(`seed: ${seed}`);

  await open(page, "band");
  await bell.click();
  await expect.poll(() => pitches(page)).toBe(found[1]);
  await page.getByRole("button", { name: /Use the song's seed/ }).click();
  await expect.poll(() => pitches(page)).toBe(found[0]);
});

test("lists the notes as text", async ({ page }) => {
  page.on("dialog", (dialog) => void dialog.accept());
  await open(page);
  await page.getByText("List of notes").click();
  const list = page.getByTestId("pattern-list").getByRole("listitem");
  await expect(list).toHaveCount((await notes(page)).length);
  await expect(list.first()).toHaveText(/^Bar 1, beat 1: [A-G]#?\d$/);
  await type(page, "Hits", "0");
  await expect(page.getByTestId("pattern-empty")).toHaveText("This part plays no notes.");
});

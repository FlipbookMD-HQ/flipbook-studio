import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { parseScore } from "@flipbook-md/score/browser";
import { ownStudio } from "./own-studio";

// US-64: single notes are drawn, moved and removed by hand.

const studio = ownStudio(4442);
const FILE = path.join(studio.workspace, "my-song/track.score.yml");
test.beforeEach(studio.fresh);
test.afterEach(studio.crash);

const SIZE = 48;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const summary = (page: Page) => page.getByTestId("notes-summary");
const said = (page: Page) => page.getByTestId("notes-said");
const grid = (page: Page) => page.getByRole("application", { name: "Notes of lead" });
const chosen = (page: Page) => page.locator(".note[data-chosen]");
const field = (page: Page, name: string) =>
  page.getByRole("textbox", { name: new RegExp(`^${name}( beats)?$`) });

async function open(page: Page) {
  page.on("dialog", (dialog) => void dialog.accept());
  // Counts the notes that are played by themselves.
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    const all = window as unknown as { started: number };
    all.started = 0;
    AudioBufferSourceNode.prototype.start = function (...args) {
      all.started++;
      return start.apply(this, args);
    };
  });
  await page.goto(studio.url);
  await page.getByRole("link", { name: "Morning song" }).click();
  await expect(page.getByLabel("Position")).toBeEnabled();
}
const started = (page: Page) => page.evaluate(() => (window as unknown as { started: number }).started);
const saved = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  return parseScore(await readFile(FILE, "utf8")).score!.parts[0]!;
};
/** An open editor with these notes. */
async function withNotes(page: Page, ...lines: string[]) {
  const text = await readFile(FILE, "utf8");
  const list = lines.length ? `\n${lines.map((line) => `      - { ${line} }\n`).join("")}` : " []\n";
  await writeFile(FILE, `${text.trimEnd()}\n    notes:${list}`);
  await open(page);
  await expect(grid(page)).toBeVisible();
}
/** The middle of a cell of the grid. */
async function cell(page: Page, beat: number, name: string) {
  await grid(page).scrollIntoViewIfNeeded();
  const label = page.locator(".note-names span").getByText(name, { exact: true });
  const row = (await label.boundingBox())!;
  const left = await grid(page).evaluate((element) => element.scrollLeft);
  return { x: row.x + 44 + (beat + 0.05) * SIZE - left, y: row.y + row.height / 2 };
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 4; i++)
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 4, from.y + ((to.y - from.y) * i) / 4);
  await page.mouse.up();
}

test("turns a rule into written notes and back", async ({ page }) => {
  const before = await readFile(FILE, "utf8");
  await open(page);
  await expect(page.getByLabel("Rhythm rule")).toBeVisible();
  await button(page, "Edit the notes by hand").click();
  await expect(summary(page)).toHaveText("20 notes written by hand.");
  await expect(page.getByLabel("Rhythm rule")).toHaveCount(0);
  await expect(page.getByTestId("block")).toHaveAccessibleName("lead: notes written by hand");
  await expect(button(page, "Add a block")).toHaveCount(0);
  const part = await saved(page);
  expect(part.notes).toHaveLength(20);
  expect(part.rhythm).toMatchObject({ rule: "euclidean", pulses: 5 });

  await button(page, "Go back to the rules").click();
  const question = page.getByRole("dialog", { name: "Go back to the rules?" });
  await expect(question).toContainText("20 notes written by hand go away");
  await question.getByRole("button", { name: "Keep the notes" }).click();
  await expect(summary(page)).toBeVisible();
  await button(page, "Go back to the rules").click();
  await question.getByRole("button", { name: "Use the rules" }).click();
  await expect(page.getByTestId("pattern-summary")).toHaveText("20 notes, from A2 to A4, in 4 bars");
  await saved(page);
  expect(await readFile(FILE, "utf8")).toBe(before);
  await button(page, "Undo").click();
  await expect(summary(page)).toHaveText("20 notes written by hand.");
});

test("draws, moves and stretches notes with the mouse", async ({ page }) => {
  await withNotes(page, "beat: 0, note: A4, length: 1");
  // A click between two lines starts at the line before it.
  const at = await cell(page, 2.1, "C5");
  const silent = await started(page);
  await page.mouse.click(at.x, at.y);
  await expect.poll(() => started(page)).toBeGreaterThan(silent);
  await expect(chosen(page)).toHaveAttribute("data-name", "C5");
  await expect(said(page)).toHaveText("C5, bar 1, beat 3, 0.25 beats long");

  await drag(page, await cell(page, 3, "D5"), await cell(page, 3.9, "D5"));
  await expect(said(page)).toHaveText("D5, bar 1, beat 4, 1 beat long");
  const played = await started(page);
  await drag(page, await cell(page, 3.3, "D5"), await cell(page, 4.4, "G5"));
  await expect(said(page)).toHaveText("G5, bar 2, beat 1, 1 beat long");
  await expect.poll(() => started(page)).toBeGreaterThan(played);
  // Its end.
  const end = await cell(page, 4.88, "G5");
  await drag(page, end, { x: end.x + SIZE, y: end.y });
  await expect(said(page)).toHaveText("G5, bar 2, beat 1, 2 beats long");
  expect((await saved(page)).notes).toEqual([
    { beat: 0, pitch: 69, length: 1, strength: 0.8 },
    { beat: 2, pitch: 72, length: 0.25, strength: 0.8 },
    { beat: 4, pitch: 79, length: 2, strength: 0.8 },
  ]);

  // Every drag was one step.
  for (const text of ["4", "3", "2", "1"]) {
    await button(page, "Undo").click();
    if (Number(text) > 2) await expect(page.getByTestId("note")).toHaveCount(3);
  }
  await expect(page.getByTestId("note")).toHaveCount(1);
  await expect(button(page, "Undo")).toBeDisabled();
});

test("allows and marks a note outside the scale", async ({ page }) => {
  await withNotes(page, "beat: 0, note: A4, length: 1");
  await expect(summary(page)).toHaveText("1 note written by hand.");
  const at = await cell(page, 1, "C#5");
  await page.mouse.click(at.x, at.y);
  await expect(summary(page)).toHaveText("2 notes written by hand, 1 outside the scale.");
  await expect(chosen(page)).toHaveAttribute("data-outside", "true");
  await expect(said(page)).toContainText("C#5, outside the scale");
  await expect(page.getByText("It is outside the scale.")).toBeVisible();
});

test("does everything with the keyboard", async ({ page }) => {
  await withNotes(page);
  await grid(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(said(page)).toHaveText("A4, bar 1, beat 1.25");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(summary(page)).toHaveText("2 notes written by hand.");
  await expect(said(page)).toHaveText("A4, bar 1, beat 1.25, 0.25 beats long");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(said(page)).toHaveText("A#3, outside the scale, bar 1, beat 1.5, 0.5 beats long");
  await page.keyboard.press("p");
  await expect(said(page)).toHaveText("A4, bar 1, beat 1, 0.25 beats long");
  await page.keyboard.press("Shift+n");
  await expect(chosen(page)).toHaveCount(2);
  await page.keyboard.press("d");
  await expect(summary(page)).toContainText("4 notes");
  await expect(chosen(page)).toHaveCount(2);
  expect((await saved(page)).notes!.map(({ beat }) => beat)).toEqual([0, 0.5, 1, 1.5]);
  await page.keyboard.press("Delete");
  await expect(summary(page)).toContainText("2 notes");
  await page.keyboard.press("ControlOrMeta+a");
  await expect(chosen(page)).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(chosen(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(summary(page)).toContainText("4 notes");
});

test("a held key is one step", async ({ page }) => {
  await withNotes(page, "beat: 0, note: A4, length: 1");
  await grid(page).focus();
  await page.keyboard.press("n");
  for (let i = 0; i < 6; i++) await page.keyboard.down("ArrowRight");
  await page.keyboard.up("ArrowRight");
  await expect(said(page)).toHaveText("A4, bar 1, beat 2.5, 1 beat long");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(button(page, "Undo")).toBeDisabled();
  expect((await saved(page)).notes![0]!.beat).toBe(0);
});

test("changes one note with numbers, and the strength of several", async ({ page }) => {
  await withNotes(page, "beat: 0, note: A4, length: 1", "beat: 2, note: C5, length: 1");
  await grid(page).focus();
  await page.keyboard.press("n");
  await field(page, "Note name").fill("H4");
  await field(page, "Note name").press("Enter");
  await expect(page.getByRole("alert")).toContainText("such as C4 or Bb3");
  await field(page, "Note name").fill("Bb3");
  await field(page, "Note name").press("Enter");
  await field(page, "Starts on beat").fill("2.5");
  await field(page, "Starts on beat").press("Enter");
  await field(page, "Lasts").fill("1/2");
  await field(page, "Lasts").press("Enter");
  // Shift and a drag over an empty place choose what is inside.
  const [from, to] = [await cell(page, 0.5, "D5"), await cell(page, 3.5, "A3")];
  await page.keyboard.down("Shift");
  await drag(page, from, to);
  await page.keyboard.up("Shift");
  await expect(chosen(page)).toHaveCount(2);
  await field(page, "Strength").fill("0.4");
  await field(page, "Strength").press("Enter");
  expect((await saved(page)).notes).toEqual([
    { beat: 1.5, pitch: 58, length: 0.5, strength: 0.4 },
    { beat: 2, pitch: 72, length: 1, strength: 0.4 },
  ]);
});

test("says what is not heard after the song got shorter", async ({ page }) => {
  await withNotes(page, "beat: 0, note: A4, length: 1", "beat: 12, note: C5, length: 1");
  await page
    .getByRole("textbox", { name: /^Length/ })
    .first()
    .fill("4");
  await page
    .getByRole("textbox", { name: /^Length/ })
    .first()
    .press("Enter");
  await expect(summary(page)).toContainText("1 note after the end of the song is not heard.");
  await expect(page.getByTestId("song-lost")).toContainText("1 note after that is no longer heard");
  expect((await saved(page)).notes).toHaveLength(2);
});

test("stays quick with 4,000 notes, and explains a part with more", async ({ page }) => {
  test.slow();
  const text = await readFile(FILE, "utf8");
  const fast = text
    .replace("duration: 8", "duration: 300")
    .replace("pulses: 5, steps: 16", "pulses: 1, steps: 1, step: 0.125");
  await writeFile(FILE, fast);
  await open(page);
  await button(page, "Edit the notes by hand").click();
  await expect(page.getByRole("alert")).toContainText("This part plays 4,800 notes, and up to 4,000");
  await page
    .getByRole("textbox", { name: /^Length/ })
    .first()
    .fill("250");
  await page
    .getByRole("textbox", { name: /^Length/ })
    .first()
    .press("Enter");
  await button(page, "Edit the notes by hand").click();
  await expect(summary(page)).toContainText("4,000 notes written by hand.");
  // Only the ones in view are on the page.
  expect(await page.getByTestId("note").count()).toBeLessThan(400);
  await grid(page).focus();
  await page.keyboard.press("n");
  await page.keyboard.press("ArrowUp");
  await expect(summary(page)).toContainText("outside the scale");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("4000");
});

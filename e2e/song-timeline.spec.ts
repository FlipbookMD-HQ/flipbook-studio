import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { createEngine, parseScore } from "@flipbook-md/score/browser";
import { ownStudio } from "./own-studio";

// US-65: a song is arranged from blocks on a timeline.

const studio = ownStudio(4429);
const MINE = path.join(studio.workspace, "my-song/track.score.yml");
const BAND = path.join(studio.workspace, "band.score.yml");
test.beforeEach(studio.fresh);
test.afterEach(studio.crash);

const engine = createEngine(
  await readFile(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
);

async function open(page: Page, title: string, timeout = 5000) {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(studio.url);
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByLabel("Position")).toBeEnabled({ timeout });
}
const block = (page: Page, name: string | RegExp) =>
  page.getByTestId("timeline").getByRole("button", { name }).and(page.getByTestId("block"));
const names = (page: Page) =>
  page.getByTestId("block").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
const partNames = (page: Page) => page.getByTestId("song-part").locator("strong").allInnerTexts();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const said = (page: Page) => page.getByTestId("timeline-said");
const save = async (page: Page, file = MINE) => {
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  return parseScore(await readFile(file, "utf8")).score!;
};
/** Drags from a place in the block, given as a share of its width, by some beats. */
async function drag(page: Page, target: ReturnType<typeof block>, from: number, beats: number) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const space = (await page.locator(".track-space").boundingBox())!;
  const beat = space.width / 16;
  const x = Math.min(box.x + box.width - 2, Math.max(box.x + 2, box.x + box.width * from));
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(x + (beats * beat * i) / 5, y);
  await page.mouse.up();
}

test("shows every part with bars that match what is heard", async ({ page }) => {
  await open(page, "band");
  await expect(page.getByTestId("track")).toHaveCount(6);
  expect(await partNames(page)).toEqual(["kick", "snare", "hat", "bass", "strings", "bell"]);
  expect((await names(page))[0]).toBe("kick: 28 beats from bar 1, beat 1");
  const { parse, plan } = await engine;
  const { notes } = plan(parse(await readFile(BAND, "utf8")).score!);
  await expect(page.locator(".track-drawing")).toHaveAttribute("data-notes", String(notes.length));

  // The tempo rises, so the same distance is less time later in the song.
  await open(page, "changes");
  const ruler = page.getByTestId("timeline-ruler");
  const box = (await ruler.boundingBox())!;
  const song = parse(await readFile(path.join(studio.workspace, "changes.score.yml"), "utf8")).score!;
  const { beatTimes, endBeat } = plan(song);
  const beat = box.width / Math.ceil(endBeat);
  for (const wanted of [4, 8, 16]) {
    await ruler.click({ position: { x: wanted * beat + 1, y: 10 } });
    await expect(page.getByTestId("song-position")).toContainText(`Bar ${wanted / 4 + 1}, beat 1`);
    const time = Number(await page.getByLabel("Position").inputValue());
    expect(Math.abs(time - beatTimes[wanted]!)).toBeLessThan(0.05);
    const marker = (await page.getByTestId("timeline-marker").boundingBox())!;
    expect(Math.abs(marker.x - box.x - wanted * beat)).toBeLessThan(3);
  }

  const before = box.width;
  await button(page, "Zoom in").click();
  await button(page, "Zoom in").click();
  expect((await ruler.boundingBox())!.width).toBeCloseTo(before * 2.25, 0);
  // It zooms around the marker, so that stays in view.
  const view = (await page.locator(".track-view").boundingBox())!;
  const marker = (await page.getByTestId("timeline-marker").boundingBox())!;
  expect(marker.x).toBeGreaterThanOrEqual(view.x);
  expect(marker.x).toBeLessThanOrEqual(view.x + view.width);
  await button(page, "Whole song").click();
  expect((await ruler.boundingBox())!.width).toBeCloseTo(before, 0);
});

test("drags blocks and their edges to whole beats while the song plays", async ({ page }) => {
  await open(page, "Morning song");
  const summary = page.getByTestId("pattern-summary");
  await expect(summary).toHaveText("20 notes, from A2 to A4, in 4 bars");
  await page.getByRole("button", { name: "Play" }).click();
  // The end, by a bit more than eight beats.
  await drag(page, block(page, /^lead/), 1, -8.3);
  await expect(block(page, "lead: 8 beats from bar 1, beat 1")).toBeVisible();
  await expect(summary).toContainText("10 notes");
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  // The start, and then the whole block.
  await drag(page, block(page, /^lead/), 0, 4.2);
  await expect(block(page, "lead: 4 beats from bar 2, beat 1")).toBeVisible();
  await drag(page, block(page, /^lead/), 0.5, 30);
  await expect(block(page, "lead: 4 beats from bar 4, beat 1")).toBeVisible();
  await expect(said(page)).toHaveText("lead: 4 beats from bar 4, beat 1");
  const { from, to } = (await save(page)).parts[0]!;
  expect([from, to]).toEqual([12, 16]);
  expect(await readFile(MINE, "utf8")).toContain("- id: lead   # the tune\n    from: 12\n    to: 16\n");

  // Each drag is one step.
  for (const name of [
    "lead: 4 beats from bar 2, beat 1",
    "lead: 8 beats from bar 1, beat 1",
    "lead: 16 beats from bar 1, beat 1",
  ]) {
    await page.keyboard.press("ControlOrMeta+z");
    await expect(block(page, name)).toBeVisible();
  }
  await expect(button(page, "Undo")).toBeDisabled();
});

test("a part rests and comes back with the same phrase, with only the keyboard", async ({ page }) => {
  await open(page, "Morning song");
  await button(page, "Add a block").click();
  await expect(page.getByRole("alert")).toContainText("no room for another block");
  await block(page, /^lead/).focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+ArrowLeft");
  await expect(said(page)).toHaveText("lead: 4 beats from bar 1, beat 1");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await button(page, "Copy block").focus();
  await page.keyboard.press("Enter");
  await expect(said(page)).toHaveText("lead, block 2 of 2: 4 beats from bar 2, beat 1");
  await block(page, /block 2 of 2/).focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect(said(page)).toHaveText("lead, block 2 of 2: 4 beats from bar 3, beat 1");
  // It keeps the focus, and stops at the block before it.
  for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowLeft");
  await expect(said(page)).toHaveText("lead, block 2 of 2: 4 beats from bar 2, beat 1");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");

  const { notes } = (await engine).plan(await save(page));
  const phrase = (from: number) =>
    notes
      .filter((note) => note.time >= from - 1e-6 && note.time < from + 2)
      .map((note) => [note.pitch, Math.round((note.time - from) * 1000)]);
  expect(phrase(0).length).toBeGreaterThan(2);
  expect(phrase(4)).toEqual(phrase(0));
  expect(notes).toHaveLength(phrase(0).length * 2);
  const shown = page.getByTestId("pattern-summary");
  await expect(shown).toContainText(`${notes.length} notes`);
  expect(await readFile(MINE, "utf8")).toContain("blocks: [{ from: 0, to: 4 }, { from: 8, to: 12 }]");

  await page.keyboard.press("Alt+ArrowRight");
  await expect(said(page)).toHaveText("lead, block 2 of 2: 3 beats from bar 3, beat 2");
  await page.keyboard.press("Delete");
  await expect(said(page)).toHaveText("lead: 4 beats from bar 1, beat 1");
  expect((await save(page)).parts[0]).toMatchObject({ from: 0, to: 4 });
  expect(await readFile(MINE, "utf8")).not.toContain("blocks");

  // The fields do the same, and explain their limits.
  const last = page.getByRole("textbox", { name: "Last beat" });
  await last.fill("20");
  await last.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("Use a beat from 1 to 16.");
  await last.fill("16");
  await last.press("Enter");
  await expect(block(page, "lead: 16 beats from bar 1, beat 1")).toBeVisible();

  // The last block of the only part.
  await button(page, "Remove block").click();
  await expect(page.getByRole("dialog")).toContainText("A song needs at least one part");
  await page.getByRole("button", { name: "Keep it" }).click();
  await expect(page.getByTestId("block")).toHaveCount(1);
});

test("adds a block with a double click, and offers to remove a part without blocks", async ({ page }) => {
  await open(page, "band");
  const last = page.getByRole("textbox", { name: "Last beat" });
  await last.fill("8");
  await last.press("Enter");
  const track = page.getByTestId("track").first();
  const { width } = (await track.boundingBox())!;
  await track.dblclick({ position: { x: (width / 28) * 16.5, y: 20 } });
  await expect(block(page, "kick, block 2 of 2: 4 beats from bar 5, beat 1")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.keyboard.press("ControlOrMeta+z");
  await block(page, /^kick/).focus();
  await page.keyboard.press("Delete");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("This is the last block of kick");
  await dialog.getByRole("button", { name: "Remove kick" }).click();
  expect(await partNames(page)).toEqual(["snare", "hat", "bass", "strings", "bell"]);
  await expect(page.getByTestId("part-editor").getByRole("heading").first()).toHaveText("snare");
});

test("adds, copies, renames and removes parts, and the others sound the same", async ({ page }) => {
  await open(page, "band");
  const { parse, renderSection } = await engine;
  const sounds = async () => {
    const score = parse(await readFile(BAND, "utf8")).score!;
    return new Map(score.parts.map(({ id }) => [id, renderSection(score, id, 0, 300 * 48_000).samples]));
  };
  const before = await sounds();
  const same = async (names: Record<string, string>) => {
    await save(page, BAND);
    const now = await sounds();
    for (const [name, old] of Object.entries(names)) expect(now.get(name)).toEqual(before.get(old));
  };
  const others = { kick: "kick", snare: "snare", hat: "hat", bass: "bass", strings: "strings" };
  await page.getByTestId("song-part").getByRole("button").filter({ hasText: "bell" }).click();
  await button(page, "Copy part").click();
  expect(await partNames(page)).toEqual(["kick", "snare", "hat", "bass", "strings", "bell", "bell-2"]);
  await same({ ...others, bell: "bell", "bell-2": "bell" });

  const name = page.getByRole("textbox", { name: "Part name" });
  await name.fill("bass");
  await name.press("Enter");
  await expect(page.getByRole("alert")).toHaveText(
    'There is already a part called "bass". "bass-2" is free.',
  );
  await name.fill("chimes");
  await name.press("Enter");
  await expect(page.getByTestId("part-editor").getByRole("heading").first()).toHaveText("chimes");
  await same({ ...others, bell: "bell", chimes: "bell" });

  await button(page, "Add a part").click();
  expect((await partNames(page)).at(-1)).toBe("part");
  await expect(page.getByTestId("pattern-summary")).toBeVisible();
  await button(page, "Remove part").click();
  await page.getByTestId("song-part").getByRole("button").filter({ hasText: "bell" }).first().click();
  await button(page, "Remove part").click();
  expect(await partNames(page)).toEqual(["kick", "snare", "hat", "bass", "strings", "chimes"]);
  await same({ ...others, chimes: "bell" });
  expect(await readFile(BAND, "utf8")).toContain("# A small band made only from formulas");
});

test("scrolls smoothly with 32 parts", async ({ page }) => {
  const text = await readFile(MINE, "utf8");
  const [head] = text.split("parts:\n");
  const parts = Array.from(
    { length: 32 },
    (_, i) =>
      `  - { id: p${i}, rhythm: { rule: euclidean, pulses: 11, steps: 16 }, melody: { rule: markov } }\n`,
  );
  await writeFile(MINE, `${head!.replace("duration: 8", "duration: 60")}parts:\n${parts.join("")}`);
  // Making 32 minutes of sound takes a while, most of all next to other tests.
  await open(page, "Morning song", 20_000);
  // The names stay beside their tracks, down to the last one.
  const [name, track] = [page.getByTestId("song-part").last(), page.getByTestId("track").last()];
  expect((await name.boundingBox())!.y).toBeCloseTo((await track.boundingBox())!.y, 0);
  await expect(page.getByTestId("track")).toHaveCount(32);
  await expect(page.locator(".track-drawing")).toHaveAttribute("data-notes", /^\d{4,}$/);
  for (let i = 0; i < 3; i++) await button(page, "Zoom in").click();
  const frames = await page.locator(".track-view").evaluate(async (view) => {
    const times: number[] = [];
    let last = await new Promise<number>(requestAnimationFrame);
    for (let i = 0; i < 90; i++) {
      view.scrollLeft = i * 20;
      const now = await new Promise<number>(requestAnimationFrame);
      times.push(now - last);
      last = now;
    }
    return times.sort((a, b) => a - b);
  });
  // 60 pictures per second need one every 17 ms. A busy test computer may miss a few.
  expect(frames[Math.floor(frames.length * 0.9)]).toBeLessThan(34);
  console.log(`scrolling: median ${frames[45]!.toFixed(1)} ms, slowest ${frames.at(-1)!.toFixed(1)} ms`);
});

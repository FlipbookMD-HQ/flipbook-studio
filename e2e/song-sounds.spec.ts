import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { parseScore } from "@flipbook-md/score/browser";
import { ownStudio } from "./own-studio";

// US-63: a sound is shaped by ear and by eye.

const studio = ownStudio(4428);
const FILE = path.join(studio.workspace, "band.score.yml");
test.beforeEach(studio.fresh);
test.afterEach(studio.crash);

declare global {
  interface Window {
    /** Every sound that starts: its length and a number that changes with its samples. */
    started: { length: number; sum: number }[];
  }
}

async function open(page: Page, title = "band") {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.addInitScript(() => {
    window.started = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      const samples = this.buffer!.getChannelData(0);
      const sum = samples.reduce((all, value) => all + Math.abs(value), 0);
      window.started.push({ length: samples.length, sum });
      return start.apply(this, args);
    };
  });
  await page.goto(studio.url);
  await page.getByRole("link", { name: title }).click();
  await expect(shape(page)).toBeVisible();
  await expect(page.getByLabel("Position")).toBeEnabled();
}
const editor = (page: Page) => page.getByTestId("sound-editor");
const shape = (page: Page) => page.getByTestId("wave-shape");
const drawing = async (page: Page) => {
  await expect(page.locator(".sound-waves")).toHaveAttribute("aria-busy", "false");
  return `${await shape(page).getAttribute("points")} ${await page.getByTestId("wave-line").getAttribute("points")}`;
};
const field = (page: Page, name: string) =>
  editor(page).getByRole("textbox", { name: new RegExp(`^${name}( (seconds|Hz|semitones))?$`) });
const type = async (page: Page, name: string, value: string) => {
  await field(page, name).fill(value);
  await field(page, name).press("Enter");
};
const sounds = (page: Page) => page.getByTestId("song-sound").getByRole("button");
const choose = (page: Page, name: string) => sounds(page).filter({ hasText: name }).first().click();
const save = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  return parseScore(await readFile(FILE, "utf8")).score!;
};
const tryNote = async (page: Page) => {
  const before = await page.evaluate(() => window.started.length);
  await page.getByRole("button", { name: "Try a note" }).click();
  await expect.poll(() => page.evaluate(() => window.started.length)).toBe(before + 1);
  return page.evaluate(() => window.started.at(-1)!);
};

test("a moved control is seen and heard, on the next try and in the playing song", async ({ page }) => {
  await open(page);
  // The kick's own note, not the main note of the song.
  await expect(page.locator(".sound-try select").first().locator("option:checked")).toHaveText("A1");
  const seen = await drawing(page);
  const heard = await tryNote(page);
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  // Four sections of 4 seconds for each of the six parts.
  await expect.poll(() => page.evaluate(() => window.started.length)).toBe(25);
  const parts = await page.evaluate(() => window.started.slice(1, 7));

  await editor(page).getByRole("slider", { name: "Decay slider" }).press("End");
  await expect(field(page, "Decay")).toHaveValue("4");
  await expect.poll(() => drawing(page)).not.toBe(seen);
  await expect.poll(() => page.evaluate(() => window.started.length)).toBe(49);
  const after = await page.evaluate(() => window.started.slice(25, 31));
  // The kick is the first part. The others stay the same.
  expect(after[0]!.sum).toBeGreaterThan(parts[0]!.sum);
  expect(after.slice(1)).toEqual(parts.slice(1));
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  expect((await tryNote(page)).sum).toBeGreaterThan(heard.sum);
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();

  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => drawing(page)).toBe(seen);
});

test("no control covers another one", async ({ page }) => {
  await open(page);
  for (const width of [1280, 700, 400]) {
    await page.setViewportSize({ width, height: 900 });
    const wide = await page
      .locator(".song-value")
      .evaluateAll((all) => all.filter((field) => field.scrollWidth > field.clientWidth + 1).length);
    expect(wide).toBe(0);
  }
});

test("edits every setting of all four kinds", async ({ page }) => {
  await open(page);
  const seen = new Set<string>();
  const kind = page.getByLabel("Kind of sound");
  const shows = async (names: string[]) => {
    for (const name of names) await expect(field(page, name)).toBeVisible();
    for (const name of ["Wave 1", "Ratio", "Bend", "Mode 1", "Ringing", "Cutoff", "Narrowness"])
      if (!names.includes(name)) await expect(field(page, name)).toHaveCount(0);
    await expect(page.getByLabel("Filter")).toHaveCount(names.includes("Cutoff") ? 1 : 0);
  };
  const looksNew = async () => {
    await expect.poll(async () => seen.has(await drawing(page))).toBe(false);
    seen.add(await drawing(page));
  };
  await looksNew();
  await shows(["Wave 1", "Pitch"]);
  await page.getByRole("button", { name: "Add a wave" }).click();
  await type(page, "Wave 2", "exp(-9 * t)");
  await looksNew();
  await page.getByRole("button", { name: "Add a wave" }).click();
  await page.getByRole("button", { name: "Remove wave 1" }).click();
  await looksNew();
  await type(page, "Pitch", "12 * exp(-20 * t)");
  await looksNew();
  await type(page, "Attack", "0.02");
  await type(page, "Decay", "0.2");
  await type(page, "Sustain", "0.4");
  await type(page, "Release", "0.6");
  await looksNew();
  const envelope = { attack: 0.02, decay: 0.2, sustain: 0.4, release: 0.6 };
  const shared = { pitch: "12 * exp(-20 * t)", envelope };
  expect((await save(page)).sounds.kick).toEqual({
    kind: "additive",
    partials: ["exp(-9 * t)", 0.25],
    ...shared,
  });

  await kind.selectOption("fm");
  await shows(["Ratio", "Bend"]);
  await type(page, "Ratio", "3.5");
  await type(page, "Bend", "5 * velocity");
  await looksNew();
  expect((await save(page)).sounds.kick).toEqual({
    kind: "fm",
    ratio: 3.5,
    index: "5 * velocity",
    ...shared,
  });

  await kind.selectOption("resonator");
  await shows(["Mode 1", "Ringing"]);
  await type(page, "Mode 2", "3.1");
  await page.getByRole("button", { name: "Add a mode" }).click();
  await type(page, "Ringing", "2");
  await looksNew();
  expect((await save(page)).sounds.kick).toEqual({
    kind: "resonator",
    modes: [1, 3.1, 5.4, 6],
    decay: 2,
    ...shared,
  });

  await kind.selectOption("noise");
  await shows(["Cutoff", "Narrowness"]);
  await expect(field(page, "Cutoff")).toHaveValue("freq");
  await type(page, "Cutoff", "900");
  await editor(page).getByRole("slider", { name: "Cutoff slider" }).press("ArrowRight");
  await page.getByLabel("Filter").selectOption("high");
  await type(page, "Narrowness", "9");
  await looksNew();
  const { kick } = (await save(page)).sounds;
  expect(kick).toMatchObject({ kind: "noise", filter: "high", q: 9, ...shared });
  const { cutoff } = kick as { cutoff: number };
  expect(cutoff).toBeGreaterThan(900);
  expect(cutoff).toBeLessThan(1000);
  expect(await readFile(FILE, "utf8")).toContain("# A sine wave that falls 30 semitones in a moment.");
});

test("explains a mistake in a formula while it is typed, and keeps the last good sound", async ({ page }) => {
  await open(page);
  await choose(page, "bell");
  await expect(field(page, "Bend")).toHaveValue("3 * velocity * exp(-5 * t)");
  const alert = page.getByRole("alert");
  await page.getByText("What a formula can use").click();
  await expect(page.locator(".formula-help")).toContainText("velocity");
  const good = await drawing(page);
  const undo = page.getByRole("button", { name: "Undo" });
  for (const [formula, message] of [
    ["2 *", "The formula ends too early."],
    ["2 * tt", 'Unknown name "tt" at character 5.'],
    ["1 / t", '"1 / t" divides by zero 0.000 s into a note.'],
    [`1${" + 1".repeat(70)}`, "The formula is too long."],
  ] as const) {
    // No Enter: the mistake shows while typing. Leaving the field does not use it either.
    await field(page, "Bend").fill(formula);
    await expect(alert).toContainText(message);
    await field(page, "Bend").blur();
    await expect(field(page, "Bend")).toHaveValue(formula);
    await expect(undo).toBeDisabled();
    expect(await drawing(page)).toBe(good);
  }
  await field(page, "Bend").fill("2 * t");
  await expect(alert).toHaveCount(0);
  await field(page, "Bend").press("Escape");
  await expect(field(page, "Bend")).toHaveValue("3 * velocity * exp(-5 * t)");

  // Entered faster than it can be checked.
  await type(page, "Bend", "4 * t");
  await expect(undo).toBeEnabled();
  await expect.poll(() => drawing(page)).not.toBe(good);

  // Works for the note that is tried, but fails later in the song.
  await type(page, "Bend", "1 / (beat - 6)");
  await expect(editor(page).getByRole("alert")).toContainText("into a note");
  await expect(page.locator(".transport").getByRole("alert")).toContainText(
    "you hear the song as it was before the change",
  );
  await expect(page.getByRole("button", { name: "Play" })).toBeEnabled();
  await undo.click();
  await expect(alert).toHaveCount(0);
  await expect(field(page, "Bend")).toHaveValue("4 * t");
});

test("tells which parts share a sound, and can give one part its own", async ({ page }) => {
  await open(page);
  const users = page.getByTestId("sound-users");
  await expect(users).toContainText("Only kick uses kick.");
  await page.getByTestId("song-part").getByRole("button").filter({ hasText: "snare" }).click();
  await page.getByLabel("Plays with").selectOption("kick");
  await expect(users).toContainText("2 parts use kick: kick and snare. A change here changes all of them.");
  await expect(page.getByRole("button", { name: "Remove kick" })).toBeDisabled();
  await page.getByRole("button", { name: "Copy it for snare only" }).click();
  await expect(users).toContainText("Only snare uses kick-2.");
  await type(page, "Decay", "2");
  let score = await save(page);
  expect(score.parts.slice(0, 2).map((part) => part.sound)).toEqual(["kick", "kick-2"]);
  expect([score.sounds.kick!.envelope.decay, score.sounds["kick-2"]!.envelope.decay]).toEqual([0.35, 2]);

  await type(page, "Name", "bell");
  await expect(page.getByRole("alert")).toHaveText('There is already a sound called "bell".');
  await type(page, "Name", "thump");
  await expect(users).toContainText("Only snare uses thump.");
  await expect(sounds(page).filter({ hasText: "thump" })).toHaveAttribute("aria-pressed", "true");

  await choose(page, "snare");
  await expect(users).toContainText("No part uses snare");
  await page.getByRole("button", { name: "Remove snare" }).click();
  await expect(sounds(page)).toHaveCount(6);
  await page.getByRole("button", { name: "New sound" }).click();
  await expect(users).toContainText("No part uses sound,");
  await tryNote(page);
  score = await save(page);
  expect(Object.keys(score.sounds).sort()).toEqual(
    ["basic", "bass", "bell", "hat", "kick", "sound", "string", "thump"].sort(),
  );
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(sounds(page).filter({ hasText: "not used" })).toHaveText(/^snare/);
});

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ownStudio } from "./own-studio";

// US-82: a song of five minutes with 16 parts can be played and arranged.

const studio = ownStudio(4433);
const FILE = path.join(studio.workspace, "long.score.yml");
const KINDS = [
  "{ kind: additive, partials: [1, 0.5, 0.3], envelope: { release: 0.5 } }",
  '{ kind: fm, ratio: 2, index: "3 * exp(-3 * t)", envelope: { release: 0.5 } }',
  "{ kind: resonator, modes: [1, 2.7, 5.4], decay: 1 }",
  '{ kind: noise, filter: band, cutoff: "freq * 4", q: 2, envelope: { release: 0.3 } }',
];
/** 600 beats and about 9,600 notes. The last part has blocks. */
const LONG = `version: 1
seed: 7
duration: 300
scale: { root: A3, mode: minor_pentatonic }
sounds:
${KINDS.map((kind, i) => `  s${i}: ${kind}`).join("\n")}
parts:
${Array.from({ length: 16 }, (_, i) => {
  const blocks =
    i === 15 ? "blocks: [{ from: 0, to: 16 }, { from: 500, to: 520 }, { from: 580, to: 600 }], " : "";
  return `  - { id: p${i}, sound: s${i % 4}, gain: 0.2, ${blocks}rhythm: { rule: euclidean, pulses: ${2 + (i % 5)}, steps: 16 }, melody: { rule: markov, octaves: 2 } }`;
}).join("\n")}
`;

declare global {
  interface Window {
    /** Sections from this one on wait in `late`. */
    holdFrom: number;
    late: (() => void)[];
  }
}
test.beforeEach(async () => {
  await studio.fresh();
  await writeFile(FILE, LONG);
});
test.afterEach(studio.crash);

async function open(page: Page) {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.addInitScript(() => {
    window.holdFrom = Infinity;
    window.late = [];
    const Real = window.Worker;
    window.Worker = class extends Real {
      override set onmessage(listener: (event: MessageEvent) => void) {
        super.onmessage = (event: MessageEvent) => {
          const { type, section } = event.data as { type: string; section?: { index: number } };
          if (type === "section" && section!.index >= window.holdFrom)
            window.late.push(() => listener(event));
          else listener(event);
        };
      }
    };
  });
  await page.goto(studio.url);
  await page.getByRole("link", { name: "long" }).click();
  await expect(page.getByLabel("Position")).toBeEnabled();
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** Seconds. */
const position = async (page: Page) => {
  const [, minutes, seconds] = /(\d+):([\d.]+)$/.exec(await page.getByTestId("song-position").innerText())!;
  return Number(minutes) * 60 + Number(seconds);
};
const jump = (page: Page, seconds: number) => page.getByLabel("Position").fill(String(seconds));
const type = async (page: Page, label: string, value: string) => {
  await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel(label, { exact: true }).press("Enter");
};
const view = (page: Page) => page.getByRole("group", { name: "Tracks" });
const left = (page: Page) => view(page).evaluate((element) => element.scrollLeft);

test("plays, jumps and changes without ever waiting for the whole song", async ({ page }) => {
  // Measuring takes about 15 seconds here, and several times that on GitHub.
  test.setTimeout(150_000);
  await open(page);
  await button(page, "Play").click();
  await expect.poll(() => position(page)).toBeGreaterThan(0.5);
  await jump(page, 200);
  await expect.poll(() => position(page)).toBeGreaterThan(200.5);
  await type(page, "Seed", "8");
  const before = await position(page);
  await expect.poll(() => position(page)).toBeGreaterThan(before + 0.5);
  expect(await position(page)).toBeLessThan(230);
  // The level of the whole song is known soon after.
  await expect(page.getByTestId("song-level")).toContainText("The loudest moment is at", {
    timeout: 100_000,
  });
  await jump(page, 299);
  await expect(button(page, "Play")).toBeVisible();
  expect(await position(page)).toBe(0);
});

test("says that it prepares the sound when a section is late, and goes on from there", async ({ page }) => {
  await open(page);
  await page.evaluate(() => (window.holdFrom = 31));
  await jump(page, 122.5);
  await button(page, "Play").click();
  const waiting = page.locator(".transport").getByText("Preparing the sound…");
  await expect.poll(() => position(page)).toBeGreaterThan(123.2);
  // Section 31 starts at 124 seconds. The song never plays into it.
  await expect(waiting).toBeVisible();
  const place = await position(page);
  expect(place).toBeGreaterThan(123);
  expect(place).toBeLessThanOrEqual(124);
  await page.waitForTimeout(500);
  expect(await position(page)).toBe(place);
  await expect(button(page, "Stop")).toBeVisible();
  await page.evaluate(() => {
    window.holdFrom = Infinity;
    for (const add of window.late.splice(0)) add();
  });
  await expect(waiting).toHaveCount(0);
  await expect.poll(() => position(page)).toBeGreaterThan(124.5);
  expect(await position(page)).toBeLessThan(place + 5);
});

test("zooms, scrolls and follows the marker, also with the keyboard", async ({ page }) => {
  await open(page);
  const drawing = page.locator(".track-drawing");
  await expect.poll(async () => Number(await drawing.getAttribute("data-notes"))).toBeGreaterThan(5000);
  for (let i = 0; i < 12 && (await button(page, "Zoom in").isEnabled()); i++) {
    await button(page, "Zoom in").click();
  }
  // Only what is visible is drawn, although the timeline is far wider.
  const [wide, room, drawn] = await view(page).evaluate((element) => [
    element.scrollWidth,
    element.clientWidth,
    element.querySelector("canvas")!.clientWidth,
  ]);
  expect(wide!).toBeGreaterThan(room! * 20);
  expect(drawn!).toBeLessThanOrEqual(room!);
  await jump(page, 150);
  await button(page, "Play").click();
  await expect.poll(() => left(page)).toBeGreaterThan(wide! * 0.4);
  await button(page, "Stop").click();
  await view(page).evaluate((element) => (element.scrollLeft = 0));
  await view(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => left(page)).toBeGreaterThan(0);
  // A block far away comes into view when it gets the focus, and moves with the arrow keys.
  const block = page.getByTestId("block").and(page.getByLabel(/^p15, block 2 of 3/));
  await block.focus();
  await expect(block).toBeInViewport();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("timeline-said")).toContainText("bar 126, beat 2");
});

test("says what is no longer heard when the song gets shorter, and keeps it", async ({ page }) => {
  await open(page);
  const lost = page.getByTestId("song-lost");
  await expect(lost).toBeEmpty();
  await type(page, "Length seconds", "301");
  await expect(page.getByRole("alert")).toContainText("at most 300");
  await type(page, "Length seconds", "255");
  await expect(lost).toContainText(/The song ends at 4:15\. [\d,]+ notes after that are no longer heard\./);
  await expect(lost).toContainText("2 blocks on the timeline go past the end.");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  expect(await readFile(FILE, "utf8")).toBe(LONG.replace("duration: 300", "duration: 255"));
  await type(page, "Length seconds", "300");
  await expect(lost).toBeEmpty();
});

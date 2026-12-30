import { execFile } from "node:child_process";
import { cp, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { main as motionCli } from "@flipbook-md/motion/cli";
import { main as scoreCli } from "@flipbook-md/score/cli";
import { expect, type Page, test } from "@playwright/test";
import { parse } from "yaml";
import { ownStudio } from "./own-studio";

// US-88: the goal of step 1. A video from an empty idea to the finished files, without a text editor or a terminal.

const studio = ownStudio(4439);
const DIR = path.join(studio.workspace, "sunrise");
test.beforeEach(studio.fresh);
test.afterEach(studio.crash);

const VIDEOS = ["main-16x9.mp4", "main-9x16.mp4"];
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function fill(page: Page, label: string, value: string) {
  await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel(label, { exact: true }).press("Enter");
}
async function streams(file: string) {
  const what = [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type,width,height:format=duration",
    "-of",
    "json",
  ];
  const { stdout } = await promisify(execFile)("ffprobe", [...what, file]);
  return JSON.parse(stdout) as { streams: object[]; format: { duration: string } };
}

test("makes a video from start to export, and opens it again", { tag: "@export" }, async ({ page }) => {
  test.setTimeout(180_000);
  // Create.
  await page.goto(studio.url);
  await button(page, "+ New video").click();
  await page.getByLabel("Title").fill("Sunrise");
  await button(page, "Create video").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sunrise");
  const picture = page.locator('figure[data-format="16x9"][data-ready]');
  await expect(picture.locator("canvas")).toBeVisible({ timeout: 20_000 });
  await fill(page, "Length seconds", "2");

  // Place: a square, moved with the pointer.
  await page
    .getByRole("group", { name: "Add something flat" })
    .getByRole("button", { name: "Rectangle" })
    .click();
  const handle = picture.locator('[data-handle="move"]:not([aria-hidden])');
  await handle.scrollIntoViewIfNeeded();
  const box = (await handle.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y - 15);
  await page.mouse.move(x + 60, y - 30);
  await page.mouse.up();

  // Animate: it follows the beat.
  const form = page.getByRole("group", { name: "Add an animation" });
  await form.getByLabel("Animate").selectOption({ label: "Scale" });
  await form.getByLabel("With").selectOption({ label: "The beat" });
  await form.getByRole("button", { name: "Add animation" }).click();

  // Change the song.
  const show = page.getByRole("group", { name: "What to work on" });
  await show.getByRole("button", { name: "Song" }).click();
  await fill(page, "Seed", "4242");
  await show.getByRole("button", { name: "Scene" }).click();

  // Export.
  await button(page, "Export videos").click();
  const window = page.getByTestId("video-export");
  await window.getByRole("button", { name: "Save and export" }).click();
  await expect(page.getByTestId("video-export-state")).toContainText("finished", { timeout: 120_000 });
  await window.getByRole("button", { name: "Close", exact: true }).click();
  const files = (await readdir(path.join(DIR, "build"))).sort();
  expect(files).toEqual(["beats.json", ...VIDEOS, "track.mid", "track.wav"]);
  for (const [name, width, height] of [
    ["main-9x16.mp4", 1080, 1920],
    ["main-16x9.mp4", 1920, 1080],
  ] as const) {
    const found = await streams(path.join(DIR, "build", name));
    expect(found.streams).toEqual([{ codec_type: "video", width, height }, { codec_type: "audio" }]);
    expect(Number(found.format.duration)).toBeCloseTo(2, 0);
  }

  // Reopen: everything is there.
  await page.goto(studio.url);
  await page.getByTestId("video-card").filter({ hasText: "Sunrise" }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  const scene = parse(await readFile(path.join(DIR, "main.scene.yml"), "utf8"));
  const square = scene.nodes.at(-1);
  await expect(page.getByTestId("scene-objects")).toContainText(square.id);
  expect(square.position[0]).toBeGreaterThan(0);
  expect(scene.animations).toContainEqual(
    expect.objectContaining({ target: `${square.id}.scale`, on: "beat" }),
  );
  expect(await readFile(path.join(DIR, "track.score.yml"), "utf8")).toMatch(/seed: +4242/);

  // The commands make the same files.
  const copy = path.resolve(".e2e-config/walk-cli");
  await rm(copy, { recursive: true, force: true });
  await cp(DIR, copy, { recursive: true });
  await rm(path.join(copy, "build"), { recursive: true });
  const quiet = { out: () => {}, err: () => {} };
  expect(await scoreCli(["export", copy], quiet)).toBe(0);
  expect(await motionCli(["export", copy], quiet)).toBe(0);
  for (const name of files) {
    const [mine, cli] = await Promise.all([DIR, copy].map((dir) => readFile(path.join(dir, "build", name))));
    expect(mine!.equals(cli!), name).toBe(true);
  }
});

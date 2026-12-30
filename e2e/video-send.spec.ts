import { execFile } from "node:child_process";
import { cp, readFile, rm, truncate, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createProject } from "@flipbook-md/motion";
import { expect, type Page, test } from "@playwright/test";
import { ownStudio } from "./own-studio";

// US-74: from a finished video to a slide.

const studio = ownStudio(4440);
const example = path.resolve(".e2e-config/example-send");
const at = (...names: string[]) => path.join(studio.workspace, ...names);
const idOf = (name: string) => Buffer.from(name).toString("base64url");
const VIDEO = `${studio.url}videos/${idOf("clip")}`;
const TALK = `${studio.url}decks/${idOf("talk.slide.md")}`;
const WIDE = "main-16x9.mp4";
const SENT = "clip-main-16x9.mp4";
const run = promisify(execFile);

test.use({ actionTimeout: 8_000 });
test.beforeAll(async () => {
  await rm(example, { recursive: true, force: true });
  await createProject(example, { title: "My clip" });
  const scene = path.join(example, "main.scene.yml");
  const text = await readFile(scene, "utf8");
  await writeFile(scene, text.replace(/^fps: .*$/m, "fps: 10").replace(/^duration: .*$/m, "duration: 2"));
});
test.beforeEach(async () => {
  await studio.fresh();
  await cp(example, at("clip"), { recursive: true });
  await writeFile(at("talk.slide.md"), "---\ntitle: Talk\n---\n# One\n\nHello.\n\n---\n\n# Two\n\nWorld.\n");
});
test.afterEach(studio.crash);

/** A small video that is newer than its project. */
async function finish(color: string) {
  const args = ["-y", "-v", "error", "-f", "lavfi", "-i", `color=${color}:s=320x180:d=1`];
  await run("ffmpeg", [...args, "-pix_fmt", "yuv420p", at("clip/build", WIDE)]);
}
async function visit(page: Page) {
  await page.goto(VIDEO);
  await expect(page.getByTestId("scene-objects")).toBeVisible();
}
const show = (page: Page) => page.getByRole("button", { name: "Send to a deck", exact: true }).click();
const dialog = (page: Page) => page.getByTestId("send-to-deck");
const send = (page: Page) => dialog(page).getByRole("button", { name: "Send", exact: true });
const choose = (page: Page) => dialog(page).getByLabel(/^Deck/).selectOption(idOf("talk.slide.md"));
const deck = () => readFile(at("talk.slide.md"), "utf8");
const same = async (sent: string) =>
  (await readFile(at("assets", sent))).equals(await readFile(at("clip/build", WIDE)));

test("goes from the export to a slide, plays there, and has its sound in the deck's video", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await rm(at("clip/build"), { recursive: true });
  await visit(page);
  await show(page);
  await expect(dialog(page)).toContainText("This project has no finished video yet.");
  await dialog(page).getByRole("button", { name: "Export videos" }).click();
  const exporting = page.getByTestId("video-export");
  await exporting.getByRole("checkbox", { name: "Vertical" }).uncheck();
  await exporting.getByRole("button", { name: "Export", exact: true }).click();
  await expect(page.getByTestId("video-export-state")).toContainText("finished", { timeout: 60_000 });
  await exporting.getByRole("button", { name: "Send to a deck" }).click();

  await expect(send(page)).toBeDisabled();
  await expect(page.getByTestId("send-old")).toHaveCount(0);
  await choose(page);
  await dialog(page).getByLabel("After slide").selectOption({ label: "1. One" });
  await send(page).click();
  await expect(page.getByTestId("send-done")).toContainText("The video is in Talk.");
  expect(await same(SENT)).toBe(true);
  expect(await deck()).toContain(`Hello.\n\n---\n\n![My clip](assets/${SENT})\n\n---\n\n# Two`);
  await page.getByRole("link", { name: "Open the deck" }).click();
  await expect(page).toHaveURL(`${TALK}/slides/%231`);

  // The editor only shows a still picture. The presentation plays it.
  const player = await context.newPage();
  await player.goto(`${studio.url}present/${idOf("talk.slide.md")}/`);
  await expect(player.getByText("Hello.")).toBeVisible();
  await player.keyboard.press("ArrowRight");
  const time = () => player.locator("video").evaluate((video: HTMLVideoElement) => video.currentTime);
  await expect.poll(time).toBeGreaterThan(0.2);
  await player.close();

  await page.getByRole("button", { name: "Export…" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("MP4 video").check();
  await expect(form.getByLabel("With the sound of its clips")).toBeChecked();
  await form.getByLabel("Duration (seconds)").fill("3");
  await form.getByRole("button", { name: "Start export" }).click();
  await expect(page.getByTestId("export-status")).toContainText("Done:", { timeout: 90_000 });
  const files = await run("find", [at("exports"), "-name", "*.mp4"]);
  const { stderr } = await run("ffmpeg", [
    ...["-hide_banner", "-i", files.stdout.trim(), "-map", "0:a", "-af", "volumedetect", "-f", "null", "-"],
  ]);
  expect(Number(/max_volume: (\S+) dB/.exec(stderr)?.[1])).toBeGreaterThan(-40);
});

test("replaces an earlier version or keeps both, and the deck can undo it", async ({ page }) => {
  await finish("red");
  await visit(page);

  await show(page);
  await choose(page);
  await dialog(page).getByRole("radio", { name: "At the end of a slide" }).check();
  await dialog(page)
    .getByLabel(/^Slide/)
    .selectOption({ label: "2. Two" });
  await send(page).click();
  await expect(page.getByTestId("send-done")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Close" }).click();
  expect(await deck()).toContain(`World.\n\n![My clip](assets/${SENT})`);
  const first = await deck();

  await finish("blue");
  await show(page);
  await choose(page);
  const existing = page.getByTestId("send-existing");
  await expect(existing).toContainText("It changes wherever it is shown: 2. Two");
  await expect(send(page)).toBeDisabled();
  await existing.getByRole("radio", { name: `Replace ${SENT}` }).check();
  await expect(dialog(page).getByText("Where", { exact: true })).toHaveCount(0);
  await send(page).click();
  await expect(page.getByTestId("send-done")).toBeVisible();
  expect(await same(SENT)).toBe(true);
  expect(await deck()).toBe(first);
  await dialog(page).getByRole("button", { name: "Close" }).click();

  await finish("green");
  await show(page);
  await choose(page);
  await existing.getByRole("radio", { name: "Keep both" }).check();
  await send(page).click();
  await expect(page.getByTestId("send-done")).toBeVisible();
  expect(await same("clip-main-16x9-2.mp4")).toBe(true);
  expect(await same(SENT)).toBe(false);
  await page.getByRole("link", { name: "Open the deck" }).click();
  await expect(page).toHaveURL(`${TALK}/slides/%232`);
  await page.getByRole("button", { name: "Undo: Send video My clip" }).click();
  await expect.poll(deck).toBe(first);
  await expect(readFile(at("assets/clip-main-16x9-2.mp4"))).rejects.toThrow("ENOENT");
});

test("loses nothing that is not saved in the deck, or was changed meanwhile", async ({ page, context }) => {
  await finish("red");
  const other = await context.newPage();
  await other.goto(TALK);
  await other.locator(".cm-content").first().click();
  await other.keyboard.press("ControlOrMeta+End");
  await other.keyboard.type(" Not saved yet.");
  await expect(other.getByTestId("save-status")).toHaveText("Unsaved changes");

  await visit(page);
  await show(page);
  await choose(page);
  await expect(dialog(page).getByLabel("After slide")).toBeVisible();
  await writeFile(at("talk.slide.md"), (await deck()).replace("World.", "World, changed."));
  await send(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText("The deck changed since you opened it.");
  await expect(readFile(at("assets", SENT))).rejects.toThrow("ENOENT");
  await send(page).click();
  await expect(page.getByTestId("send-done")).toBeVisible();
  expect(await deck()).toContain("World, changed.");

  await expect(other.locator(".cm-content").first()).toContainText("Not saved yet.");
  await other.getByRole("button", { name: "Save", exact: true }).click();
  const conflict = other.getByRole("dialog");
  await expect(conflict).toBeVisible();
  await conflict.getByRole("button", { name: /overwrite|keep mine|my version/i }).click();
  await expect(other.getByTestId("save-status")).toHaveText("Saved");
  const text = await deck();
  for (const part of ["Not saved yet.", "World, changed.", `assets/${SENT}`]) expect(text).toContain(part);
});

test("offers another export for a video that is too large or too old", async ({ page }) => {
  await finish("red");
  await truncate(at("clip/build", WIDE), 65 * 1024 * 1024);
  await visit(page);
  await show(page);
  await choose(page);
  await expect(page.getByTestId("send-too-large")).toContainText("A deck takes at most 64 MB.");
  await expect(send(page)).toBeDisabled();
  await dialog(page).getByRole("button", { name: "Export a smaller file" }).click();
  const exporting = page.getByTestId("video-export");
  await expect(exporting.getByLabel("Quality")).toHaveValue("small");
  await expect(exporting.getByRole("checkbox", { name: "Vertical" })).not.toBeChecked();
  await expect(exporting.getByRole("checkbox", { name: "Horizontal" })).toBeChecked();
  await exporting.getByRole("button", { name: "Cancel" }).click();

  await finish("red");
  const old = new Date(Date.now() - 86_400_000);
  await utimes(at("clip/build", WIDE), old, old);
  await show(page);
  await expect(page.getByTestId("send-old")).toContainText(
    "The project changed after this video was exported.",
  );
  await choose(page);
  await send(page).click();
  await expect(page.getByTestId("send-done")).toBeVisible();
});

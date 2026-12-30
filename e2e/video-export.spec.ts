import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProject } from "@flipbook-md/motion";
import { expect, type Page, test } from "@playwright/test";
import { ownStudio } from "./own-studio";

// US-88: the window that exports the finished videos.

const studio = ownStudio(4437);
const poor = ownStudio(4438, { PATH: path.resolve(".e2e-config/no-programs") });
const example = path.resolve(".e2e-config/example-export");
type Studio = typeof studio;
const at = (where: Studio, ...names: string[]) => path.join(where.workspace, "clip", ...names);
const SCENE = "main.scene.yml";

test.beforeAll(async () => {
  await rm(example, { recursive: true, force: true });
  await createProject(example, { title: "My clip" });
  const text = await readFile(path.join(example, SCENE), "utf8");
  await writeFile(
    path.join(example, SCENE),
    text.replace(/^fps: .*$/m, "fps: 5").replace(/^duration: .*$/m, "duration: 1"),
  );
  await rm(path.join(example, "build"), { recursive: true });
});

/** `heavy` gives the test time to look at a running export. */
async function open(page: Page, { where = studio, heavy = false, change = (scene: string) => scene } = {}) {
  await where.fresh();
  await cp(example, at(where), { recursive: true });
  let scene = change(await readFile(at(where, SCENE), "utf8"));
  if (heavy) scene = scene.replace("fps: 5", "fps: 60").replace("duration: 1", "duration: 8");
  await writeFile(at(where, SCENE), scene);
  page.on("dialog", (dialog) => void dialog.accept());
  await visit(page, where);
}
async function visit(page: Page, where = studio) {
  await page.goto(`${where.url}videos/${Buffer.from("clip").toString("base64url")}`);
  await expect(page.getByTestId("scene-objects")).toBeVisible();
}
const show = (page: Page) => page.getByRole("button", { name: "Export videos", exact: true }).click();
const dialog = (page: Page) => page.getByTestId("video-export");
const button = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true });
const state = (page: Page) => page.getByTestId("video-export-state");
const files = (page: Page) => page.getByTestId("video-export-files").getByRole("listitem");
const built = async (where = studio) => (await readdir(at(where, "build")).catch(() => [])).sort();
const COMPLETE = ["beats.json", "main-16x9.mp4", "main-9x16.mp4", "track.mid", "track.wav"];

// `@export`: real exports keep the whole computer busy, so on GitHub they run after the other tests.
test.describe("with everything installed", { tag: "@export" }, () => {
  test.afterEach(() => studio.crash());

  test("saves first, then makes the chosen videos", async ({ page }) => {
    await open(page);
    await page.getByLabel("Length seconds", { exact: true }).fill("2");
    await page.getByLabel("Length seconds", { exact: true }).press("Enter");
    await show(page);
    await expect(dialog(page)).toContainText("Your unsaved changes are saved first.");
    await button(page, "Cancel").click();
    await expect(dialog(page)).toHaveCount(0);
    expect(await built()).toEqual([]);

    await show(page);
    for (const name of ["Vertical", "Horizontal"])
      await dialog(page).getByRole("checkbox", { name }).uncheck();
    await expect(button(page, "Save and export")).toBeDisabled();
    for (const name of ["Vertical", "Horizontal"]) await dialog(page).getByRole("checkbox", { name }).check();
    await button(page, "Save and export").click();
    await expect(state(page)).toContainText("The videos are finished.", { timeout: 60_000 });
    await expect(files(page)).toHaveText([
      /^clip\/build\/main-9x16\.mp4 the vertical video/,
      /^clip\/build\/main-16x9\.mp4 the horizontal video/,
    ]);
    expect(await readFile(at(studio, SCENE), "utf8")).toMatch(/^duration: 2$/m);
    expect(await built()).toEqual(COMPLETE);
    await button(page, "Close").click();
    await expect(page.getByTestId("save-state")).toHaveText("Saved");
  });

  test("goes on when the page is closed, and cancels without harm", async ({ page, context }) => {
    test.setTimeout(90_000);
    await open(page, { heavy: true });
    await mkdir(at(studio, "build"));
    for (const name of ["main-9x16.mp4", "main-16x9.mp4"]) await writeFile(at(studio, "build", name), "old");
    await show(page);
    await button(page, "Export").click();
    await expect(state(page)).toContainText("Drawing the vertical video", { timeout: 30_000 });
    await expect(dialog(page).getByRole("progressbar")).toHaveAttribute("value", /\d+/);
    // The window can go away while the work goes on, and Studio can still be used.
    await button(page, "Close this window").click();
    await expect(dialog(page)).toHaveCount(0);
    await page.close();

    const again = await context.newPage();
    await visit(again);
    await show(again);
    await expect(state(again)).toContainText("Drawing the");
    await button(again, "Cancel the export").click();
    await expect(state(again)).toContainText("The export was cancelled.", { timeout: 20_000 });
    expect(await built()).toEqual(COMPLETE);
    expect(await readFile(at(studio, "build/main-16x9.mp4"), "utf8")).toBe("old");
    await button(again, "Close").click();
    // Its result is there also after a reload.
    await visit(again);
    await show(again);
    await expect(again.getByTestId("last-export")).toContainText("The last export was cancelled");
  });

  test("says that a scene without its song is silent, and compares versions after an outside change", async ({
    page,
  }) => {
    await open(page, {
      change: (scene) => scene.replace(/^timing: .*\n/m, "").replace(/^animations:[\s\S]*?(?=^\S)/m, ""),
    });
    await show(page);
    const notes = page.getByTestId("video-export-notes");
    await expect(notes).toContainText("the videos have no sound");
    await notes.getByRole("button", { name: "Use the song" }).click();
    await expect(notes).not.toContainText("no sound");
    await expect(notes).toContainText("Your unsaved changes are saved first.");
    await writeFile(at(studio, SCENE), `${await readFile(at(studio, SCENE), "utf8")}# From outside.\n`);
    await button(page, "Save and export").click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.getByRole("dialog")).toContainText("Changed on disk");
    expect(await built()).toEqual([]);
  });

  test("leaves nothing unfinished when Studio stops suddenly", async ({ page }) => {
    await open(page, { heavy: true });
    await mkdir(at(studio, "build"));
    await writeFile(at(studio, "build/main-9x16.mp4"), "old");
    await show(page);
    await button(page, "Export").click();
    await expect(state(page)).toContainText("Drawing the vertical video", { timeout: 30_000 });
    await studio.crash();
    // The export notices that it is alone.
    await expect
      .poll(() => built(), { timeout: 15_000 })
      .toEqual(["beats.json", "main-9x16.mp4", "track.mid", "track.wav"]);
    expect(await readFile(at(studio, "build/main-9x16.mp4"), "utf8")).toBe("old");
    await studio.start();
  });
});

test.describe("without ffmpeg", { tag: "@export" }, () => {
  test.afterEach(() => poor.crash());

  test("shows how to install ffmpeg before anything starts", async ({ page }) => {
    await mkdir(".e2e-config/no-programs", { recursive: true });
    await open(page, { where: poor });
    await show(page);
    const missing = page.getByTestId("video-export-missing");
    await expect(missing).toContainText("ffmpeg", { timeout: 20_000 });
    await expect(missing.locator("code").first()).toContainText("ffmpeg");
    await expect(button(page, "Export")).toBeDisabled();
    await missing.getByRole("button", { name: "Check again" }).click();
    await expect(missing).toContainText("ffmpeg", { timeout: 20_000 });
    expect(await built(poor)).toEqual([]);
  });
});

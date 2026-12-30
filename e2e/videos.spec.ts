import { cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProject } from "@flipbook-md/motion";
import { expect, type Page, test } from "@playwright/test";
import { ownStudio } from "./own-studio";

// US-87: opens, creates, saves and recovers a scene together with its song.

const studio = ownStudio(4434);
const example = path.resolve(".e2e-config/example-video");
const file = (name: string, video = "clip") => path.join(studio.workspace, video, name);
const read = (name: string) => readFile(file(name), "utf8");
const [SCENE, SONG] = ["main.scene.yml", "track.score.yml"];

test.beforeAll(async () => {
  await createProject(example, { title: "My clip" }).catch(() => {}); // Left by an earlier run.
});
test.beforeEach(async () => {
  await studio.fresh();
  await cp(example, path.join(studio.workspace, "clip"), { recursive: true });
});
test.afterEach(() => studio.crash());

const state = (page: Page) => page.getByTestId("save-state");
const show = (page: Page, which: "Scene" | "Song") =>
  page.getByRole("group", { name: "What to work on" }).getByRole("button", { name: which }).click();
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
async function set(page: Page, name: string, value: string) {
  await field(page, name).fill(value);
  await field(page, name).press("Enter");
}
async function open(page: Page, title = "My clip") {
  await page.goto(studio.url);
  await page.getByTestId("video-card").filter({ hasText: title }).click();
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
}

test("lists a project once, with its song, and opens it", async ({ page }) => {
  await open(page);
  await expect(page.getByTestId("scene-objects")).toContainText("robot");
  await show(page, "Song");
  await expect(
    page.getByTestId("song-mixer").or(page.getByLabel("Tempo beats per minute")).first(),
  ).toBeVisible();
  await page.goto(studio.url);
  await expect(page.getByTestId("song-card").filter({ hasText: "My clip" })).toHaveCount(0);
  // An old address of the song leads to the video.
  await page.goto(`${studio.url}songs/${Buffer.from("clip").toString("base64url")}`);
  await expect(page).toHaveURL(/\/videos\/.*show=song/);
  await expect(page.getByLabel("Tempo beats per minute")).toBeVisible();
});

test("creates a video that already works, and asks for another name when it is taken", async ({ page }) => {
  await page.goto(studio.url);
  await page.getByRole("button", { name: "+ New video" }).click();
  await page.getByLabel("Title").fill("Clip");
  await page.getByRole("button", { name: "Create video" }).click();
  await expect(page.getByRole("alert")).toContainText("clip already exists");
  await page.getByLabel("Folder").fill("second");
  await page.getByRole("button", { name: "Create video" }).click();
  await expect(page.getByRole("heading", { name: "Clip", level: 1 })).toBeVisible();
  await expect(page.getByTestId("scene-objects")).toContainText("robot");
  await expect(state(page)).toHaveText("Saved");
  await expect(page.getByTestId("scene-files")).toHaveCount(0);
});

test("saves both files with one history, and leaves other lines alone", async ({ page }) => {
  const [scene, song] = [await read(SCENE), await read(SONG)];
  await open(page);
  await set(page, "Length seconds", "5");
  await show(page, "Song");
  await set(page, "Seed", "77");
  await expect(state(page)).toHaveText("Not saved");

  // Undo goes back through both, and shows where the change was.
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("scene-objects")).toBeVisible();
  await expect(state(page)).toHaveText("Saved");
  await page.getByRole("button", { name: "Redo" }).click();
  await page.getByRole("button", { name: "Redo" }).click();
  await expect(page.getByLabel("Tempo beats per minute")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+s");
  await expect(state(page)).toHaveText("Saved");
  expect(await read(SCENE)).toBe(scene.replace("duration: track", "duration: 5"));
  expect(await read(SONG)).toBe(song.replace(/^seed: .*$/m, (line) => line.replace(/\d+/, "77")));
});

test("explains a mistake in the scene, keeps the song usable and notices the fix", async ({ page }) => {
  const right = await read(SCENE);
  const wrong = right.replace("type: light", "type: lamp");
  await writeFile(file(SCENE), wrong);
  await open(page);
  const broken = page.getByTestId("scene-broken");
  const line = wrong.split("\n").findIndex((text) => text.includes("lamp")) + 1;
  await expect(broken).toContainText(`main.scene.yml, line ${line}`);
  await show(page, "Song");
  await set(page, "Seed", "78");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(state(page)).toHaveText("Saved");
  expect(await read(SONG)).toContain("78");
  expect(await read(SCENE)).toBe(wrong);
  await show(page, "Scene");
  await writeFile(file(SCENE), right);
  await expect(page.getByTestId("scene-objects")).toContainText("robot");
  await expect(state(page)).toHaveText("Saved");
});

test("offers unsaved work after Studio stops suddenly", async ({ page }) => {
  await open(page);
  await set(page, "Length seconds", "6");
  await show(page, "Song");
  // The copy that has both changes.
  const kept = page.waitForResponse(
    (r) => r.url().endsWith("/draft") && (r.request().postData() ?? "").includes("79") && r.ok(),
  );
  await set(page, "Seed", "79");
  await kept;
  await studio.crash();
  await studio.start();
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(studio.url);
  await page.getByTestId("video-card").click();
  await expect(page.getByTestId("video-unsaved")).toBeVisible();
  expect(await read(SONG)).not.toContain("79");
  await page.getByRole("button", { name: "Restore my work" }).click();
  await expect(field(page, "Length seconds")).toHaveValue("6");
  await expect(state(page)).toHaveText("Not saved");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(state(page)).toHaveText("Saved");
  expect(await read(SCENE)).toContain("duration: 6");
  expect(await read(SONG)).toContain("79");
});

test("asks only about the file that changed outside, and saves nothing before", async ({ page }) => {
  const song = await read(SONG);
  await open(page);
  await set(page, "Length seconds", "7");
  await show(page, "Song");
  await set(page, "Seed", "80");
  await writeFile(file(SONG), `${song}# theirs\n`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("disk-version")).toContainText("# theirs");
  await expect(dialog).toContainText("you opened this song");
  expect(await read(SCENE)).toContain("duration: track");
  await dialog.getByRole("button", { name: "Overwrite with mine" }).click();
  await expect(state(page)).toHaveText("Saved");
  expect(await read(SCENE)).toContain("duration: 7");
  expect(await read(SONG)).toContain("80");
  expect(await read(SONG)).not.toContain("# theirs");
});

test("asks about both files one after the other", async ({ page }) => {
  await open(page);
  await set(page, "Length seconds", "9");
  await writeFile(file(SCENE), `${await read(SCENE)}# their scene\n`);
  await writeFile(file(SONG), `${await read(SONG)}# their song\n`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("disk-version")).toContainText("# their scene");
  await dialog.getByRole("button", { name: "Use the version on disk" }).click();
  await expect(dialog.getByTestId("disk-version")).toContainText("# their song");
  await dialog.getByRole("button", { name: "Use the version on disk" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(state(page)).toHaveText("Saved");
  // One step brings the user's own scene back.
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(field(page, "Length seconds")).toHaveValue("9");
});

test("exports the song of a video", async ({ page }) => {
  test.setTimeout(60_000);
  await open(page);
  await show(page, "Song");
  await set(page, "Seed", "81");
  await page.getByRole("button", { name: "Export song" }).click();
  await page.getByRole("button", { name: "Save and export" }).click();
  await expect(page.getByTestId("export-files")).toContainText("beats.json", { timeout: 30_000 });
  expect(await read(SONG)).toContain("81");
});

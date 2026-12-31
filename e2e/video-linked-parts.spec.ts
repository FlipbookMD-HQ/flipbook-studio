import { cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProject } from "@flipbook-md/motion";
import { expect, type Page, test } from "@playwright/test";
import { ownStudio } from "./own-studio";

// US-86: the song loses a name that a scene follows. In the example, "bar" follows the notes of "lead".

const studio = ownStudio(4441);
const example = path.resolve(".e2e-config/example-linked");
const file = (name: string) => path.join(studio.workspace, "clip", name);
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

const asked = (page: Page) => page.getByTestId("linked-part");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const partNames = (page: Page) => page.getByTestId("song-part").getByRole("button");
const choose = (page: Page, part: string) => partNames(page).filter({ hasText: part }).click();
async function open(page: Page) {
  await page.goto(`${studio.url}videos/${Buffer.from("clip").toString("base64url")}?show=song`);
  await expect(partNames(page)).toHaveText([/kick/, /bass/, /lead/]);
}
async function rename(page: Page, to: string) {
  const name = page.getByRole("textbox", { name: "Part name" });
  await name.fill(to);
  await name.press("Enter");
}
async function save(page: Page) {
  await button(page, "Save").click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
}

test("renames a part in the scene too, with one Undo and one save", async ({ page }) => {
  const [scene, song] = [await read(SCENE), await read(SONG)];
  await open(page);
  await choose(page, "lead");
  // A name that cannot be used is refused before anything is asked.
  await rename(page, "bass");
  await expect(page.getByRole("alert")).toContainText('"bass-2" is free');
  await expect(asked(page)).toHaveCount(0);

  await rename(page, "voice");
  await expect(asked(page)).toContainText("bar: Visibility, with its notes");
  await button(page, "Cancel").click();
  await expect(asked(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Part name" })).toHaveValue("lead");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");

  await rename(page, "voice");
  await button(page, "Rename it in the scene too").click();
  await expect(asked(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Part name" })).toHaveValue("voice");
  await button(page, "Undo").click();
  await expect(partNames(page)).toHaveText([/kick/, /bass/, /lead/]);
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  await button(page, "Redo").click();
  await save(page);
  expect(await read(SCENE)).toBe(scene.replace("part: lead", "part: voice"));
  // Its random notes stay the same, because they still come from the old name.
  const [, line = ""] = /\n( *seedName: lead)\n/.exec(await read(SONG)) ?? [];
  expect((await read(SONG)).replace(`${line}\n`, "")).toBe(song.replace("- id: lead", "- id: voice"));
});

test("lists the animations of a part before it is removed with them", async ({ page }) => {
  await open(page);
  await choose(page, "lead");
  await button(page, "Remove part").click();
  await expect(asked(page)).toContainText("bar: Visibility, with its notes");
  await page.keyboard.press("Escape");
  await expect(asked(page)).toHaveCount(0);
  await expect(partNames(page)).toHaveCount(3);
  await button(page, "Remove part").click();
  await button(page, "Remove the part and its animations").click();
  await expect(partNames(page)).toHaveText([/kick/, /bass/]);
  await save(page);
  expect(await read(SCENE)).not.toContain("part: lead");
  expect(await read(SONG)).not.toContain("id: lead");
  await page.reload();
  await expect(page.getByTestId("scene-misfit")).toHaveCount(0);
});

test("explains the scene when only the song gets the new name", async ({ page }) => {
  await open(page);
  await choose(page, "lead");
  await rename(page, "voice");
  await button(page, "Rename it only in the song").click();
  const modes = page.getByRole("group", { name: "What to work on" });
  await expect(modes).toContainText("Mistake");
  await modes.getByRole("button", { name: "Scene" }).click();
  await expect(page.getByTestId("scene-misfit")).toContainText('Unknown part "lead"');
  await modes.getByRole("button", { name: "Song" }).click();
  await choose(page, "voice");
  await rename(page, "lead");
  await expect(asked(page)).toHaveCount(0);
  await expect(modes).not.toContainText("Mistake");
});

test("names another scene that uses the part, and leaves its file alone", async ({ page }) => {
  const other = (await read(SCENE)).replace("part: lead", "part: bass");
  await writeFile(file("two.scene.yml"), other);
  await writeFile(
    file("project.yml"),
    "version: 1\ntitle: My clip\nscenes: [main.scene.yml, two.scene.yml]\nscore: track.score.yml\n",
  );
  await open(page);
  await choose(page, "bass");
  await rename(page, "low");
  await expect(page.getByTestId("linked-others")).toContainText("two.scene.yml");
  await button(page, "Rename the part").click();
  await expect(partNames(page)).toHaveText([/kick/, /low/, /lead/]);
  await save(page);
  expect(await read("two.scene.yml")).toBe(other);
});

test("asks nothing about a part that no scene uses, or in a song without a video", async ({ page }) => {
  await open(page);
  await choose(page, "kick");
  await rename(page, "drum");
  await expect(partNames(page)).toHaveText([/drum/, /bass/, /lead/]);
  await button(page, "Remove part").click();
  await expect(partNames(page)).toHaveText([/bass/, /lead/]);
  await expect(asked(page)).toHaveCount(0);

  await page.goto(studio.url);
  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByTestId("song-card").first().click();
  await rename(page, "renamed");
  await expect(page.getByRole("textbox", { name: "Part name" })).toHaveValue("renamed");
  await button(page, "Remove part").click();
  await expect(asked(page)).toHaveCount(0);
});

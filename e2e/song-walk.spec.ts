import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { encodeWav, renderScore } from "@flipbook-md/score";
import { parseScore } from "@flipbook-md/score/browser";
import { ownStudio } from "./own-studio";

// US-73: the whole music workbench, from an empty idea to the finished files.

const studio = ownStudio(4432);
const DIR = path.join(studio.workspace, "sunrise");
test.beforeEach(studio.fresh);
test.afterEach(studio.crash);

test("makes a song from start to export, without a text editor", async ({ page }) => {
  test.setTimeout(60_000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const saved = async () => parseScore(await readFile(path.join(DIR, "track.score.yml"), "utf8")).score!;

  // Create.
  await page.goto(studio.url);
  await page.getByRole("button", { name: "+ New song" }).click();
  await page.getByRole("dialog", { name: "New song" }).getByLabel("Title").fill("Sunrise");
  await button("Create song").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sunrise");
  await expect(page.getByLabel("Position")).toBeEnabled();
  await page.getByLabel("Tempo beats per minute").fill("100");
  await page.getByLabel("Tempo beats per minute").press("Enter");
  await button("Play").click();
  await expect(button("Stop")).toBeVisible();

  // Rules.
  const part = (name: string) =>
    page.getByTestId("song-part").getByRole("button").filter({ hasText: name }).first().click();
  await part("lead");
  const rules = page.getByTestId("part-editor");
  await rules.getByRole("textbox", { name: /^Hits/ }).fill("7");
  await rules.getByRole("textbox", { name: /^Hits/ }).press("Enter");

  // Sound.
  const sound = page.getByTestId("sound-editor");
  await sound.getByRole("textbox", { name: /^Ratio/ }).fill("2");
  await sound.getByRole("textbox", { name: /^Ratio/ }).press("Enter");

  // Arrange: the lead rests and comes back.
  const last = page.getByRole("textbox", { name: "Last beat" });
  await last.fill("4");
  await last.press("Enter");
  await button("Copy block").click();
  await page
    .getByTestId("block")
    .and(page.getByRole("button", { name: /block 2 of 2/ }))
    .focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("timeline-said")).toContainText("bar 3, beat 1");

  // Mix.
  const strip = (id: string) => page.getByTestId("mixer").getByRole("group", { name: id, exact: true });
  await strip("lead").getByRole("textbox", { name: "Pan" }).fill("0.4");
  await strip("lead").getByRole("textbox", { name: "Pan" }).press("Enter");
  await strip("bass").getByRole("textbox", { name: "Volume" }).fill("0.5");
  await strip("bass").getByRole("textbox", { name: "Volume" }).press("Enter");
  await expect(button("Stop")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  // Undo and redo the last step, then save.
  await button("Undo").click();
  await expect(strip("bass").getByRole("textbox", { name: "Volume" })).toHaveValue("0.8");
  await button("Redo").click();
  await button("Save").click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  const score = await saved();
  expect(score.tempo[0]!.bpm).toBe(100);
  expect(score.parts[1]).toMatchObject({ id: "bass", gain: 0.5 });
  expect(score.parts[2]).toMatchObject({
    ...{ id: "lead", pan: 0.4, rhythm: { rule: "euclidean", pulses: 7 } },
    blocks: [
      { from: 0, to: 4 },
      { from: 8, to: 12 },
    ],
  });
  expect(score.sounds[score.parts[2]!.sound]).toMatchObject({ kind: "fm", ratio: 2 });

  // Export.
  await button("Export").click();
  const window = page.getByTestId("song-export");
  await window.getByRole("button", { name: "Export", exact: true }).click();
  await expect(page.getByTestId("export-files").getByRole("listitem")).toHaveCount(3);
  await button("Close").click();
  expect((await readdir(path.join(DIR, "build"))).sort()).toEqual(["beats.json", "track.mid", "track.wav"]);
  const wav = encodeWav(await renderScore(score));
  expect((await readFile(path.join(DIR, "build/track.wav"))).equals(wav)).toBe(true);

  // Open it again.
  await page.getByRole("link", { name: "Flipbook Studio home" }).click();
  await page.getByTestId("song-card").filter({ hasText: "Sunrise" }).getByRole("link").click();
  await expect(page.getByLabel("Tempo beats per minute")).toHaveValue("100");
  await expect(strip("lead").getByRole("textbox", { name: "Pan" })).toHaveValue("0.4");
  await expect(page.getByTestId("block")).toHaveCount(4);
});

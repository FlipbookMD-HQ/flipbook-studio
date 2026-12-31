import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProject } from "@flipbook-md/motion";
import { main as scoreCli } from "@flipbook-md/score/cli";
import { parseScore } from "@flipbook-md/score/browser";
import { expect, type Page, test } from "@playwright/test";
import { wavFile } from "../test/support/wav";
import { ownStudio } from "./own-studio";

// The goal of release 11, step 2: notes by hand, an effect and a recording, then the video in a deck.

const studio = ownStudio(4444);
const at = (...names: string[]) => path.join(studio.workspace, ...names);
const idOf = (name: string) => Buffer.from(name).toString("base64url");
const made = path.resolve(".e2e-config/goal");
const quiet = { out: () => {}, err: () => {} };

test.use({ actionTimeout: 8_000 });
test.beforeAll(async () => {
  await rm(made, { recursive: true, force: true });
  await mkdir(made, { recursive: true });
  await createProject(path.join(made, "clip"), { title: "My clip" });
  await rm(path.join(made, "clip/build"), { recursive: true, force: true });
  const scene = path.join(made, "clip/main.scene.yml");
  const text = await readFile(scene, "utf8");
  await writeFile(scene, text.replace(/^fps: .*$/m, "fps: 10").replace(/^duration: .*$/m, "duration: 2"));
  await writeFile(path.join(made, "Voice.wav"), wavFile({ seconds: 1 }));
});
test.beforeEach(async () => {
  await studio.fresh();
  await cp(path.join(made, "clip"), at("clip"), { recursive: true });
  await writeFile(at("talk.slide.md"), "---\ntitle: Talk\n---\n# One\n\nHello.\n");
});
test.afterEach(studio.crash);

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const partNames = (page: Page) => page.getByTestId("song-part").getByRole("button");

test("goes from notes, an effect and a recording to a video in a deck", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(`${studio.url}videos/${idOf("clip")}?show=song`);
  await expect(partNames(page)).toHaveCount(3);

  // Notes by hand.
  await partNames(page).filter({ hasText: "lead" }).click();
  await button(page, "Edit the notes by hand").click();
  await expect(page.getByTestId("notes-summary")).toContainText("notes written by hand");
  await page.locator(".note").first().click();
  await page.keyboard.press("Delete");

  // An effect.
  const strip = page.getByTestId("mixer").getByRole("group", { name: "lead", exact: true });
  await strip.getByRole("button", { name: "Effects" }).click();
  await strip.getByRole("button", { name: "Add echo" }).click();

  // A recording.
  await page.getByTestId("recording-file").setInputFiles(path.join(made, "Voice.wav"));
  await expect(partNames(page)).toHaveCount(4);

  // The video.
  await button(page, "Export videos").click();
  const window = page.getByTestId("video-export");
  await window.getByRole("checkbox", { name: "Vertical" }).uncheck();
  await window.getByRole("button", { name: "Save and export" }).click();
  await expect(page.getByTestId("video-export-state")).toContainText("finished", { timeout: 120_000 });
  const { score } = parseScore(await readFile(at("clip/track.score.yml"), "utf8"));
  const [lead, voice] = ["lead", "voice"].map((id) => score!.parts.find((part) => part.id === id)!);
  expect(lead!.notes!.length).toBeGreaterThan(0);
  expect(lead!.effects).toHaveLength(1);
  expect(voice!.audio).toMatchObject({ src: "assets/Voice.wav" });

  // Its sound is the one of the command line.
  expect(await scoreCli(["export", at("clip"), "--output", at("cli")], quiet)).toBe(0);
  for (const name of ["track.wav", "beats.json"])
    expect((await readFile(at("clip/build", name))).equals(await readFile(at("cli", name))), name).toBe(true);

  // The deck.
  await window.getByRole("button", { name: "Send to a deck" }).click();
  const dialog = page.getByTestId("send-to-deck");
  await dialog.getByLabel(/^Deck/).selectOption(idOf("talk.slide.md"));
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("send-done")).toContainText("The video is in Talk.");
  expect(await readFile(at("talk.slide.md"), "utf8")).toContain("![My clip](assets/clip-main-16x9.mp4)");
  const sent = await readFile(at("assets/clip-main-16x9.mp4"));
  expect(sent.equals(await readFile(at("clip/build/main-16x9.mp4")))).toBe(true);
});

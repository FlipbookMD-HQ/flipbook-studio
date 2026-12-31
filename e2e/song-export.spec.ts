import { existsSync } from "node:fs";
import { access, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { renderScore, encodeWav } from "@flipbook-md/score";
import { parseScore } from "@flipbook-md/score/browser";
import { ownStudio } from "./own-studio";

// US-73: a finished song is exported from Studio.

const studio = ownStudio(4431);
const at = (...names: string[]) => path.join(studio.workspace, ...names);
const FILES = ["beats.json", "track.mid", "track.wav"];
test.beforeEach(studio.fresh);
test.afterEach(studio.crash);

async function open(page: Page, title: string) {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(studio.url);
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByLabel("Position")).toBeEnabled({ timeout: 20_000 });
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const dialog = (page: Page) => page.getByTestId("song-export");
const press = (page: Page, name: string) => dialog(page).getByRole("button", { name, exact: true }).click();
const state = (page: Page) => page.getByTestId("export-state");
const type = async (page: Page, label: string, value: string) => {
  await page.getByLabel(label, { exact: true }).fill(value);
  await page.getByLabel(label, { exact: true }).press("Enter");
};

test("saves first, and writes the same audio as Score", async ({ page }) => {
  await open(page, "Morning song");
  await type(page, "Seed", "12");
  await button(page, "Export").click();
  await expect(dialog(page)).toContainText("Your unsaved changes are saved first.");
  await press(page, "Cancel");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId("save-state")).toHaveText("Not saved");
  await expect(access(at("my-song/build"))).rejects.toThrow();

  await button(page, "Export").click();
  await press(page, "Save and export");
  await expect(state(page)).toContainText("The song is exported.");
  await expect(page.getByTestId("export-files").getByRole("listitem")).toHaveText([
    /^my-song\/build\/track\.wav the audio/,
    /^my-song\/build\/track\.mid the notes/,
    /^my-song\/build\/beats\.json the timing/,
  ]);
  const text = await readFile(at("my-song/track.score.yml"), "utf8");
  expect(text).toMatch(/seed: +12/);
  const wav = encodeWav(await renderScore(parseScore(text).score!));
  expect((await readFile(at("my-song/build/track.wav"))).equals(wav)).toBe(true);
  await press(page, "Close");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
});

// US-84
test("exports effects, and says when one was still heard at the end", async ({ page }) => {
  await open(page, "band");
  const bell = page.getByTestId("mixer").getByRole("group", { name: "bell", exact: true });
  await bell.getByRole("button", { name: "Effects" }).click();
  await bell.getByRole("button", { name: "Add echo" }).click();
  await bell.getByRole("button", { name: "Add reverb" }).click();
  await button(page, "Export").click();
  await press(page, "Save and export");
  await expect(state(page)).toContainText("The song is exported.");
  await expect(page.getByTestId("export-warnings")).toContainText(
    /An echo or reverb still sounded when the track ended and was faded out, in: "bell"\./,
  );
  const text = await readFile(at("band.score.yml"), "utf8");
  const wav = encodeWav(await renderScore(parseScore(text).score!));
  expect((await readFile(at("build/band/track.wav"))).equals(wav)).toBe(true);
});

test("names muted parts, a song that is too loud and solo, before and after", async ({ page }) => {
  await open(page, "band");
  const strip = (id: string) => page.getByTestId("mixer").getByRole("group", { name: id, exact: true });
  await strip("snare").getByRole("button", { name: "Mute" }).click();
  await strip("bass").getByRole("button", { name: "Solo" }).click();
  await strip("kick").getByRole("textbox", { name: "Volume" }).fill("4");
  await strip("kick").getByRole("textbox", { name: "Volume" }).press("Enter");
  await expect(page.getByTestId("song-level")).toContainText("too loud");
  await button(page, "Export").click();
  const notes = page.getByTestId("export-notes");
  await expect(notes).toContainText("Muted, so missing from the export: snare.");
  await expect(notes).toContainText("Solo does not change the export");
  const [amount] = /[\d.]+ dB too loud/.exec(await notes.innerText())!;
  await press(page, "Save and export");
  const warnings = page.getByTestId("export-warnings");
  await expect(warnings).toContainText('Muted, so missing from the track: "snare".');
  await expect(warnings).toContainText(amount);
  expect((await readdir(at("build/band"))).sort()).toEqual(FILES);
});

test("cancels, and keeps the files of the last export", async ({ page }) => {
  test.setTimeout(90_000);
  const file = at("my-song/track.score.yml");
  const [head] = (await readFile(file, "utf8")).split("parts:\n");
  const part = (_: unknown, i: number) =>
    `  - { id: p${i}, rhythm: { rule: euclidean, pulses: 11, steps: 16 }, melody: { rule: markov } }\n`;
  const long = `${head!.replace("duration: 8", "duration: 90")}parts:\n${Array.from({ length: 32 }, part).join("")}`;
  await open(page, "Morning song");
  await button(page, "Export").click();
  await press(page, "Export");
  await expect(state(page)).toContainText("The song is exported.");
  const before = await Promise.all(FILES.map((name) => readFile(at("my-song/build", name))));

  await writeFile(file, long);
  await open(page, "Morning song");
  await button(page, "Export").click();
  await press(page, "Export");
  await expect(state(page)).toHaveText("Making the music…");
  await expect(dialog(page).getByRole("progressbar")).toHaveAttribute("max", "32");
  // The export goes on without its window, and without its page.
  await press(page, "Close this window");
  await open(page, "Morning song");
  await button(page, "Export").click();
  await expect(state(page)).toHaveText("Making the music…");
  // The rest of Studio still answers.
  expect((await fetch(studio.url)).ok).toBe(true);
  await page.keyboard.press("Escape");
  await expect(state(page)).toContainText("The export was cancelled.");
  await page.waitForTimeout(500);
  expect((await readdir(at("my-song/build"))).sort()).toEqual(FILES);
  for (const [i, name] of FILES.entries()) {
    expect((await readFile(at("my-song/build", name))).equals(before[i]!)).toBe(true);
  }
  // It can start again at once, also when it was cancelled right after the start.
  await press(page, "Export");
  await page.keyboard.press("Escape");
  await press(page, "Export");
  await expect(state(page)).toContainText("The song is exported.", { timeout: 40_000 });
});

test("compares both versions when the file changed outside Studio", async ({ page }) => {
  await open(page, "Morning song");
  const file = at("my-song/track.score.yml");
  await writeFile(file, (await readFile(file, "utf8")).replace(/seed: +\d+/, "seed: 99"));
  await button(page, "Export").click();
  await press(page, "Export");
  await expect(page.getByRole("heading", { name: "Changed on disk" })).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await button(page, "Use the version on disk").click();
  await expect(page.getByLabel("Seed", { exact: true })).toHaveValue("99");
  await button(page, "Export").click();
  await press(page, "Export");
  await expect(state(page)).toContainText("The song is exported.");
});

test("explains a folder that cannot be written", async ({ page }) => {
  await writeFile(at("my-song/build"), "not a folder");
  await open(page, "Morning song");
  await button(page, "Export").click();
  await press(page, "Export");
  await expect(dialog(page).getByRole("alert")).toContainText('"my-song/build" could not be written');
  await expect(button(page, "Close")).toBeEnabled();
});

/** Motion is not a dependency of Studio. This needs its built repository next to this one. */
const MOTION = path.resolve("../flipbook-motion/dist/index.js");
test("an open Motion preview plays the new music without a restart", async ({ page, context }) => {
  test.skip(!existsSync(MOTION), "flipbook-motion was not found, built, next to this repository");
  const { createProject, startPreview } = (await import(pathToFileURL(MOTION).href)) as {
    createProject(dir: string, options: { title: string }): Promise<unknown>;
    startPreview(dir: string): Promise<{ url: string; close(): Promise<void> }>;
  };
  await createProject(at("video"), { title: "My video" });
  const preview = await startPreview(at("video"));
  try {
    const player = await context.newPage();
    await player.addInitScript(() => {
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        const samples = this.buffer!.getChannelData(0);
        const sum = samples.reduce((all, value) => all + Math.abs(value), 0) / samples.length;
        ((window as unknown as { played: number[] }).played ??= []).push(sum);
        return start.apply(this, args);
      };
    });
    await player.goto(preview.url);
    const main = player.locator("main[data-revision]");
    await main.waitFor({ timeout: 20_000 });
    /** What the page plays from the start. The list would be empty again if the page had reloaded. */
    const play = async (times: number) => {
      await player.locator("#seek").fill("0");
      await player.getByRole("button", { name: "Play" }).click();
      const played = () => player.evaluate(() => (window as unknown as { played?: number[] }).played ?? []);
      await expect.poll(async () => (await played()).length).toBe(times);
      await player.getByRole("button", { name: "Pause" }).click();
      return (await played()).at(-1)!;
    };
    const heard = [await play(1)];
    // US-87: the song of a video is opened with its scene.
    await page.goto(studio.url);
    await page.getByRole("link", { name: "My video" }).click();
    await button(page, "Song").click();
    await expect(page.getByLabel("Position")).toBeEnabled({ timeout: 20_000 });
    for (const seed of ["21", "22"]) {
      const revision = (await main.getAttribute("data-revision"))!;
      await page.bringToFront();
      await type(page, "Seed", seed);
      await button(page, "Export song").click();
      await press(page, "Save and export");
      await expect(state(page)).toContainText("The song is exported.");
      await press(page, "Close");
      await player.bringToFront();
      await expect(main).not.toHaveAttribute("data-revision", revision);
      const text = await readFile(at("video/track.score.yml"), "utf8");
      const { left } = await renderScore(parseScore(text).score!);
      // The browser may use another sample rate, so compare the average.
      const sum = left.reduce((all, value) => all + Math.abs(value), 0) / left.length;
      await expect.poll(async () => player.locator("main").getAttribute("data-revision")).toBeTruthy();
      await player.waitForTimeout(500);
      const now = await play(heard.length + 1);
      expect(Math.abs(now - sum) / sum).toBeLessThan(0.01);
      expect(heard).not.toContain(now);
      heard.push(now);
    }
  } finally {
    await preview.close();
  }
});

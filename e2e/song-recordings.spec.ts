import { execFile } from "node:child_process";
import { access, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createProject } from "@flipbook-md/motion";
import { main as scoreCli } from "@flipbook-md/score/cli";
import { parseScore, readWav } from "@flipbook-md/score/browser";
import { expect, test, type Page } from "@playwright/test";
import { wavFile } from "../test/support/wav";
import { ownStudio } from "./own-studio";

// US-66: a recording, such as a voice, becomes a part of the song.

const studio = ownStudio(4443);
const at = (...names: string[]) => path.join(studio.workspace, ...names);
const FILE = at("my-song/track.score.yml");
const run = promisify(execFile);
const made = path.resolve(".e2e-config/recordings");
const quiet = { out: () => {}, err: () => {} };

test.beforeAll(async () => {
  await mkdir(made, { recursive: true });
  await writeFile(path.join(made, "Voice.wav"), wavFile({ seconds: 2 }));
  await writeFile(path.join(made, "Cut.wav"), wavFile({ seconds: 2 }).subarray(0, 50_000));
  await writeFile(path.join(made, "Text.mp3"), "This is no music.");
  await writeFile(path.join(made, "Slow.wav"), wavFile({ seconds: 2, rate: 22_050, channels: 2 }));
  const [from, to] = [path.join(made, "Voice.wav"), path.join(made, "Tune.mp3")];
  await run("ffmpeg", ["-y", "-v", "error", "-i", from, "-b:a", "128k", to]);
});
test.beforeEach(studio.fresh);
test.afterEach(studio.crash);

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const parts = (page: Page) => page.getByTestId("song-part").getByRole("button");
const block = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}: recording`) });
const field = (page: Page, name: string) => page.getByRole("textbox", { name: new RegExp(`^${name}`) });
const pick = (page: Page, name: string) =>
  page.getByTestId("recording-file").setInputFiles(path.join(made, name));
const drawing = (page: Page) => page.locator(".track-drawing");
async function open(page: Page) {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(studio.url);
  await page.getByRole("link", { name: "Morning song" }).click();
  await expect(page.getByLabel("Position")).toBeEnabled();
}
const save = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  return parseScore(await readFile(FILE, "utf8")).score!.parts.at(-1)!;
};

test("adds a WAV file as it is, and an MP3 file as WAV", async ({ page }) => {
  await open(page);
  await pick(page, "Voice.wav");
  await expect(parts(page)).toHaveText([/lead/, /voice\s*recording/]);
  await expect(parts(page).nth(1)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("recording-source")).toHaveText("assets/Voice.wav, 2 seconds");
  await expect(drawing(page)).toHaveAttribute("data-waves", "1");
  // It has no rules and no sound of its own.
  await expect(page.getByLabel("Rhythm rule")).toHaveCount(0);
  await expect(page.getByTestId("sound-editor")).toHaveCount(0);
  expect(await save(page)).toMatchObject({ id: "voice", audio: { src: "assets/Voice.wav", at: 0, from: 0 } });
  const stored = await readFile(at("my-song/assets/Voice.wav"));
  expect(stored.equals(await readFile(path.join(made, "Voice.wav")))).toBe(true);

  await pick(page, "Tune.mp3");
  await expect(parts(page)).toHaveText([/lead/, /voice/, /tune/]);
  await expect(drawing(page)).toHaveAttribute("data-waves", "2");
  const tune = await save(page);
  expect(tune.audio!.src).toBe("assets/Tune.wav");
  const { samples } = readWav(await readFile(at("my-song/assets/Tune.wav")));
  expect(samples!.length / 48_000).toBeCloseTo(2, 0);

  // Another rate and two channels work too.
  await pick(page, "Slow.wav");
  await expect(parts(page)).toHaveCount(4);
  await save(page);
  const slow = readWav(await readFile(at("my-song/assets/Slow.wav"))).samples!;
  expect(slow.length / 48_000).toBeCloseTo(2, 1);

  // Studio's export is the one of the command line.
  await button(page, "Export").click();
  await page.getByTestId("song-export").getByRole("button", { name: "Export", exact: true }).click();
  await expect(page.getByTestId("export-state")).toContainText("The song is exported.");
  expect(await scoreCli(["export", FILE, "--output", at("cli")], quiet)).toBe(0);
  for (const name of ["track.wav", "track.mid", "beats.json"])
    expect((await readFile(at("my-song/build", name))).equals(await readFile(at("cli", name))), name).toBe(
      true,
    );
});

test("says why a file cannot be used, and changes nothing", async ({ page }) => {
  await open(page);
  const alert = page.getByTestId("timeline").getByRole("alert");
  await pick(page, "Cut.wav");
  await expect(alert).toHaveText(
    "Cut.wav: The end of the recording is missing. Export or copy the file again.",
  );
  await pick(page, "Text.mp3");
  await expect(alert).toContainText(
    "Text.mp3 is damaged, or is not a sound file that this browser can read.",
  );
  await expect(alert).toContainText("WAV and MP3 work in every browser.");
  await expect(parts(page)).toHaveCount(1);
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  await expect(access(at("my-song/assets"))).rejects.toThrow();
  await pick(page, "Voice.wav");
  await expect(parts(page)).toHaveCount(2);
  await expect(alert).toHaveCount(0);
});

test("opens a song whose recording is gone, and says so", async ({ page }) => {
  const text = await readFile(FILE, "utf8");
  await writeFile(FILE, `${text.trimEnd()}\n  - { id: voice, audio: { src: assets/gone.wav, at: 0 } }\n`);
  await page.goto(studio.url);
  await page.getByRole("link", { name: "Morning song" }).click();
  await expect(parts(page)).toHaveText([/lead/, /voice/]);
  await parts(page).nth(1).click();
  await expect(page.getByTestId("timeline").getByRole("alert")).toContainText("The file is missing.");
  await expect(page.getByText("assets/gone.wav: The file is missing.")).toBeVisible();
  // Without the part, the song plays again.
  await button(page, "Remove part").click();
  await expect(parts(page)).toHaveCount(1);
  await expect(page.getByText("assets/gone.wav: The file is missing.")).toHaveCount(0);
  await expect(page.getByLabel("Position")).toBeEnabled();
});

test("moves and cuts it with the mouse, the keyboard and numbers", async ({ page }) => {
  await open(page);
  await pick(page, "Voice.wav");
  const voice = block(page, "voice");
  // Until its file was read, nobody knows how long it is.
  await expect(drawing(page)).toHaveAttribute("data-waves", "1");
  await expect(voice).toBeVisible();
  await voice.scrollIntoViewIfNeeded();
  const { bpm } = parseScore(await readFile(FILE, "utf8")).score!.tempo[0]!;
  const long = (2 * bpm) / 60;
  const box = async () => (await voice.boundingBox())!;
  await expect(voice).toHaveAccessibleName(new RegExp(`${Math.round(long * 100) / 100} beats`));
  const size = (await box()).width / long;

  // One drag is one step for Undo.
  const middle = async () => {
    const { x, y, width, height } = await box();
    return { x: x + width / 2, y: y + height / 2 };
  };
  const from = await middle();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(from.x + i * size, from.y);
  await page.mouse.up();
  expect((await save(page)).audio).toMatchObject({ at: 6 });
  await button(page, "Undo").click();
  expect((await save(page)).audio).toMatchObject({ at: 0 });
  await button(page, "Redo").click();

  // The right edge cuts the end.
  const { x, y, width } = await box();
  await page.mouse.move(x + width - 2, y + 20);
  await page.mouse.down();
  await page.mouse.move(x + width - 2 - 1.2 * size, y + 20, { steps: 4 });
  await page.mouse.up();
  const cut = (await save(page)).audio!;
  expect(cut.at).toBe(6);
  expect((cut.to! * bpm) / 60 + 6).toBeCloseTo(Math.round(6 + long - 1.2), 2);

  await voice.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(field(page, "First beat")).toHaveValue("6");
  await page.keyboard.press("Alt+ArrowRight");
  const start = (await save(page)).audio!;
  expect(start).toMatchObject({ at: 6, to: cut.to });
  expect(start.from).toBeCloseTo(60 / bpm, 3);
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  expect((await save(page)).audio!.to).toBeUndefined();

  await field(page, "Start in the file").fill("0.2");
  await field(page, "Start in the file").press("Enter");
  await field(page, "End in the file").fill("1.5");
  await field(page, "End in the file").press("Enter");
  expect((await save(page)).audio).toMatchObject({ at: 6, from: 0.2, to: 1.5 });
  await field(page, "End in the file").fill("7");
  await field(page, "End in the file").press("Enter");
  await expect(page.getByText(/Use a time from 0.2 to 2 seconds/)).toBeVisible();
});

test("keeps its length when the tempo changes, and can be heard", async ({ page }) => {
  await open(page);
  await pick(page, "Voice.wav");
  const voice = block(page, "voice");
  // Until its file was read, nobody knows how long it is.
  await expect(drawing(page)).toHaveAttribute("data-waves", "1");
  const beats = async () =>
    Number(/recording, ([\d.]+) beats/.exec((await voice.getAttribute("aria-label"))!)![1]);
  const before = await beats();
  const bpm = Number(await field(page, "Tempo").inputValue());
  await field(page, "Tempo").fill(String(bpm / 2));
  await field(page, "Tempo").press("Enter");
  await expect.poll(beats).toBeCloseTo(before / 2, 1);
  expect((await save(page)).audio).toEqual({ src: "assets/Voice.wav", at: 0, from: 0 });

  await page
    .getByTestId("mixer")
    .getByRole("group", { name: "voice" })
    .getByRole("button", { name: "Solo" })
    .click();
  await button(page, "Play").click();
  await expect(page.getByTestId("mixer")).toBeVisible();
  await expect.poll(() => page.getByLabel("Position").inputValue().then(Number)).toBeGreaterThan(0.3);
  await expect(page.getByTestId("song-problem")).toHaveCount(0);
});

test("lets a scene follow only its loudness", async ({ page }) => {
  await createProject(at("clip"), { title: "My clip" });
  const url = `${studio.url}videos/${Buffer.from("clip").toString("base64url")}`;
  await page.goto(`${url}?show=song`);
  await expect(parts(page)).toHaveCount(3);
  await pick(page, "Voice.wav");
  await expect(parts(page)).toHaveCount(4);
  await page.getByRole("group", { name: "What to work on" }).getByRole("button", { name: "Scene" }).click();
  await page.getByTestId("scene-objects").getByRole("button", { name: /^bar/ }).first().click();
  const animation = page.getByTestId("animation").first();
  await expect(animation).toContainText("voice is a recording without notes.");
  const offered = () => animation.getByLabel("Part").locator("option").allTextContents();
  expect(await offered()).not.toContain("voice");
  await animation.getByLabel("Follows").selectOption({ label: "How loud it is" });
  expect(await offered()).toContain("voice");
  await animation.getByLabel("Part").selectOption("voice");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  expect(await readFile(at("clip/main.scene.yml"), "utf8")).toMatch(
    /on: energy[^}]*part: voice|part: voice[^}]*on: energy/s,
  );
});

test("goes with the project to another place", async ({ page }) => {
  await open(page);
  await pick(page, "Voice.wav");
  await expect(parts(page)).toHaveCount(2);
  await save(page);
  await cp(at("my-song"), path.join(made, "moved"), { recursive: true, force: true });
  expect(await readdir(path.join(made, "moved/assets"))).toEqual(["Voice.wav"]);
  expect(await scoreCli(["check", path.join(made, "moved")], quiet)).toBe(0);
});

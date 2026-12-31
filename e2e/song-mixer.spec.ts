import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { renderScore } from "@flipbook-md/score";
import { parseScore } from "@flipbook-md/score/browser";
import { ownStudio } from "./own-studio";

// US-67: the parts are balanced while the song plays.

const studio = ownStudio(4430);
const BAND = path.join(studio.workspace, "band.score.yml");
test.beforeEach(studio.fresh);
test.afterEach(studio.crash);

async function open(page: Page) {
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(studio.url);
  await page.getByRole("link", { name: "band" }).click();
  await expect(page.getByLabel("Position")).toBeEnabled();
}
const mixer = (page: Page) => page.getByTestId("mixer");
const strip = (page: Page, id: string) => mixer(page).getByRole("group", { name: id, exact: true });
const volume = (page: Page, id: string) => strip(page, id).getByRole("textbox", { name: "Volume" });
const button = (page: Page, id: string, name: string) =>
  strip(page, id).getByRole("button", { name, exact: true });
const notes = (page: Page) => page.getByTestId("mixer-notes");
const level = (page: Page) => page.getByTestId("song-level");
const type = async (page: Page, id: string, value: string) => {
  await volume(page, id).fill(value);
  await volume(page, id).press("Enter");
};
const save = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  return readFile(BAND, "utf8");
};
/** The highest that the meter goes in a while. */
const meter = (page: Page, ms = 1200) =>
  page.getByTestId("meter-bar").evaluate(async (bar, ms) => {
    let most = 0;
    for (const end = performance.now() + ms; performance.now() < end;) {
      await new Promise(requestAnimationFrame);
      most = Math.max(most, Number((bar as HTMLElement).style.getPropertyValue("--level")));
    }
    return most;
  }, ms);

test("a dragged slider changes the playing song, and is one undo step", async ({ page }) => {
  await open(page);
  const before = await readFile(BAND, "utf8");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  const slider = strip(page, "bell").getByRole("slider", { name: "Pan slider" });
  await slider.scrollIntoViewIfNeeded();
  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width * (0.5 - i * 0.06), y);
  await page.mouse.up();
  await expect(slider).toHaveAttribute("aria-valuetext", "100% left");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  expect(parseScore(await save(page)).score!.parts[5]).toMatchObject({ id: "bell", pan: -1 });
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "Middle");
  expect(await save(page)).toBe(before);
});

test("works with the keyboard, from silence to the loudest", async ({ page }) => {
  await open(page);
  const slider = strip(page, "bass").getByRole("slider", { name: "Volume slider" });
  await slider.focus();
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "Silent");
  await slider.press("ArrowRight");
  await expect(volume(page, "bass")).toHaveValue("0.002");
  await slider.press("ArrowRight");
  await expect(volume(page, "bass")).toHaveValue("0.006");
  await slider.press("End");
  await expect(volume(page, "bass")).toHaveValue("4");
  await expect(slider).toHaveAttribute("aria-valuetext", "12.0 dB");
  await type(page, "bass", "5");
  await expect(strip(page, "bass").getByRole("alert")).toBeVisible();
  await type(page, "bass", "1");
  await button(page, "bass", "Solo").focus();
  await page.keyboard.press("Space");
  await expect(button(page, "bass", "Solo")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
});

test("mute is saved and solo is not, and mute wins", async ({ page }) => {
  await open(page);
  const before = await readFile(BAND, "utf8");
  for (const id of ["snare", "bell"]) await button(page, id, "Mute").click();
  await expect(notes(page)).toContainText("Muted, so missing from an export: snare, bell.");
  const text = await save(page);
  const { score } = parseScore(text);
  expect(score!.parts.filter((part) => part.mute).map((part) => part.id)).toEqual(["snare", "bell"]);
  // Score says the same when the song is exported.
  const { warnings } = await renderScore({ ...score!, duration: 1 });
  expect(warnings.find(({ code }) => code === "PART_MUTED")!.message).toContain('"snare", "bell"');

  for (const id of ["bell", "kick", "bass"]) await button(page, id, "Solo").click();
  await expect(notes(page)).toContainText("You hear only kick, bass, bell.");
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  const silent = mixer(page).locator("li[data-silent] strong");
  await expect(silent).toHaveText(["snare", "hat", "strings", "bell"]);
  // Another name keeps it.
  await page.getByTestId("song-part").getByRole("button").filter({ hasText: "bass" }).click();
  await page.getByRole("textbox", { name: "Part name" }).fill("low");
  await page.getByRole("textbox", { name: "Part name" }).press("Enter");
  await expect(button(page, "low", "Solo")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(button(page, "bass", "Solo")).toHaveAttribute("aria-pressed", "true");
  for (const id of ["kick", "bass"]) await button(page, id, "Solo").click();
  await expect(notes(page)).toContainText("Nothing is heard, because every part with solo is muted");
  await page.getByRole("button", { name: "Turn solo off" }).click();
  await expect(silent).toHaveText(["snare", "bell"]);

  for (const id of ["snare", "bell"]) await button(page, id, "Mute").click();
  await expect(notes(page)).toBeEmpty();
  expect(await save(page)).toBe(before);
});

test("the meter shows a song that is too loud, a quiet one and silence", async ({ page }) => {
  await open(page);
  await expect(level(page)).toContainText("The loudest moment is at");
  expect(await meter(page, 200)).toBe(0);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  const usual = await meter(page);
  expect(usual).toBeGreaterThan(0.4);
  await type(page, "kick", "4");
  await expect(level(page)).toContainText("dB too loud");
  // Before it is turned down, so over the limit of 0 dB.
  expect(await meter(page, 2500)).toBeGreaterThan(0.8);
  const { warnings } = await renderScore(parseScore(await save(page)).score!);
  const [amount] = /[\d.]+ dB/.exec(warnings.find(({ code }) => code === "LEVEL_REDUCED")!.message)!;
  await expect(level(page)).toContainText(`${amount} too loud`);

  for (const id of ["kick", "snare", "hat", "bass", "strings", "bell"])
    await button(page, id, "Mute").click();
  await expect(notes(page)).toContainText("Every part is muted, so the song is silent.");
  await expect(level(page)).toHaveText("The song is silent.");
  await page.waitForTimeout(1500);
  expect(await meter(page, 500)).toBe(0);
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
});

// US-84
test("adds, changes, reorders, bypasses and removes effects while the song plays", async ({ page }) => {
  await open(page);
  const before = await readFile(BAND, "utf8");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  const bell = strip(page, "bell");
  const now = bell.getByTestId("effects-now");
  const effect = (name: string) => bell.getByRole("listitem", { name: new RegExp(`^${name}, effect`) });
  const saved = async () => parseScore(await save(page)).score!.parts[5]!.effects;
  await expect(now).toHaveText("None");
  await button(page, "bell", "Effects").click();
  await button(page, "bell", "Add echo").click();
  await button(page, "bell", "Add filter").click();
  await expect(now).toHaveText("Echo → Filter");
  await effect("Echo").getByRole("textbox", { name: "Time" }).fill("1/3");
  await effect("Echo").getByRole("textbox", { name: "Time" }).press("Enter");
  await effect("Echo").getByRole("textbox", { name: "Feedback" }).fill("0.95");
  await effect("Echo").getByRole("textbox", { name: "Feedback" }).press("Enter");
  await expect(effect("Echo").getByRole("alert")).toContainText("at most 0.9");
  await effect("Echo").getByRole("textbox", { name: "Feedback" }).press("Escape");
  await effect("Filter").getByRole("combobox", { name: "Keeps" }).selectOption("high");
  expect(await saved()).toEqual([
    { kind: "echo", time: expect.closeTo(1 / 3), feedback: 0.4, mix: 0.3 },
    { kind: "filter", type: "high", cutoff: 1200, q: 0.7 },
  ]);

  // The order, with the keyboard. The effect keeps the focus.
  await effect("Filter").getByRole("button", { name: "Move Filter earlier" }).press("Enter");
  await expect(now).toHaveText("Filter → Echo");
  await expect(effect("Filter")).toBeFocused();
  await effect("Filter").getByRole("button", { name: "Bypass" }).click();
  await expect(now).toHaveText("Filter (off) → Echo");
  expect(await saved()).toMatchObject([{ kind: "filter", cutoff: 1200, bypass: true }, { kind: "echo" }]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(now).toHaveText("Filter → Echo");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(now).toHaveText("Echo → Filter");
  await page.getByRole("button", { name: "Redo" }).click();

  // A drag is one step.
  const slider = effect("Echo").getByRole("slider", { name: "Mix slider" });
  await slider.focus();
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuetext", "100%");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(slider).toHaveAttribute("aria-valuetext", "30%");

  await button(page, "bell", "Add reverb").click();
  await button(page, "bell", "Add reverb").click();
  await expect(button(page, "bell", "Add echo")).toBeDisabled();
  await expect(bell).toContainText("A part can have 4 effects.");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  for (const name of ["Filter", "Echo", "Reverb", "Reverb"])
    await effect(name)
      .first()
      .getByRole("button", { name: `Remove ${name}` })
      .click();
  await expect(now).toHaveText("None");
  // The file is as it was before the first one.
  expect(await save(page)).toBe(before);
});

test("solo can be used by who may not change the song", async ({ page }) => {
  // The same page as a viewer of a team sees it.
  await page.route("**/api/auth/session", async (route) => {
    const response = await route.fetch();
    const names = { id: "v", username: "v", displayName: "V", email: "" };
    const user = { ...names, role: "viewer", disabled: false, createdAt: "" };
    await route.fulfill({ response, json: { ...(await response.json()), mode: "team", user } });
  });
  await open(page);
  await expect(page.getByTestId("save-state")).toHaveText("Read-only");
  await expect(volume(page, "kick")).toBeDisabled();
  await expect(button(page, "kick", "Mute")).toBeDisabled();
  await button(page, "kick", "Solo").click();
  await expect(notes(page)).toContainText("You hear only kick.");
});

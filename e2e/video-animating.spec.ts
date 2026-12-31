import { cp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProject } from "@flipbook-md/motion";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { parse } from "yaml";
import { ownStudio } from "./own-studio";

// US-68: settings that follow the music, and keyframes. The song has 120 beats a minute.

const worker = Number(process.env.TEST_PARALLEL_INDEX ?? 0);
const studio = ownStudio(4530 + worker);
const example = path.resolve(`.e2e-config/example-animating-${worker}`);
const folder = path.join(studio.workspace, "clip");
const file = path.join(folder, "main.scene.yml");
const SCENE = `version: 1
duration: track
timing: build/beats.json
background: "#102030"
nodes:
  # The square.
  - { id: flat, type: shape, space: 2d, shape: rect, size: [0.4, 0.4], position: [0, 0], color: "#00ff00" }
  - { id: robot, type: character, space: 3d, src: assets/robot.glb, scale: 0.4, idle: Idle }
`;
/** The robot moves by itself, so pictures are compared without it. */
const ALONE = SCENE.replace(/ {2}- \{ id: robot.*\n/, "");
const KEYS = `animations:
  - target: flat.position
    keys:
      - { time: 0, value: [0, 0] } # start
      - { time: 4, value: [0.4, 0] }
`;

test.beforeAll(async () => {
  await rm(example, { recursive: true, force: true });
  await createProject(example, { title: "My clip" });
});
test.beforeEach(() => studio.fresh());
test.afterEach(() => studio.crash());

async function open(page: Page, scene = SCENE, hasSong = true) {
  await cp(example, folder, { recursive: true });
  await writeFile(file, scene);
  if (!hasSong) {
    await rm(path.join(folder, "track.score.yml"));
    await rm(path.join(folder, "build"), { recursive: true });
    await writeFile(
      path.join(folder, "project.yml"),
      "version: 1\ntitle: My clip\nscenes: [main.scene.yml]\n",
    );
  }
  await page.goto(`${studio.url}videos/${Buffer.from("clip").toString("base64url")}`);
  await expect(canvas(page)).toBeVisible({ timeout: 20_000 });
}
const canvas = (page: Page) => page.locator('figure[data-format="16x9"][data-ready] canvas');
const row = (page: Page, id: string) =>
  page
    .getByTestId("scene-objects")
    .locator(".object-name")
    .filter({ has: page.getByText(id, { exact: true }) });
const cards = (page: Page) => page.getByTestId("animation");
async function add(page: Page, goal: string, source: string) {
  const form = page.getByRole("group", { name: "Add an animation" });
  await form.getByLabel("Animate").selectOption({ label: goal });
  await form.getByLabel("With").selectOption({ label: source });
  await form.getByRole("button", { name: "Add animation" }).click();
}
async function fill(where: Page | Locator, label: string, value: string) {
  const field = where.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press("Enter");
}
const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true });
async function save(page: Page) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  return parse(await readFile(file, "utf8"));
}
const seek = (page: Page, time: number) =>
  page.getByRole("slider", { name: "Position" }).evaluate((input: HTMLInputElement, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, time);
/** Waits until the picture shows a time. */
async function drawnAt(page: Page, time: number) {
  // Without a graphics card, the picture can come later than the marker.
  await expect
    .poll(async () => Math.abs(Number(await canvas(page).getAttribute("data-time")) - time), {
      timeout: 15_000,
    })
    .toBeLessThan(0.05);
}
/** The picture at a time, without the handles. */
async function pictureAt(page: Page, time: number) {
  await seek(page, time);
  await drawnAt(page, time);
  await page.waitForTimeout(250);
  // Between two pixels, a picture can be one pixel higher.
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    document.querySelector(".video-stage")!.scrollTop = 0;
  });
  const image = await canvas(page).screenshot({ style: ".scene-handles { visibility: hidden !important; }" });
  return image.toString("base64");
}
const key = (page: Page, lane: string, i: number) => page.getByTestId(`lane-${lane}`).locator(".key").nth(i);
const editor = (page: Page) => page.getByTestId("key-editor");

test("a setting follows beats, notes and loudness, and moves with the song", async ({ page }) => {
  await open(page, ALONE);
  await row(page, "flat").click();
  const still = await pictureAt(page, 1);
  expect(await pictureAt(page, 1.4)).toBe(still);
  await add(page, "Scale", "The beat");
  // On a beat it is larger, and just before the next one it is back.
  const beat = await pictureAt(page, 1);
  const between = await pictureAt(page, 1.4);
  expect(beat).not.toBe(between);
  await fill(cards(page), "Every beat", "4");
  await expect(cards(page).getByLabel("Every beats", { exact: true })).toHaveValue("4");
  // Two seconds are one bar, so this beat is quiet now.
  expect(await pictureAt(page, 1)).toBe(between);
  await cards(page).getByLabel("Follows").selectOption({ label: "The notes of a part" });
  await expect(cards(page).getByLabel("Part")).toHaveValue("kick");
  await cards(page).getByLabel("Follows").selectOption({ label: "How loud it is" });
  await fill(cards(page), "When it is loud", "3");
  await expect
    .poll(async () => (await pictureAt(page, 1)) !== (await pictureAt(page, 1.4)), { timeout: 15_000 })
    .toBe(true);
  const { animations } = await save(page);
  expect(animations).toEqual([{ target: "flat.scale", on: "energy", part: "kick", from: 1, to: 3 }]);
  expect(await readFile(file, "utf8")).toContain("# The square.");
});

test("the strength, length and curve change while it plays, each as one step", async ({ page }) => {
  await open(page);
  await row(page, "flat").click();
  await add(page, "Scale", "The beat");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await fill(cards(page), "On the beat", "2");
  await fill(cards(page), "Length seconds", "0.4");
  await cards(page).getByLabel("Curve").selectOption({ label: "Even" });
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  const { animations } = await save(page);
  expect(animations[0]).toEqual({
    ...{ target: "flat.scale", on: "beat", every: 1 },
    ...{ from: 2, to: 1, length: 0.4, ease: "linear" },
  });
  for (let i = 0; i < 4; i++) await undo(page).click();
  await expect(undo(page)).toBeDisabled();
  await expect(cards(page)).toHaveCount(0);
});

test("an animation follows the new notes of its part", async ({ page }) => {
  await open(
    page,
    `${ALONE}animations:\n  - { target: flat.scale, on: note, part: lead, from: 2, to: 1, length: 0.1 }\n`,
  );
  // Five notes in a bar of two seconds, and then sixteen. These times are just after new ones.
  const at = async () => {
    const pictures: string[] = [];
    for (const time of [0.15, 0.28, 0.4, 0.65, 0.78]) pictures.push(await pictureAt(page, time));
    return pictures.join();
  };
  const before = await at();
  await page.getByRole("button", { name: "Song", exact: true }).click();
  await page.getByRole("button", { name: /^lead/ }).first().click();
  await fill(page, "Hits", "16");
  await page.getByRole("button", { name: "Scene", exact: true }).click();
  await expect.poll(at, { timeout: 20_000 }).not.toBe(before);
});

test("a character plays its own movements on beats and notes", async ({ page }) => {
  await open(page);
  await row(page, "robot").click();
  const still = await pictureAt(page, 0.5);
  await add(page, "Its own movement", "The beat");
  await expect(cards(page).getByLabel("Movement", { exact: true }).locator("option")).toContainText([
    "Dance",
  ]);
  await cards(page).getByLabel("Movement", { exact: true }).selectOption("Jump");
  await expect.poll(() => pictureAt(page, 0.5)).not.toBe(still);
  // A second movement is no conflict.
  await add(page, "Its own movement", "The notes of a part");
  await expect(cards(page)).toHaveCount(2);
  const { animations } = await save(page);
  expect(animations[0]).toEqual({ target: "robot", on: "beat", every: 4, clip: "Jump" });
  expect(animations[1]).toMatchObject({ target: "robot", on: "note", part: "kick" });
});

test("explains a second animation, and replaces it or uses a group", async ({ page }) => {
  await open(page);
  await row(page, "flat").click();
  await add(page, "Scale", "The beat");
  await add(page, "Scale", "The notes of a part");
  const taken = page.getByTestId("animation-taken");
  await expect(taken).toContainText("already has an animation, and only one can change it");
  await taken.getByRole("button", { name: "Cancel" }).click();
  await expect(cards(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Add animation" }).click();
  await taken.getByRole("button", { name: "Replace it" }).click();
  await expect(cards(page).getByLabel("Follows")).toHaveValue("note");
  await add(page, "Scale", "The beat");
  await taken.getByRole("button", { name: "Keep it, and animate a group around it" }).click();
  await expect(page.getByTestId("node-settings")).toContainText("group");
  await expect(cards(page).getByLabel("Follows")).toHaveValue("beat");
  await row(page, "flat").click();
  await add(page, "Color", "The beat");
  await add(page, "Color", "The beat");
  await expect(taken).toContainText("A group has no color of its own.");
  await expect(taken.getByRole("button", { name: /group/ })).toHaveCount(0);
});

test("without a song, only keyframes are offered", async ({ page }) => {
  await open(page, SCENE.replace("duration: track\ntiming: build/beats.json", "duration: 4"), false);
  await row(page, "robot").click();
  await expect(page.getByTestId("animations")).toContainText("Without a song, there is no music to follow.");
  await expect(page.getByLabel("With", { exact: true }).locator("option")).toHaveText(["Keyframes"]);
  await expect(page.getByLabel("Animate", { exact: true }).locator("option")).not.toContainText([
    "Its own movement",
  ]);
  await add(page, "Turn", "Keyframes");
  await expect(key(page, "rotation", 0)).toBeVisible();
  await expect(page.getByLabel("Snap to the beat")).toHaveCount(0);
});

test("keyframes are added, dragged to the beat, moved with the keyboard and removed", async ({ page }) => {
  await open(page);
  await row(page, "flat").click();
  await seek(page, 1);
  await add(page, "Scale", "Keyframes");
  await expect(key(page, "scale", 0)).toHaveAttribute("aria-pressed", "true");
  await seek(page, 3);
  await expect(editor(page)).toContainText("A new value here adds one.");
  await fill(editor(page), "Scale", "2");
  await expect(key(page, "scale", 1)).toHaveAccessibleName("Scale, keyframe 2 at 0:03.00");
  expect(await pictureAt(page, 1)).not.toBe(await pictureAt(page, 3));

  const drag = async (i: number, time: number) => {
    // On a low window, the timeline can be out of view.
    await key(page, "scale", i).scrollIntoViewIfNeeded();
    const lane = (await page.getByTestId("lane-scale").boundingBox())!;
    const box = (await key(page, "scale", i).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(lane.x + (lane.width * time) / 8, lane.y + 15, { steps: 6 });
    await page.mouse.up();
  };
  await drag(1, 5.1);
  await expect(key(page, "scale", 1)).toHaveAccessibleName("Scale, keyframe 2 at 0:05.00");
  await undo(page).click();
  await expect(key(page, "scale", 1)).toHaveAccessibleName("Scale, keyframe 2 at 0:03.00");
  // It stops one picture beside the other, and never takes its time.
  await drag(1, 0.2);
  await expect(key(page, "scale", 1)).toHaveAccessibleName("Scale, keyframe 2 at 0:01.03");
  await undo(page).click();
  await page.getByLabel("Snap to the beat").uncheck();
  await drag(1, 5.12);
  await expect(key(page, "scale", 1)).toHaveAccessibleName(/at 0:05\.1/);
  await undo(page).click();
  await page.getByLabel("Snap to the beat").check();

  await key(page, "scale", 1).focus();
  await page.keyboard.press("ArrowRight");
  await expect(key(page, "scale", 1)).toHaveAccessibleName("Scale, keyframe 2 at 0:03.50");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await expect(editor(page)).toContainText("on keyframe 2");
  await editor(page).getByLabel("Way to it").selectOption({ label: "Slow end" });
  await fill(editor(page), "Time seconds", "1");
  await expect(editor(page).getByRole("alert")).toContainText("There is no room at that time.");
  await page.keyboard.press("Escape");
  const { animations } = await save(page);
  expect(animations).toEqual([
    {
      target: "flat.scale",
      keys: [
        { time: 1, value: 1 },
        { time: 3, value: 2, ease: "out" },
      ],
    },
  ]);
  await key(page, "scale", 1).press("Delete");
  await expect(page.getByTestId("lane-scale").locator(".key")).toHaveCount(1);
  await key(page, "scale", 0).press("Delete");
  await expect(page.getByTestId("keyframes")).toHaveCount(0);
});

test("a color has keyframes too", async ({ page }) => {
  await open(page);
  await row(page, "flat").click();
  await add(page, "Color", "Keyframes");
  await seek(page, 2);
  await editor(page).getByLabel("Color").fill("#ff0000");
  await expect(key(page, "color", 1)).toBeVisible();
  const { animations } = await save(page);
  expect(animations[0].keys).toEqual([
    { time: 0, value: "#00ff00" },
    { time: 2, value: "#ff0000", ease: "in-out" },
  ]);
});

test(
  "a drag in the picture changes the keyframe at the marker, or adds one",
  { tag: "@browsers" },
  async ({ page }) => {
    await open(page, SCENE + KEYS);
    await row(page, "flat").click();
    const move = page.locator('figure[data-format="16x9"] [data-handle="move"]');
    const drag = async (x: number, y: number) => {
      const [box, all] = [(await move.boundingBox())!, (await canvas(page).boundingBox())!];
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + x * all.width, box.y + box.height / 2 + y * all.height, {
        steps: 6,
      });
      await page.mouse.up();
    };
    const problem = page.getByTestId("placing-problem");
    await drag(0, -0.2);
    await expect(problem).toContainText("An animation decides where flat is.");
    await expect(undo(page)).toBeDisabled();
    await problem.getByRole("button", { name: "Change the keyframe at the marker" }).click();
    await drag(0, -0.25);
    await expect(page.getByTestId("lane-position").locator(".key")).toHaveCount(2);
    await seek(page, 2);
    await drawnAt(page, 2);
    await page.waitForTimeout(200);
    await drag(0, 0.25);
    await expect(page.getByTestId("lane-position").locator(".key")).toHaveCount(3);
    const { animations } = await save(page);
    const [first, middle, last] = animations[0].keys;
    expect(first.value[0]).toBeCloseTo(0, 1);
    expect(first.value[1]).toBeCloseTo(0.5, 1);
    expect(middle.time).toBe(2);
    // Halfway between the two, and then down again.
    expect(middle.value[0]).toBeCloseTo(0.2, 1);
    expect(middle.value[1]).toBeCloseTo(-0.25, 1);
    expect(last).toEqual({ time: 4, value: [0.4, 0] });
    expect(await readFile(file, "utf8")).toContain("# start");
    // One drag is one step.
    await undo(page).click();
    await undo(page).click();
    await expect(undo(page)).toBeDisabled();
  },
);

test("a new tempo offers to move the keyframes with the beats, as one step", async ({ page }) => {
  await open(page, SCENE + KEYS);
  await page.getByRole("button", { name: "Song", exact: true }).click();
  await fill(page, "Tempo beats per minute", "160");
  const offer = page.getByTestId("tempo-offer");
  await expect(offer).toContainText("The tempo changed from 120 to 160.");
  await offer.getByRole("button", { name: "Move them with the beats" }).click();
  await expect(offer).toHaveCount(0);
  expect((await save(page)).animations[0].keys.map(({ time }: { time: number }) => time)).toEqual([0, 3]);
  await undo(page).click();
  await expect(undo(page)).toBeDisabled();
  await fill(page, "Tempo beats per minute", "90");
  await offer.getByRole("button", { name: "Keep their seconds" }).click();
  await expect(offer).toHaveCount(0);
  expect((await save(page)).animations[0].keys.map(({ time }: { time: number }) => time)).toEqual([0, 4]);
});

test("a tempo line offers to move the keyframes too", async ({ page }) => {
  await open(page, SCENE + KEYS);
  await page.getByRole("button", { name: "Song", exact: true }).click();
  const offer = page.getByTestId("tempo-offer");
  await page.getByRole("button", { name: "Add a tempo change" }).click();
  const tempo = page.getByTestId("tempo-fields");
  // It is the same speed at first, so nothing moved.
  await expect(tempo).toBeVisible();
  await expect(offer).toHaveCount(0);
  await tempo.getByLabel("Beats per minute", { exact: true }).fill("240");
  await page.keyboard.press("Enter");
  await expect(offer).toContainText("The tempo of the song changed.");
  await offer.getByRole("button", { name: "Move them with the beats" }).click();
  // Two seconds at 120, and the rest twice as fast.
  expect((await save(page)).animations[0].keys.map(({ time }: { time: number }) => time)).toEqual([0, 3]);
});

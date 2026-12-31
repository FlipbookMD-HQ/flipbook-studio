import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProject } from "@flipbook-md/motion";
import { expect, type Page, test } from "@playwright/test";
import { parse } from "yaml";
import { ownStudio } from "./own-studio";

// US-90: objects are added and placed by hand, in every browser.

const worker = Number(process.env.TEST_PARALLEL_INDEX ?? 0);
const studio = ownStudio(4470 + worker);
const example = path.resolve(`.e2e-config/example-placing-${worker}`);
const file = (name: string) => path.join(studio.workspace, "clip", name);
const SCENE = "main.scene.yml";
type Format = "9x16" | "16x9";

/** Simple shapes at known places. */
const scene = (nodes: string, rest = "") => `# My scene.
version: 1
duration: 4
background: "#102030"
nodes:
${nodes}
framing:
  "9x16": { camera: { position: [0, 0, 8], lookAt: [0, 0, 0], fov: 40 } }
  "16x9": { camera: { position: [0, 0, 8], lookAt: [0, 0, 0], fov: 40 } }
${rest}`;
const FLAT = scene(`  # The large one is behind.
  - { id: back, type: shape, space: 2d, shape: rect, size: [1.6, 1.6], color: "#0000ff" } # blue
  - { id: front, type: shape, space: 2d, shape: rect, size: [0.6, 0.6], color: "#00ff00" }`);

test.beforeAll(async () => {
  await rm(example, { recursive: true, force: true });
  await createProject(example, { title: "My clip" });
});
test.beforeEach(async () => {
  await studio.fresh();
  await cp(example, path.join(studio.workspace, "clip"), { recursive: true });
});
test.afterEach(() => studio.crash());

async function open(page: Page, text?: string) {
  if (text) await writeFile(file(SCENE), text);
  await page.goto(`${studio.url}videos/${Buffer.from("clip").toString("base64url")}`);
  for (const format of ["9x16", "16x9"] as const)
    await expect(picture(page, format).locator("canvas")).toBeVisible({ timeout: 20_000 });
}
const picture = (page: Page, format: Format = "16x9") => page.locator(`figure[data-format="${format}"]`);
const handle = (page: Page, kind: string, format?: Format) =>
  picture(page, format).locator(`[data-handle="${kind}"]:not([aria-hidden])`);
/** A point of a picture, from 0 to 1, on the page. */
async function point(page: Page, x: number, y: number, format?: Format) {
  const box = (await picture(page, format).boundingBox())!;
  return { x: box.x + x * box.width, y: box.y + y * box.height };
}
const click = async (page: Page, x: number, y: number) => {
  const at = await point(page, x, y);
  await page.mouse.click(at.x, at.y);
};
/** The middle of a handle, from 0 to 1. */
async function place(page: Page, kind: string, format?: Format) {
  const [box, all] = [
    (await handle(page, kind, format).boundingBox())!,
    (await picture(page, format).boundingBox())!,
  ];
  return [
    (box.x + box.width / 2 - all.x) / all.width,
    (box.y + box.height / 2 - all.y) / all.height,
  ] as const;
}
async function drag(page: Page, kind: string, x: number, y: number, format?: Format) {
  const box = (await handle(page, kind, format).boundingBox())!;
  const to = await point(page, x, y, format);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 5, to.y + 5, { steps: 4 });
  await page.mouse.move(to.x, to.y);
  await page.mouse.up();
}
const isAt = (page: Page, kind: string, x: number, y: number, format?: Format) =>
  expect
    .poll(async () => {
      const [left, top] = await place(page, kind, format);
      return Math.hypot(left - x, top - y) < 0.012;
    })
    .toBe(true);
const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true });
const row = (page: Page, id: string) =>
  page
    .getByTestId("scene-objects")
    .locator(".object-name")
    .filter({ has: page.getByText(id, { exact: true }) });
const selected = (page: Page) => page.getByTestId("scene-objects").locator('[aria-pressed="true"] strong');
const field = (page: Page, name: string) =>
  page.getByTestId("node-settings").getByLabel(name, { exact: true });
const isNear = (page: Page, name: string, value: number, by = 0.03) =>
  expect.poll(async () => Math.abs(Number(await field(page, name).inputValue()) - value) < by).toBe(true);
async function save(page: Page) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  return readFile(file(SCENE), "utf8");
}
const nodeIn = (text: string, id: string) => parse(text).nodes.find((node: { id: string }) => node.id === id);

test("a click selects, another click takes the object behind, and the list always agrees", async ({
  page,
}) => {
  await open(page, FLAT);
  await click(page, 0.5, 0.5);
  await expect(selected(page)).toHaveText("front");
  await click(page, 0.55, 0.55);
  await expect(selected(page)).toHaveText("back");
  // Also on the handle in the middle, which lies over both.
  await click(page, 0.5, 0.5);
  await expect(selected(page)).toHaveText("front");
  await click(page, 0.03, 0.03);
  await expect(selected(page)).toHaveCount(0);
  await expect(page.locator("[data-handle]")).toHaveCount(0);
  await row(page, "back").click();
  await expect(handle(page, "move")).toHaveAttribute("aria-label", "Move back, horizontal");
  // Looking at something is not a change.
  await expect(undo(page)).toBeDisabled();
  expect(await readFile(file(SCENE), "utf8")).toBe(FLAT);
});

test(
  "a flat object follows the pointer in both formats, and one Undo brings it back",
  { tag: "@browsers" },
  async ({ page }) => {
    await open(page, FLAT);
    await row(page, "front").click();
    await drag(page, "move", 0.7, 0.3);
    await isAt(page, "move", 0.7, 0.3);
    await isAt(page, "move", 0.7, 0.3, "9x16");
    await isNear(page, "Across", 0.4);
    await isNear(page, "Up", 0.4);
    await drag(page, "move", 0.3, 0.6, "9x16");
    await isAt(page, "move", 0.3, 0.6);
    await undo(page).click();
    await isAt(page, "move", 0.7, 0.3);
    await undo(page).click();
    await isAt(page, "move", 0.5, 0.5);
    await expect(undo(page)).toBeDisabled();
  },
);

test(
  "resizes, stretches and turns with the pointer, and keeps the comments",
  { tag: "@browsers" },
  async ({ page }) => {
    await open(page, FLAT);
    await row(page, "front").click();
    // A side of 0.6 is 30% of the height, so its corner is at 65%.
    const corner = 0.5 + 0.15 * (9 / 16);
    await isAt(page, "corner", corner, 0.65);
    await drag(page, "corner", 0.5 + (corner - 0.5) * 2, 0.8);
    await isNear(page, "Width", 1.2);
    await isNear(page, "Height", 1.2);
    await drag(page, "width", 0.6, 0.5);
    await isNear(page, "Width", 0.1 * 2 * 2 * (16 / 9));
    await isNear(page, "Height", 1.2);
    await undo(page).click();
    await isNear(page, "Width", 1.2);
    await drag(page, "turn", 0.8, 0.5);
    await isNear(page, "Turn degrees", -90, 1);
    const text = await save(page);
    expect(nodeIn(text, "front").rotation[2]).toBeCloseTo(-90, 0);
    for (const comment of ["# My scene.", "# The large one is behind.", "} # blue"])
      expect(text).toContain(comment);
    expect(nodeIn(text, "back")).toEqual(nodeIn(FLAT, "back"));
  },
);

test("an object in a turned group follows the pointer, and so does the group", async ({ page }) => {
  await open(
    page,
    scene(`  - { id: g, type: group, space: 2d, position: [0.2, 0.1], rotation: [0, 0, 60], scale: 1.5 }
  - { id: a, type: shape, space: 2d, parent: g, shape: rect, position: [0.2, 0], size: [0.3, 0.2] }`),
  );
  await row(page, "a").click();
  await drag(page, "move", 0.3, 0.7);
  await isAt(page, "move", 0.3, 0.7);
  await row(page, "g").click();
  await drag(page, "move", 0.5, 0.5);
  await isAt(page, "move", 0.5, 0.5);
  // While the group is selected, dragging what is in it moves all of it.
  await row(page, "a").click();
  const [x, y] = await place(page, "move");
  await row(page, "g").click();
  const [from, to] = [await point(page, x, y), await point(page, x + 0.1, y)];
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 3 });
  await page.mouse.up();
  await isAt(page, "move", 0.6, 0.5);
  await expect(selected(page)).toHaveText("g");
});

test("moves in 3D with the picture, and along one axis at a time", { tag: "@browsers" }, async ({ page }) => {
  await open(
    page,
    scene(`  - { id: box, type: shape, space: 3d, shape: box, size: [1, 1, 1], position: [1, 0.5, 0] }`),
  );
  await row(page, "box").click();
  await drag(page, "move", 0.4, 0.4);
  await isAt(page, "move", 0.4, 0.4);
  await isNear(page, "Near (z)", 0, 0.002);
  const [x, y] = [await field(page, "Across (x)").inputValue(), await field(page, "Up (y)").inputValue()];
  const [left, top] = await place(page, "x");
  await drag(page, "x", left + 0.2, top + 0.1);
  await expect
    .poll(async () => Number(await field(page, "Across (x)").inputValue()) > Number(x) + 1)
    .toBe(true);
  await expect(field(page, "Up (y)")).toHaveValue(y);
  await expect(field(page, "Near (z)")).toHaveValue("0");
  const across = await field(page, "Across (x)").inputValue();
  await handle(page, "z").focus();
  await page.keyboard.press("ArrowRight");
  await expect(field(page, "Near (z)")).not.toHaveValue("0");
  await expect(field(page, "Across (x)")).toHaveValue(across);
  const turn = await place(page, "turn");
  await drag(page, "turn", turn[0] + 0.1, turn[1]);
  await expect(field(page, "Turn around y degrees")).not.toHaveValue("0");
  await expect(field(page, "Turn around x degrees")).toHaveValue("0");
});

test("a drag wins while the song plays, and is still one step", async ({ page }) => {
  await open(page, FLAT.replace("duration: 4", "duration: 60"));
  await row(page, "front").click();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await drag(page, "move", 0.7, 0.4);
  await isAt(page, "move", 0.7, 0.4);
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await undo(page).click();
  await isAt(page, "move", 0.5, 0.5);
  await expect(undo(page)).toBeDisabled();
});

test("does not drag an animated position, and offers what works instead", async ({ page }) => {
  await open(
    page,
    scene(
      `  - { id: box, type: shape, space: 3d, shape: box, size: [1, 1, 1] }
  - { id: flat, type: shape, space: 2d, shape: rect, size: [0.3, 0.3], position: [0, 0] }`,
      `animations:
  - { target: box.position, keys: [{ time: 0, value: [-1, 0, 0] }, { time: 4, value: [1, 0, 0] }] }
  - { target: flat.position, keys: [{ time: 0, value: [0, 0.6] }, { time: 4, value: [0, 0.8] }] }
`,
    ),
  );
  const problem = page.getByTestId("placing-problem");
  await row(page, "box").click();
  const [x, y] = await place(page, "move");
  await drag(page, "move", 0.5, 0.8);
  await expect(problem).toContainText("An animation decides where box is.");
  await isAt(page, "move", x, y);
  await expect(undo(page)).toBeDisabled();
  await problem.getByRole("button", { name: "Put it in a group" }).click();
  await expect(selected(page)).toHaveText("group");
  await isAt(page, "move", 0.5, 0.5);
  await drag(page, "move", 0.5, 0.7);
  await row(page, "box").click();
  await isAt(page, "move", x, y + 0.2);

  await row(page, "flat").click();
  await drag(page, "move", 0.6, 0.2);
  await problem.getByRole("button", { name: "Move the whole movement" }).click();
  await drag(page, "move", 0.6, 0.3);
  await isAt(page, "move", 0.6, 0.3);
  const { animations } = parse(await save(page));
  expect(animations[0].keys.map(({ value }: { value: number[] }) => value)).toEqual([
    [-1, 0, 0],
    [1, 0, 0],
  ]);
  const [first, last] = animations[1].keys.map(({ value }: { value: number[] }) => value);
  expect(first[0]).toBeCloseTo(0.2, 1);
  expect(first[1]).toBeCloseTo(0.4, 1);
  expect(last[1] - first[1]).toBeCloseTo(0.2, 2);
});

test("everything works with the keyboard only", async ({ page }) => {
  await open(page, FLAT);
  await row(page, "front").focus();
  await page.keyboard.press("Enter");
  await expect(selected(page)).toHaveText("front");
  await page.keyboard.press("ArrowDown");
  await expect(selected(page)).toHaveText("back");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(page.getByTestId("scene-objects").locator("strong").first()).toHaveText("back");
  await handle(page, "move").focus();
  await page.keyboard.press("ArrowRight");
  await isNear(page, "Across", 0.02, 0.002);
  await page.keyboard.press("Shift+ArrowUp");
  await isNear(page, "Up", 0.1, 0.002);
  await handle(page, "corner").focus();
  await page.keyboard.press("ArrowUp");
  await expect(field(page, "Width")).not.toHaveValue("1.6");
  await handle(page, "turn").focus();
  await page.keyboard.press("ArrowRight");
  await expect(field(page, "Turn degrees")).toHaveValue("-1");
  await page.keyboard.press("Delete");
  await expect(row(page, "back")).toHaveCount(0);
  for (let i = 0; i < 6; i++) await undo(page).press("Enter");
  await expect(undo(page)).toBeDisabled();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("scene-objects").locator("strong").first()).toHaveText("front");
});

test("adds each kind of object in the middle, and changes its settings", async ({ page }) => {
  await open(page, FLAT);
  const flat = page.getByRole("group", { name: "Add something flat" });
  await flat.getByRole("button", { name: "Text" }).click();
  await expect(selected(page)).toHaveText("text");
  for (const format of ["9x16", "16x9"] as const) await isAt(page, "move", 0.5, 0.5, format);
  await field(page, "Text").fill("Hello\nyou");
  await expect(field(page, "Text")).toHaveValue("Hello\nyou");
  await field(page, "Text").fill(" ");
  await expect(page.getByTestId("node-settings").getByRole("alert")).toContainText("at least one letter");
  await field(page, "Letter size").fill("-1");
  await field(page, "Letter size").press("Enter");
  await expect(page.getByTestId("node-settings").getByRole("alert")).toContainText("above 0");
  await field(page, "Letter size").press("Escape");
  await field(page, "Name").fill("title");
  await field(page, "Name").press("Enter");
  await expect(selected(page)).toHaveText("title");
  const deep = page.getByRole("group", { name: "Add something in 3D" });
  for (const name of ["Box", "Ball", "Light", "Group"]) {
    await deep.getByRole("button", { name }).click();
    for (const format of ["9x16", "16x9"] as const) await isAt(page, "move", 0.5, 0.5, format);
  }
  await field(page, "Up (y)").fill("1");
  await field(page, "Up (y)").press("Enter");
  const text = await save(page);
  expect(nodeIn(text, "title")).toMatchObject({ text: "Hello\nyou", textSize: 0.16 });
  expect(nodeIn(text, "group").position[1]).toBe(1);
});

test("copies, hides, groups and removes one of several objects", async ({ page }) => {
  await open(page, FLAT);
  const change = (id: string) => page.getByRole("group", { name: `Change ${id}` });
  await row(page, "front").click();
  await change("front").getByRole("button", { name: "Copy" }).click();
  await expect(selected(page)).toHaveText("front-2");
  await page.getByRole("button", { name: "Hide front-2" }).click();
  await expect(row(page, "front-2")).toContainText("hidden");
  await change("front-2").getByRole("button", { name: "Put in a new group" }).click();
  await expect(selected(page)).toHaveText("group");
  await row(page, "front").click();
  await field(page, "In group").selectOption("group");
  await isAt(page, "move", 0.5, 0.5);
  await change("front").getByRole("button", { name: "Forward" }).click();
  await row(page, "group").click();
  await change("group").getByRole("button", { name: "Remove" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("These go with it: front-2, front.");
  await dialog.getByRole("button", { name: "Keep them" }).click();
  await expect(row(page, "group")).toBeVisible();
  await change("group").getByRole("button", { name: "Remove" }).click();
  await dialog.getByRole("button", { name: "Remove 3 objects" }).click();
  await expect(page.locator(".object-name")).toHaveCount(1);
  expect(nodeIn(await save(page), "back")).toEqual(nodeIn(FLAT, "back"));
  await undo(page).click();
  await expect(page.locator(".object-name")).toHaveCount(4);
});

test("adds a picture and a character from a file, and explains a wrong one", async ({ page }) => {
  await open(page, FLAT);
  const choose = async (button: string, name: string, buffer: Buffer) => {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: button }).click();
    await (await chooser).setFiles({ name, mimeType: "application/octet-stream", buffer });
  };
  const alert = page.locator(".scene-panel > [role='alert']");
  const robot = await readFile(path.join(example, "assets/robot.glb"));
  await choose("Picture…", "notes.txt", Buffer.from("text"));
  await expect(alert).toContainText("Use one of these: .png, .jpg, .jpeg, .webp");
  await choose("Picture…", "bad.png", Buffer.from("no picture"));
  await expect(alert).toContainText("bad.png is damaged");
  await choose("Picture…", "large.png", Buffer.alloc(20 * 1024 * 1024 + 1));
  await expect(alert).toContainText("at most 20 MB");
  await choose("Character…", "half.glb", robot.subarray(0, 5000));
  await expect(alert).toContainText("its end is missing");
  await expect(undo(page)).toBeDisabled();
  expect(await readdir(file("assets"))).toEqual(["robot.glb"]);

  // Two pixels wide and one high.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DA8J8BAAf/Af8Bf4mnAAAAAElFTkSuQmCC",
    "base64",
  );
  await choose("Picture…", "My photo.png", png);
  await expect(selected(page)).toHaveText("My-photo");
  await expect(alert).toHaveCount(0);
  await isAt(page, "move", 0.5, 0.5);
  await isNear(page, "Width", 1, 0.001);
  await isNear(page, "Height", 0.5, 0.001);
  await choose("Character…", "robot.glb", robot);
  await expect(selected(page)).toHaveText("robot");
  await expect(handle(page, "corner")).toBeVisible({ timeout: 20_000 });
  // All of it is seen, around the middle.
  await expect
    .poll(async () => {
      const [turn, corner] = [await place(page, "turn", "9x16"), await place(page, "corner", "9x16")];
      return turn[1] > 0.02 && corner[1] < 0.95 && corner[1] > 0.6 && corner[0] < 0.98;
    })
    .toBe(true);
  expect((await readdir(file("assets"))).sort()).toEqual(["My-photo.png", "robot.glb"]);
  await expect(page.getByTestId("preview-files")).toHaveCount(0);
  await undo(page).click();
  await expect(page.locator(".object-name")).toHaveCount(3);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  const text = await save(page);
  expect(nodeIn(text, "robot")).toMatchObject({ src: "assets/robot.glb", idle: "Idle" });
  await page.reload();
  await expect(row(page, "My-photo")).toBeVisible();
  // Removing an object never deletes its file, and Undo shows it again, also after a save.
  await row(page, "My-photo").click();
  await page.getByRole("group", { name: "Change My-photo" }).getByRole("button", { name: "Remove" }).click();
  await save(page);
  await undo(page).click();
  await row(page, "My-photo").click();
  await expect(handle(page, "move")).toBeVisible();
  await expect(page.getByTestId("preview-files")).toHaveCount(0);
  expect((await readdir(file("assets"))).sort()).toEqual(["My-photo.png", "robot.glb"]);
});

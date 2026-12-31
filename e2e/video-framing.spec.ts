import { cp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProject } from "@flipbook-md/motion";
import { expect, type Page, test } from "@playwright/test";
import { parse } from "yaml";
import { ownStudio } from "./own-studio";

// US-91: the vertical and the horizontal picture, each framed by hand.

const worker = Number(process.env.TEST_PARALLEL_INDEX ?? 0);
const studio = ownStudio(4500 + worker);
const example = path.resolve(`.e2e-config/example-framing-${worker}`);
const file = path.join(studio.workspace, "clip", "main.scene.yml");
type Format = "9x16" | "16x9";
const SCENE = `version: 1
duration: 4
background: "#102030"
nodes:
  - { id: box, type: shape, space: 3d, shape: box, size: [1, 1, 1], color: "#ff8800" }
  - { id: flat, type: shape, space: 2d, shape: rect, size: [0.3, 0.3], position: [0, 0.6], color: "#00ff00" }
  - { id: gone, type: shape, space: 2d, shape: rect, size: [0.3, 0.3], position: [1.6, 0], color: "#0000ff" }
  - { id: moving, type: shape, space: 2d, shape: rect, size: [0.1, 0.1] }
animations:
  - { target: moving.position, keys: [{ time: 0, value: [0, -0.8] }, { time: 4, value: [0.1, -0.8] }] }
`;

test.beforeAll(async () => {
  await rm(example, { recursive: true, force: true });
  await createProject(example, { title: "My clip" });
});
test.beforeEach(async ({ page }) => {
  await studio.fresh();
  await cp(example, path.join(studio.workspace, "clip"), { recursive: true });
  await writeFile(file, SCENE);
  await page.goto(`${studio.url}videos/${Buffer.from("clip").toString("base64url")}`);
  for (const format of ["9x16", "16x9"] as const)
    await expect(picture(page, format).locator("canvas")).toBeVisible({ timeout: 20_000 });
});
test.afterEach(() => studio.crash());

const picture = (page: Page, format: Format) => page.locator(`figure[data-format="${format}"]`);
const handle = (page: Page, kind: string, format: Format) =>
  picture(page, format).locator(`[data-handle="${kind}"]:not([aria-hidden])`);
const row = (page: Page, id: string) =>
  page
    .getByTestId("scene-objects")
    .locator(".object-name")
    .filter({ has: page.getByText(id, { exact: true }) });
const scope = (page: Page, name: string) =>
  page.getByRole("group", { name: "What a change is for" }).getByRole("button", { name }).click();
const undo = (page: Page) => page.getByRole("button", { name: "Undo", exact: true });
const camera = (page: Page) => page.getByTestId("camera-panel");
async function save(page: Page) {
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  return parse(await readFile(file, "utf8"));
}
/** Drags from the middle of something, by a part of the picture. */
async function drag(page: Page, target: ReturnType<typeof handle>, format: Format, x: number, y: number) {
  const [from, all] = [(await target.boundingBox())!, (await picture(page, format).boundingBox())!];
  const [left, top] = [from.x + from.width / 2, from.y + from.height / 2];
  await page.mouse.move(left, top);
  await page.mouse.down();
  await page.mouse.move(left + x * all.width, top + y * all.height, { steps: 5 });
  await page.mouse.up();
}
/** What a picture shows now, without the handles. */
async function pixels(page: Page, format: Format) {
  await page.waitForTimeout(200);
  return (
    await picture(page, format)
      .locator("canvas")
      .screenshot({ style: ".scene-handles, .camera-tool { visibility: hidden !important; }" })
  ).toString("base64");
}

test(
  "the camera of one format turns, moves and zooms, and the other picture stays the same",
  { tag: "@browsers" },
  async ({ page }) => {
    await page.locator(".camera-panel").getByRole("button", { name: "Only 9:16" }).click();
    await expect(camera(page).getByTestId("camera-from")).toContainText("It uses the default one");
    const [tall, wide] = [await pixels(page, "9x16"), await pixels(page, "16x9")];
    let last = tall;
    for (const [tool, x, y] of [
      ["Turn", 0.3, 0.1],
      ["Move", 0.2, 0.1],
      ["Zoom", 0, -0.2],
    ] as const) {
      await camera(page).getByRole("button", { name: tool, exact: true }).click();
      await drag(page, picture(page, "9x16").locator(".camera-tool"), "9x16", x, y);
      const next = await pixels(page, "9x16");
      expect(next, tool).not.toBe(last);
      last = next;
      expect(await pixels(page, "16x9"), tool).toBe(wide);
    }
    await expect(picture(page, "16x9").locator(".camera-tool")).toHaveCount(0);
    await expect(camera(page).getByTestId("camera-from")).toContainText("a camera of its own");
    // Each drag is one step.
    for (let i = 0; i < 3; i++) await undo(page).click();
    await expect(undo(page)).toBeDisabled();
    expect(await pixels(page, "9x16")).toBe(tall);

    await picture(page, "9x16").locator(".camera-tool").focus();
    await page.keyboard.press("ArrowUp");
    await expect(camera(page).getByTestId("camera-from")).toContainText("a camera of its own");
    await camera(page).getByRole("button", { name: "Use the camera of 16:9" }).click();
    await expect(camera(page).getByTestId("camera-from")).toContainText("It uses the one of 16:9");
    expect(await pixels(page, "9x16")).toBe(tall);
    expect(await pixels(page, "16x9")).toBe(wide);
  },
);

test("an object moves, grows and hides in one format, and returns to the shared values", async ({ page }) => {
  await row(page, "flat").click();
  const wide = await pixels(page, "16x9");
  const tall = await pixels(page, "9x16");
  await scope(page, "Only 9:16");
  // The other picture shows what is selected, but it has nothing to pull.
  await expect(handle(page, "move", "16x9")).toHaveCount(0);
  await expect(handle(page, "turn", "9x16")).toHaveCount(0);
  await drag(page, handle(page, "move", "9x16"), "9x16", 0.2, 0.2);
  await drag(page, handle(page, "corner", "9x16"), "9x16", 0.1, 0.05);
  await expect(row(page, "flat")).toContainText("differs in 9:16");
  await expect(page.getByTestId("differs-9x16")).toContainText("its own place and size");
  expect(await pixels(page, "16x9")).toBe(wide);
  const { framing, nodes } = await save(page);
  expect(nodes).toEqual(parse(SCENE).nodes);
  expect(Object.keys(framing)).toEqual(["9x16"]);
  expect(framing["9x16"].nodes.flat.position[0]).toBeCloseTo(0.4, 1);
  expect(framing["9x16"].nodes.flat.position[1]).toBeCloseTo(0.2, 1);
  expect(framing["9x16"].nodes.flat.scale).toBeGreaterThan(1.1);
  await page.getByRole("button", { name: "Hide flat in 9:16" }).click();
  await expect(row(page, "flat")).toContainText("only in 16:9");
  expect(await pixels(page, "16x9")).toBe(wide);
  // A drag for both formats moves it in both, by the same distance.
  await scope(page, "Both formats");
  await page.getByRole("button", { name: "Use the shared values in 9:16" }).click();
  await expect(row(page, "flat")).not.toContainText("differs");
  expect(await pixels(page, "9x16")).toBe(tall);
});

test("choosing a view goes on with the change there", async ({ page }) => {
  await row(page, "flat").click();
  await scope(page, "Only 9:16");
  // The object is at 0.2 of the height there.
  const all = (await picture(page, "16x9").boundingBox())!;
  await page.mouse.move(all.x + all.width / 2, all.y + all.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(all.x + all.width * 0.6, all.y + all.height * 0.4, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("placing-problem")).toContainText("Only the other format changes now");
  await expect(undo(page)).toBeDisabled();
  await page.getByRole("group", { name: "Format" }).getByRole("button", { name: "Horizontal" }).click();
  await expect(picture(page, "9x16")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Only 16:9" })).toHaveAttribute("aria-pressed", "true");
  await scope(page, "Only 9:16");
  await expect(picture(page, "16x9")).toHaveCount(0);
  await expect(picture(page, "9x16").locator("canvas")).toBeVisible();
});

test("a change while only one format is seen does not reach the other one", async ({ page }) => {
  const view = page.getByRole("group", { name: "Format" });
  await row(page, "flat").click();
  await view.getByRole("button", { name: "Vertical" }).click();
  await expect(page.getByRole("button", { name: "Only 9:16" })).toHaveAttribute("aria-pressed", "true");
  await drag(page, handle(page, "corner", "9x16"), "9x16", 0.1, 0.05);
  await expect(row(page, "flat")).toContainText("differs in 9:16");
  await view.getByRole("button", { name: "Both formats" }).click();
  await expect(
    page.getByRole("group", { name: "What a change is for" }).locator("[aria-pressed='true']"),
  ).toHaveText("Both formats");
  await drag(page, handle(page, "corner", "16x9"), "16x9", 0.05, 0.05);
  const { framing, nodes } = await save(page);
  expect(Object.keys(framing)).toEqual(["9x16"]);
  expect(framing["9x16"].nodes.flat.scale).toBeGreaterThan(1.1);
  expect(nodes[1].size[0]).toBeGreaterThan(0.3);
});

test("marks what is outside a picture, as a hint", async ({ page }) => {
  for (const format of ["9x16", "16x9"])
    await expect(page.getByTestId(`outside-${format}`)).toContainText(
      "gone. Some scenes do this on purpose.",
    );
  await expect(row(page, "gone")).toContainText("outside 9:16 and 16:9");
  await expect(row(page, "flat")).not.toContainText("outside");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await row(page, "gone").click();
  await scope(page, "Only 16:9");
  const across = page.getByTestId("node-settings").getByLabel("Across", { exact: true });
  await across.fill("0");
  await across.press("Enter");
  await expect(row(page, "gone")).toContainText("outside 9:16");
  await expect(row(page, "gone")).not.toContainText("16:9, outside 9:16 and 16:9");
  await expect(page.getByTestId("outside-16x9")).toHaveCount(0);
});

test("says that an animated position is the same in both formats", async ({ page }) => {
  await row(page, "moving").click();
  await scope(page, "Only 9:16");
  await expect(page.getByTestId("node-settings")).toContainText(
    "An animated position is the same in both formats.",
  );
  await drag(page, handle(page, "move", "9x16"), "9x16", 0.2, 0.1);
  await expect(page.getByTestId("placing-problem")).toContainText("the same place in both formats");
  await expect(undo(page)).toBeDisabled();
});

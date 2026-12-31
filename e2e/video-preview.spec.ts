import { cp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createProject } from "@flipbook-md/motion";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { ownStudio } from "./own-studio";

// US-89: the scene next to its song, in every browser and under Studio's real page rules.

const worker = Number(process.env.TEST_PARALLEL_INDEX ?? 0);
const studio = ownStudio(4460 + worker);
const example = path.resolve(`.e2e-config/example-preview-${worker}`);
const file = (name: string) => path.join(studio.workspace, "clip", name);
const [SCENE, SONG, ROBOT] = ["main.scene.yml", "track.score.yml", "assets/robot.glb"];

/** A scene of simple shapes, so that every color can be predicted. */
const plain = (rest = "", duration: number | string = "track") => `version: 1
duration: ${duration}
fps: 30
timing: build/beats.json
background: "#102030"
nodes:
  - { id: robot, type: character, space: 3d, src: assets/robot.glb, scale: 0.42 }
  - { id: bar, type: shape, space: 2d, shape: rect, position: [0, 0.8], size: [4, 0.4], color: "#00ff00" }
${rest}`;

test.beforeAll(async () => {
  await rm(example, { recursive: true, force: true });
  await createProject(example, { title: "My clip" });
});
test.beforeEach(async () => {
  await studio.fresh();
  await cp(example, path.join(studio.workspace, "clip"), { recursive: true });
});
test.afterEach(() => studio.crash());

const picture = (page: Page, format: "9x16" | "16x9") => page.locator(`figure[data-format="${format}"]`);
const canvas = (page: Page, format: "9x16" | "16x9" = "16x9") => picture(page, format).locator("canvas");
const play = (page: Page) => page.getByRole("button", { name: "Play", exact: true });
const stop = (page: Page) => page.getByRole("button", { name: "Stop", exact: true });
const slider = (page: Page) => page.getByRole("slider", { name: "Position" });
const position = async (page: Page) => Number(await slider(page).inputValue());
const shownTime = async (page: Page, format?: "9x16" | "16x9") =>
  Number(await canvas(page, format).getAttribute("data-time"));

async function open(page: Page) {
  await page.goto(`${studio.url}videos/${Buffer.from("clip").toString("base64url")}`);
  await expect(page.getByRole("heading", { name: "My clip", level: 1 })).toBeVisible();
}
async function openReady(page: Page) {
  await open(page);
  await expect(canvas(page, "9x16")).toBeVisible({ timeout: 20_000 });
  await expect(canvas(page, "16x9")).toBeVisible({ timeout: 20_000 });
}
/** How much of a picture has a color, from 0 to 1. */
async function share(where: Locator, color: "red" | "green" | "blue" | "white") {
  const image = (await where.screenshot()).toString("base64");
  return where.page().evaluate(
    async ([image, color]) => {
      const element = new Image();
      element.src = `data:image/png;base64,${image}`;
      await element.decode();
      const copy = document.createElement("canvas");
      [copy.width, copy.height] = [element.width, element.height];
      const context = copy.getContext("2d")!;
      context.drawImage(element, 0, 0);
      const { data } = context.getImageData(0, 0, copy.width, copy.height);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
        const is = {
          red: r > 60 && r > g * 2 && r > b * 2,
          green: g > 200 && r < 90 && b < 90,
          blue: b > 200 && r < 90 && g < 90,
          white: r > 90 && Math.abs(r - g) < 25 && Math.abs(r - b) < 25,
        };
        if (is[color as keyof typeof is]) count++;
      }
      return count / (data.length / 4);
    },
    [image, color] as const,
  );
}

/** The example's character, with a red picture on it, or with a damaged one. */
async function paintRobot(isDamaged = false) {
  const glb = await readFile(path.join(example, ROBOT));
  const size = glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.toString("utf8", 20, 20 + size));
  const binary = glb.subarray(28 + size);
  const red = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64",
  );
  const picture = isDamaged ? Buffer.from("no picture") : red;
  const view = { buffer: 0, byteOffset: binary.length, byteLength: picture.length };
  gltf.images = [{ name: "Skin", bufferView: gltf.bufferViews.push(view) - 1, mimeType: "image/png" }];
  gltf.textures = [{ source: 0 }];
  for (const material of gltf.materials)
    material.pbrMetallicRoughness = { baseColorTexture: { index: 0 }, metallicFactor: 0 };
  gltf.buffers[0].byteLength = binary.length + picture.length;
  const pad = (data: Buffer, fill: string | number) =>
    Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, fill)]);
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(data.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data]);
  };
  const result = Buffer.concat([
    glb.subarray(0, 12),
    chunk("JSON", pad(Buffer.from(JSON.stringify(gltf)), " ")),
    chunk("BIN\0", pad(Buffer.concat([binary, picture]), 0)),
  ]);
  result.writeUInt32LE(result.length, 8);
  await writeFile(file(ROBOT), result);
}

test("shows a character with a picture inside, in one or both formats", async ({ page }) => {
  const refused: string[] = [];
  page.on("console", (message) => {
    // Zod tries `eval` once, on every page, and does without it.
    const text = message.text();
    if (/content.security.policy/i.test(text) && !/eval/.test(text)) refused.push(text);
  });
  await paintRobot();
  await writeFile(file(SCENE), plain());
  await openReady(page);
  for (const format of ["9x16", "16x9"] as const) {
    expect(await share(canvas(page, format), "red"), format).toBeGreaterThan(0.01);
    expect(await share(canvas(page, format), "green"), format).toBeGreaterThan(0.1);
    // The fault that was found in the first tests: white, without an error.
    expect(await share(canvas(page, format), "white"), format).toBeLessThan(0.001);
  }
  expect(refused).toEqual([]);
  const format = page.getByRole("group", { name: "Format" });
  await format.getByRole("button", { name: "Vertical" }).click();
  await expect(picture(page, "16x9")).toHaveCount(0);
  await expect(canvas(page, "9x16")).toBeVisible();
  await format.getByRole("button", { name: "Both formats" }).click();
  await expect(canvas(page, "16x9")).toBeVisible();
});

test("names a damaged picture inside a character and a missing file, and shows the rest", async ({
  page,
}) => {
  await paintRobot(true);
  const lost = "  - { id: lost, type: image, space: 2d, src: assets/lost.png }\n";
  await writeFile(file(SCENE), plain(lost));
  await openReady(page);
  await expect(page.getByTestId("scene-files")).toContainText("assets/lost.png");
  await expect(page.getByTestId("preview-files")).toContainText('"assets/robot.glb"');
  await expect(page.getByTestId("preview-files")).toContainText('"Skin"');
  expect(await share(canvas(page), "green")).toBeGreaterThan(0.1);
  expect(await share(canvas(page), "white")).toBeLessThan(0.001);
});

test("plays the picture and the sound by one clock, also through changes", async ({ page }) => {
  await writeFile(file(SCENE), plain());
  // Long enough for a computer without a graphics card, which needs seconds for some of these steps.
  const song = await readFile(file(SONG), "utf8");
  await writeFile(file(SONG), song.replace("duration: 8", "duration: 60"));
  await openReady(page);
  await page.getByRole("heading", { level: 1 }).click();
  await page.keyboard.press("Space");
  await expect(stop(page)).toBeVisible();
  await expect.poll(() => shownTime(page), { timeout: 10_000 }).toBeGreaterThan(0.3);
  // Both formats show the moment that the marker shows.
  const [marker, tall, wide] = await page.evaluate(() => [
    Number(document.querySelector<HTMLInputElement>('input[aria-label="Position"]')!.value),
    ...[...document.querySelectorAll<HTMLElement>("figure canvas")].map((item) => Number(item.dataset.time)),
  ]);
  expect(tall).toBe(wide);
  expect(Math.abs(marker! - tall!)).toBeLessThan(0.15);

  // The scene changes while it plays.
  const before = await position(page);
  await page.getByLabel("Background").fill("#0000ff");
  await expect.poll(() => share(canvas(page), "blue")).toBeGreaterThan(0.3);
  await expect(stop(page)).toBeVisible();
  expect(await position(page)).toBeGreaterThan(before);

  // The song changes while it plays. The scene stays on the page.
  await page.getByRole("button", { name: "Song", exact: true }).click();
  await page.getByLabel("Tempo beats per minute").fill("90");
  await page.getByLabel("Tempo beats per minute").press("Enter");
  await expect(stop(page)).toBeVisible();
  await expect(canvas(page)).toBeVisible();
  await page.getByRole("button", { name: "Back to start" }).click();
  await expect.poll(() => shownTime(page)).toBeLessThan(2);
  await stop(page).click();
  await expect(play(page)).toBeVisible();
});

/** Green at the start of each beat, and blue for the rest of it. */
const BLINK = `animations:
  - { target: bar.color, on: note, part: kick, from: "#00ff00", to: "#0000ff", length: 0.05 }
`;
test("follows the open song without an export", async ({ page }) => {
  await writeFile(file(SCENE), plain(BLINK));
  await openReady(page);
  const at = async (seconds: number) => {
    await slider(page).fill(String(seconds));
    await expect.poll(() => shownTime(page)).toBeCloseTo(seconds, 1);
    return (await share(canvas(page), "green")) > 0.1 ? "note" : "rest";
  };
  // 120 beats a minute, with a kick on every beat.
  expect([await at(1), await at(1.3)]).toEqual(["note", "rest"]);
  await page.getByRole("button", { name: "Song", exact: true }).click();
  await page.getByLabel("Tempo beats per minute").fill("100");
  await page.getByLabel("Tempo beats per minute").press("Enter");
  // The marker stays on its beat, so it moves when the new tempo takes over: 1.3 · 120 / 100.
  await expect.poll(() => position(page)).toBeCloseTo(1.56, 2);
  expect(await at(1.2)).toBe("note");
  expect(await at(1.5)).toBe("rest");
  expect(await readFile(file(SONG), "utf8")).toContain("bpm: 120");
});

test("plays its exported track when the project names no song", async ({ page }) => {
  await writeFile(file("project.yml"), "version: 1\ntitle: My clip\nscenes: [main.scene.yml]\n");
  await writeFile(file(SCENE), plain(BLINK));
  await openReady(page);
  await expect(page.getByTestId("song-position")).toContainText("Bar 1, beat 1");
  await expect(page.getByRole("button", { name: "Song", exact: true })).toHaveCount(0);
  await slider(page).fill("1");
  await expect.poll(() => share(canvas(page), "green")).toBeGreaterThan(0.1);
  await play(page).click();
  await expect.poll(() => shownTime(page)).toBeGreaterThan(1.3);
  await stop(page).click();
});

test("goes on in silence after the song, and plays a scene without music", async ({ page }) => {
  await writeFile(file(SCENE), plain("", 9));
  await openReady(page);
  await slider(page).fill("7.6");
  await play(page).click();
  await expect(page.getByTestId("song-position")).toContainText("After the song", { timeout: 10_000 });
  await expect.poll(() => shownTime(page)).toBeGreaterThan(8.3);
  // It stops at the end, and goes back to the start.
  await expect(play(page)).toBeVisible({ timeout: 5000 });
  expect(await position(page)).toBe(0);

  await writeFile(file("project.yml"), "version: 1\ntitle: My clip\nscenes: [main.scene.yml]\n");
  await writeFile(file(SCENE), plain("", 5).replace("timing: build/beats.json\n", ""));
  await openReady(page);
  await play(page).click();
  await expect.poll(() => shownTime(page)).toBeGreaterThan(0.5);
  await expect(page.getByLabel("from second")).toBeVisible();
});

test("comes back after the graphics card was lost", async ({ page }) => {
  await writeFile(file(SCENE), plain());
  await openReady(page);
  await slider(page).fill("2");
  await play(page).click();
  const lose = (isRestored: boolean) =>
    canvas(page).evaluate((item: HTMLCanvasElement, isRestored) => {
      const card = item.getContext("webgl2")!.getExtension("WEBGL_lose_context")!;
      card.loseContext();
      if (isRestored) setTimeout(() => card.restoreContext(), 200);
      item.dataset.old = "";
    }, isRestored);
  await lose(true);
  await expect.poll(() => share(canvas(page), "green")).toBeGreaterThan(0.1);
  await expect(stop(page)).toBeVisible(); // The sound went on.
  // The browser does not give it back, so Studio makes a new picture.
  await lose(false);
  await expect(page.locator("canvas[data-old]")).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(() => share(canvas(page), "green"), { timeout: 10_000 }).toBeGreaterThan(0.1);
});

test("stops when the computer sleeps, and goes on from the same moment", async ({ page }) => {
  await writeFile(file(SCENE), plain());
  await openReady(page);
  await slider(page).fill("2");
  await play(page).click();
  await expect.poll(() => shownTime(page)).toBeGreaterThan(2.2);
  // After sleep, an hour has passed for the computer, but not for the sound.
  await page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 3_600_000;
  });
  await expect(play(page)).toBeVisible();
  const kept = await position(page);
  expect(kept).toBeGreaterThan(2.2);
  expect(kept).toBeLessThan(7);
  await expect.poll(async () => Math.abs((await shownTime(page)) - kept)).toBeLessThan(0.05);
  expect(await share(canvas(page), "green")).toBeGreaterThan(0.1);
  await play(page).click();
  await expect.poll(() => shownTime(page)).toBeGreaterThan(kept + 0.2);
});

test("without WebGL 2, the song and saving still work", async ({ page }) => {
  await page.addInitScript(() => {
    const own = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: []) {
      return type.startsWith("webgl") ? null : own.call(this, type, ...rest);
    } as typeof own;
  });
  await open(page);
  await expect(page.getByRole("region", { name: "Preview" }).getByRole("alert")).toContainText("WebGL 2");
  await play(page).click();
  await expect.poll(() => position(page)).toBeGreaterThan(0.3);
  await page.getByLabel("Length seconds", { exact: true }).fill("6");
  await page.getByLabel("Length seconds", { exact: true }).press("Enter");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("save-state")).toHaveText("Saved");
  expect(await readFile(file(SCENE), "utf8")).toContain("duration: 6");
});

test("on a slow computer, the sound goes on and the page explains it", async ({ page }) => {
  await page.addInitScript(() => {
    // Six pictures a second.
    window.requestAnimationFrame = (then) => window.setTimeout(() => then(performance.now()), 160);
    window.cancelAnimationFrame = (handle) => window.clearTimeout(handle);
  });
  await openReady(page);
  await play(page).click();
  const from = Date.now();
  const start = await position(page);
  await expect(page.getByTestId("preview-slow")).toContainText("have every one", { timeout: 10_000 });
  const heard = (await position(page)) - start;
  expect(Math.abs(heard - (Date.now() - from) / 1000)).toBeLessThan(0.8);
  await page.getByRole("button", { name: "Show only 9:16" }).click();
  await expect(page.getByTestId("preview-slow")).toHaveCount(0);
  await expect(picture(page, "16x9")).toHaveCount(0);
});

test("on a busy computer, Song and other pages still open while it plays", async ({ page }) => {
  await page.addInitScript(() => {
    // Every picture keeps the page busy for 50 ms, and the next one comes right after it.
    const own = window.requestAnimationFrame.bind(window);
    let last = 0;
    window.requestAnimationFrame = (then) =>
      own((now) => {
        if (now !== last) for (const end = performance.now() + 50; performance.now() < end;);
        last = now;
        then(now);
      });
  });
  await openReady(page);
  await play(page).click();
  await expect.poll(() => position(page)).toBeGreaterThan(0.3);
  await page.getByRole("button", { name: "Song", exact: true }).click();
  await expect(page.getByLabel("Tempo beats per minute")).toBeVisible({ timeout: 3000 });
  await expect(stop(page)).toBeVisible();
  await page.getByRole("link", { name: "Themes" }).click();
  await expect(page.getByRole("heading", { name: "Themes", level: 1 })).toBeVisible({ timeout: 3000 });
});

test(
  "keeps the page while a file is missing, and shows the file when it is back",
  { tag: "@chromium" },
  async ({ page }) => {
    await writeFile(file(SCENE), plain());
    await rm(file(ROBOT));
    await openReady(page);
    await expect(page.getByTestId("scene-files")).toContainText("robot.glb");
    const kept = page.waitForResponse((response) => response.url().endsWith("/draft") && response.ok());
    await page.getByLabel("Background").fill("#0000ff");
    await kept;
    // Studio looks at the files again every two seconds, and finds this page's own recovery copy too.
    await page.waitForResponse((response) => /\/api\/videos\/[^/]+$/.test(response.url()));
    await page.waitForResponse((response) => /\/api\/videos\/[^/]+$/.test(response.url()));
    await expect(page.getByTestId("video-unsaved")).toHaveCount(0);
    await paintRobot();
    await expect(page.getByTestId("scene-files")).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => share(canvas(page), "red"), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await expect(page.getByLabel("Background")).toHaveValue("#0000ff");
  },
);

test("loads Motion's player only when a video is opened", { tag: "@chromium" }, async ({ page }) => {
  const scripts: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith(".js")) scripts.push(request.url());
  });
  await page.goto(studio.url);
  await expect(page.getByTestId("video-card")).toBeVisible();
  expect(scripts.filter((url) => url.includes("VideoScreen"))).toEqual([]);
  await page.getByTestId("video-card").click();
  await expect(canvas(page)).toBeVisible({ timeout: 20_000 });
  expect(scripts.filter((url) => url.includes("VideoScreen"))).toHaveLength(1);
});

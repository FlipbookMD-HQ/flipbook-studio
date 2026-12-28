import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { expect, test, type Page } from "@playwright/test";
import { renderScore } from "@flipbook-md/score";
import { createEngine, parseScore } from "@flipbook-md/score/browser";
import { build } from "vite";
import { createApp } from "../src/server/app.js";

// US-80: what Studio plays must be what the command line exports, in every browser.

const RATE = 48_000;
/** The player starts this long after it is asked to. */
const LEAD = 0.03;
const example = (name: string) => readFile(`fixtures/song-examples/${name}.score.yml`, "utf8");

/** One long, steady tone. Any gap or click in it is easy to find. */
const tone = (note: string, sound = "tone") => `version: 1
seed: 1
duration: 6
scale: { root: A2, mode: minor }
sounds:
  tone: { kind: additive, partials: [1], envelope: { attack: 0.01, decay: 0, sustain: 1, release: 0.01 } }
  other: { kind: additive, partials: [1, 0.3], envelope: { attack: 0.01, decay: 0, sustain: 1, release: 0.01 } }
parts:
  - id: hold
    sound: ${sound}
    rhythm: { rule: steps, pattern: "x", step: 16 }
    melody: { rule: notes, notes: ["${note}"] }
`;

let server: ServerType;
let url: string;

// Playwright only accepts a pattern here, even when nothing in it is needed.
// eslint-disable-next-line no-empty-pattern
test.beforeAll(async ({}, info) => {
  const outDir = path.resolve(`test-results/sound-ui-${info.project.name}-${info.workerIndex}`);
  await build({
    root: "e2e/sound",
    configFile: false,
    logLevel: "error",
    build: { outDir, emptyOutDir: true },
  });
  let port = 0;
  const app = createApp({
    workspace: path.resolve("fixtures/empty"),
    library: path.resolve("fixtures/library"),
    token: "t".repeat(43),
    port: () => port,
    uiDir: outDir,
    log: () => {},
  });
  await new Promise<void>((ready) => {
    server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 }, () => ready());
  });
  port = (server.address() as AddressInfo).port;
  url = `http://127.0.0.1:${port}/`;
});
test.afterAll(() => void server.close());

async function record(page: Page, options: Parameters<typeof window.record>[0]) {
  if (page.url() !== url) await page.goto(url);
  await page.waitForFunction(() => "record" in window);
  const sides = await page.evaluate((o) => window.record(o), options);
  return sides.map((side) => {
    const bytes = Buffer.from(side, "base64");
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  }) as [Float32Array, Float32Array];
}

async function exported(text: string) {
  const { left, right, warnings } = await renderScore(parseScore(text).score!);
  return { sides: [left, right] as const, warnings: warnings.map((warning) => warning.code) };
}

/** Expects what was played from `at` to be the export from `from`, up to a difference in decibels. */
function expectSame(
  played: readonly Float32Array[],
  file: readonly Float32Array[],
  {
    at = LEAD,
    from = 0,
    seconds,
    below = -120,
  }: { at?: number; from?: number; seconds: number; below?: number },
) {
  const limit = 10 ** (below / 20);
  let most = 0;
  let loudest = 0;
  const wrong: number[] = [];
  for (const side of [0, 1]) {
    for (let i = 0; i < Math.round(seconds * RATE); i++) {
      const value = file[side]![Math.round(from * RATE) + i] ?? 0;
      const off = Math.abs(value - played[side]![Math.round(at * RATE) + i]!);
      if (!(off < limit)) wrong.push(i / RATE);
      most = Math.max(most, off);
      loudest = Math.max(loudest, Math.abs(value));
    }
  }
  expect(loudest).toBeGreaterThan(0.01); // Two silent sounds would be equal too.
  const where = `${wrong.length} samples differ, from ${wrong[0]} s to ${wrong.at(-1)} s`;
  expect(20 * Math.log10(most || 1e-12), where).toBeLessThan(below);
}

/** The largest step between two samples, and the quietest 5 ms. */
function smoothness(samples: Float32Array, from: number, to: number) {
  const part = samples.subarray(Math.round(from * RATE), Math.round(to * RATE));
  let step = 0;
  for (let i = 1; i < part.length; i++) step = Math.max(step, Math.abs(part[i]! - part[i - 1]!));
  let quietest = Infinity;
  for (let i = 0; i + 240 <= part.length; i += 240)
    quietest = Math.min(
      quietest,
      part.subarray(i, i + 240).reduce((max, v) => Math.max(max, Math.abs(v)), 0),
    );
  return { step, quietest };
}

for (const name of ["first", "band", "track"]) {
  test(`plays the example "${name}" as it is exported`, async ({ page }) => {
    const text = await example(name);
    const { duration } = parseScore(text).score!;
    const played = await record(page, { text, seconds: duration + LEAD });
    const { sides } = await exported(text);
    expectSame(played, sides, { seconds: duration });
  });
}

test("turns a song that is too loud down, as the export does", async ({ page }) => {
  const more =
    "  - { id: more, sound: other, gain: 4, rhythm: { rule: steps, pattern: x, step: 16 }, melody: { rule: notes, notes: [E3] } }";
  const text = `${tone("A4").replace("sound: tone", "sound: tone\n    gain: 4\n    pan: 0.4")}${more}\n`;
  const { sides, warnings } = await exported(text);
  expect(warnings).toContain("LEVEL_REDUCED");
  const played = await record(page, { text, seconds: 6 });
  expectSame(played, sides, { seconds: 5.9 });
});

test("starts at any place", async ({ page }) => {
  const text = await example("band");
  const played = await record(page, { text, seconds: 3, from: 4.321 });
  const { sides } = await exported(text);
  expectSame(played, sides, { from: 4.321, seconds: 2.9 });
});

// A recording gets no more repeats than the player plans ahead: two seconds.
test("repeats without a gap or a click", async ({ page }) => {
  // The tone fits the range exactly, so a perfect repeat cannot be heard at all.
  const [steady] = await record(page, { text: tone("A4"), seconds: 2, repeat: { from: 1, to: 2 } });
  const whole = smoothness(steady, 0.2, 0.5);
  const joins = smoothness(steady, 0.2, 1.95);
  expect(joins.quietest).toBeGreaterThan(whole.quietest * 0.98);
  expect(joins.step).toBeLessThan(whole.step * 1.02);
  // This one does not fit, so it must change over smoothly.
  const [other] = await record(page, { text: tone("A#4"), seconds: 2, repeat: { from: 1, to: 2 } });
  expect(smoothness(other, 0.2, 1.95).step).toBeLessThan(smoothness(other, 0.2, 0.5).step * 2);
});

test("repeats the same music each time", async ({ page }) => {
  const text = await example("band");
  const { sides } = await exported(text);
  const { tempo } = parseScore(text).score!;
  expect(tempo).toHaveLength(1);
  const beat = 60 / tempo[0]!.bpm;
  const range = { from: 4, to: 5 };
  const played = await record(page, { text, seconds: 2, repeat: range });
  for (const pass of [0, 1, 2]) {
    // A repeat is a whole number of samples long.
    const length = (Math.round(range.to * beat * RATE) - Math.round(range.from * beat * RATE)) / RATE;
    const at = LEAD + pass * length;
    // The last 6 ms of a pass fade over to the next one.
    expectSame(played, sides, { at, from: 4 * beat, seconds: beat - 0.007, below: -100 });
  }
});

test.describe("while it plays", () => {
  // Firefox cannot pause a recording to change something in the middle of it.
  test.skip(({ browserName }) => browserName === "firefox");

  test("a change takes over at the same place", async ({ page }) => {
    const text = await example("band");
    const change = text.replace(/seed: \d+/, "seed: 4242");
    expect(change).not.toBe(text);
    const played = await record(page, { text, seconds: 5, then: { at: 2, text: change } });
    const [before, after] = [await exported(text), await exported(change)];
    expectSame(played, before.sides, { seconds: 1.99 });
    // Heard within 50 ms.
    const at = 2.05;
    expectSame(played, after.sides, { at, from: at - LEAD, seconds: 2.9, below: -100 });
  });

  test("changes, jumps and stops do not click", async ({ page }) => {
    const text = tone("A4");
    const { step } = smoothness((await record(page, { text, seconds: 1 }))[0], 0.2, 0.9);
    for (const then of [{ text: tone("A4", "other") }, { seek: 3.0007 }, { stop: true }]) {
      const [played] = await record(page, { text, seconds: 1, then: { at: 0.5, ...then } });
      expect(smoothness(played, 0.2, 0.9).step).toBeLessThan(step * 2.5);
      if ("stop" in then) expect(Math.max(...played.subarray(0.6 * RATE))).toBe(0);
      else expect(smoothness(played, 0.2, 0.9).quietest).toBeGreaterThan(0.02);
    }
  });
});

test.describe("a note to try", () => {
  const text = `${tone("A4").replace("  other:", "  loud: { kind: additive, partials: [10, 10] }\n  other:")}`;
  const { score } = parseScore(text);
  const made = async (name: string) => {
    const engine = await createEngine(
      await readFile(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
    );
    return engine.renderNote(score!, name, { pitch: 57, velocity: 0.8, duration: 0.5 });
  };
  const play = async (page: Page, names: string[]) => {
    await page.goto(url);
    await page.waitForFunction(() => "tryNotes" in window);
    const sound = await page.evaluate(([text, names]) => window.tryNotes(text, names, 57), [
      text,
      names,
    ] as const);
    const bytes = Buffer.from(sound, "base64");
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
  };

  test("is the engine's own, and is turned down when it is too loud", async ({ page }) => {
    const quiet = await made("other");
    const [played] = [await play(page, ["other"])];
    expectSame([played, played], [quiet, quiet], { seconds: 0.9 });
    const loud = await made("loud");
    const peak = loud.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
    expect(peak).toBeGreaterThan(1);
    const lower = loud.map((value) => (value * 0.98) / peak);
    const heard = await play(page, ["loud"]);
    expectSame([heard, heard], [lower, lower], { seconds: 0.9 });
  });

  test("replaces the one before it without a click", async ({ page, browserName }) => {
    test.skip(browserName === "firefox", "Firefox cannot pause a recording.");
    const next = await made("tone");
    const played = await play(page, ["other", "other", "tone"]);
    // The third one starts at 0.2 s, and by then the others are silent.
    expectSame([played, played], [next, next], { at: 0.2 + LEAD, seconds: 0.7 });
    const alone = smoothness(await play(page, ["other"]), LEAD, 0.4).step;
    expect(smoothness(played, LEAD, 0.4).step).toBeLessThan(alone * 2.5);
  });
});

test("the page itself may not run WebAssembly, in the built Studio", async ({ page }) => {
  await page.goto("http://127.0.0.1:4425/");
  await page.getByTestId("song-card").filter({ hasText: "changes" }).getByRole("link").click();
  // The song has sound, so the engine runs in the worker.
  await expect(page.getByLabel("Position")).toBeEnabled();
  const allowed = await page.evaluate(() =>
    WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])).then(
      () => true,
      () => false,
    ),
  );
  expect(allowed).toBe(false);
});

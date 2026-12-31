import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerType } from "@hono/node-server";
import { expect, test, type Page } from "@playwright/test";
import { renderScore } from "@flipbook-md/score";
import { createEngine, parseScore } from "@flipbook-md/score/browser";
import { build } from "vite";
import { LOUDEST, loudest } from "../src/ui/song/mix.js";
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

/** By how much the engine turns a song down. */
async function turnedDown(text: string) {
  const engine = await createEngine(
    await readFile(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
  );
  const { score } = parseScore(text);
  const parts = score!.parts.map((part) => ({
    ...{ gain: part.mute ? 0 : part.gain, pan: part.pan },
    samples: engine.renderSection(score!, part.id, 0, 300 * RATE).samples,
  }));
  return { gain: Math.min(1, LOUDEST / loudest(parts)) };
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

/** The band with other volumes, positions and mutes: "bass: gain: 2, pan: -1". */
async function band(changes: Record<string, string>) {
  let text = await example("band");
  for (const [id, fields] of Object.entries(changes)) {
    const next = text.replace(new RegExp(`(\\bid: ${id}\\b)(,?)`), (_, name: string, comma: string) =>
      comma ? `${name}, ${fields},` : `${name}\n    ${fields.replaceAll(/, (?![^[]*\])/g, "\n    ")}`,
    );
    expect(next).not.toBe(text);
    text = next;
  }
  return text;
}

for (const [name, changes] of [
  ["volumes", { kick: "gain: 0.3", bass: "gain: 0", bell: "gain: 1.7" }],
  ["positions", { hat: "pan: -1", strings: "pan: 1", bell: "pan: 0.35" }],
  ["mutes", { snare: "mute: true", bass: "mute: true, gain: 3" }],
  ["a mix that is too loud", { kick: "gain: 4, pan: -0.5", bass: "gain: 2.5, pan: 0.8", hat: "mute: true" }],
] as const) {
  test(`mixes ${name} as they are exported, without making the parts again`, async ({ page }) => {
    const text = await example("band");
    const mix = await band(changes);
    const { sides, warnings } = await exported(mix);
    expect(warnings.includes("LEVEL_REDUCED")).toBe(name.includes("loud"));
    const played = await record(page, { text, mix, measured: true, seconds: 5 });
    expectSame(played, sides, { seconds: 4.9 });
  });
}

// US-84: the effects of a section go on from the one before it, so they are not exactly the same bits.
const FILTER = "{ kind: filter, type: low, cutoff: 900, q: 2 }";
const ECHO = "{ kind: echo, time: 0.75, feedback: 0.6, mix: 0.5 }";
const REVERB = "{ kind: reverb, size: 0.5, mix: 0.4 }";
const withEffects = (more: Record<string, string> = {}) =>
  band({ bell: `effects: [${FILTER}, ${ECHO}, ${REVERB}]`, snare: `effects: [${REVERB}]`, ...more });

test("plays effects as they are exported, from the start and after a jump", async ({ page }) => {
  const text = await withEffects();
  const { sides } = await exported(text);
  for (const from of [0, 9.3]) {
    const played = await record(page, { text, from, seconds: 5 });
    expectSame(played, sides, { from, seconds: 4.9, below: -90 });
  }
  // They are really heard.
  const without = await exported(await example("band"));
  expect(() => expectSame(sides, without.sides, { at: 0, seconds: 5, below: -40 })).toThrow();
});

test("plays another order, a bypass and solo with effects as they are exported", async ({ page }) => {
  const text = await withEffects();
  const off = FILTER.replace("}", ", bypass: true }");
  for (const effects of [`${REVERB}, ${ECHO}, ${FILTER}`, `${off}, ${ECHO}, ${REVERB}`]) {
    const mix = await withEffects({ bell: `effects: [${effects}]` });
    const { sides } = await exported(mix);
    const played = await record(page, { text: mix, seconds: 4 });
    expectSame(played, sides, { seconds: 3.9, below: -90 });
  }
  const mute = "mute: true";
  const only = await withEffects({
    ...{ kick: mute, hat: mute, bass: mute, strings: mute },
    snare: `effects: [${REVERB}], ${mute}`,
  });
  const { sides, warnings } = await exported(only);
  expect(warnings).not.toContain("LEVEL_REDUCED");
  const { gain } = await turnedDown(text);
  const wanted = sides.map((side) => side.map((value) => value * gain));
  const played = await record(page, { text, mix: text, solo: ["bell"], measured: true, seconds: 5 });
  expectSame(played, wanted, { seconds: 4.9, below: -90 });
});

test("solo plays only the chosen parts, as loud as they are in the song", async ({ page }) => {
  const text = await band({ kick: "gain: 4", bell: "mute: true" });
  const others = { snare: "mute: true", hat: "mute: true", strings: "mute: true" };
  const only = await band({ kick: "gain: 4", bell: "mute: true", ...others });
  // Mute wins, so the bell stays silent. The song is too loud, and the reduction stays the same.
  const { gain } = await turnedDown(text);
  const alone = await turnedDown(only);
  expect(gain).toBeLessThan(1);
  const { sides } = await exported(only);
  const wanted = sides.map((side) => side.map((value) => (value * Math.min(gain, alone.gain)) / alone.gain));
  const solo = ["kick", "bass", "bell"];
  const played = await record(page, { text, mix: text, solo, measured: true, seconds: 5 });
  expectSame(played, wanted, { seconds: 4.9 });
});

test("is silent when every part is muted, like the export", async ({ page }) => {
  const mute = "mute: true";
  const mix = await band({ kick: mute, snare: mute, hat: mute, bass: mute, strings: mute, bell: mute });
  const played = await record(page, { text: await example("band"), mix, measured: true, seconds: 2 });
  const { sides, warnings } = await exported(mix);
  expect(warnings).toContain("PART_MUTED");
  for (const side of [...played, ...sides]) expect(side.every((value) => value === 0)).toBe(true);
});

test("starts at any place", async ({ page }) => {
  const text = await example("band");
  const played = await record(page, { text, seconds: 3, from: 4.321 });
  const { sides } = await exported(text);
  expectSame(played, sides, { from: 4.321, seconds: 2.9 });
});

// US-82: a section is 4 seconds long, so 8 seconds is the end of the second one.
test("joins two sections without a gap or a click", async ({ page }) => {
  const steady = tone("A4").replace("duration: 6", "duration: 20\ntempo: [{ beat: 0, bpm: 40 }]");
  const [side] = await record(page, { text: steady, seconds: 4, from: 6 });
  const join = LEAD + 2;
  const inside = smoothness(side, 0.5, 1.5);
  const across = smoothness(side, join - 0.5, join + 0.5);
  expect(across.quietest).toBeGreaterThan(inside.quietest * 0.99);
  expect(across.step).toBeLessThan(inside.step * 1.01);

  const text = await example("band");
  const { sides } = await exported(text);
  // Just before a join, exactly at it, and so close behind it that the fade-in starts before it.
  for (const from of [7.9, 8, 8.002]) {
    const played = await record(page, { text, seconds: 2, from });
    expectSame(played, sides, { from, seconds: 1.9 });
  }
});

test("repeats a range over a join of two sections", async ({ page }) => {
  // At 105 beats a minute, the join is right after beat 14.
  const text = (await example("band")).replace("bpm: 105", "bpm: 240");
  const { sides } = await exported(text);
  const played = await record(page, { text, seconds: 2, repeat: { from: 31, to: 34 } });
  for (const pass of [0, 1]) {
    const at = LEAD + pass * 0.75;
    expectSame(played, sides, { at, from: 7.75, seconds: 0.75 - 0.007, below: -100 });
  }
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

  test("a changed effect takes over at the same place, without a click", async ({ page }) => {
    const text = await withEffects();
    const change = await withEffects({ bell: `effects: [${ECHO.replace("0.6", "0.3")}, ${REVERB}]` });
    const played = await record(page, { text, seconds: 5, then: { at: 2, text: change } });
    const [before, after] = [await exported(text), await exported(change)];
    expectSame(played, before.sides, { seconds: 1.99, below: -90 });
    const at = 2.05;
    expectSame(played, after.sides, { at, from: at - LEAD, seconds: 2.9, below: -90 });
    const steady = smoothness(played[0], 0.5, 1.9).step;
    expect(smoothness(played[0], 1.95, 2.1).step).toBeLessThan(steady * 1.5);
  });

  test("a new volume, position or mute is heard at once, without a click", async ({ page }) => {
    // Quiet enough that nothing has to be turned down.
    const text = await band({ kick: "gain: 0.3" });
    const mix = await band({ kick: "gain: 0.3, mute: true", bass: "gain: 0.4", strings: "pan: -1" });
    const played = await record(page, { text, seconds: 4, then: { at: 2, mix } });
    const [before, after] = [await exported(text), await exported(mix)];
    expectSame(played, before.sides, { seconds: 1.96 });
    // The same parts play on, and 50 ms later the new mix is exact.
    expectSame(played, after.sides, { at: 2.05, from: 2.05 - LEAD, seconds: 1.9, below: -100 });

    // Never louder than allowed, also before the new level was measured.
    const strong = tone("A4").replace("partials: [1]", "partials: [3]");
    const quiet = strong.replace("sound: tone", "sound: tone\n    gain: 0.5");
    const loud = quiet.replace("gain: 0.5", "gain: 4");
    const [side] = await record(page, { text: quiet, seconds: 1, then: { at: 0.5, mix: loud } });
    const top = Math.max(...side.subarray(0.55 * RATE));
    expect(top).toBeGreaterThan(0.9);
    expect(top).toBeLessThan(0.981);
    const silent = quiet.replace("gain: 0.5", "mute: true");
    const [ends] = await record(page, { text: quiet, seconds: 1, then: { at: 0.5, mix: silent } });
    const { step } = smoothness(ends, 0.2, 0.45);
    expect(smoothness(ends, 0.45, 0.9).step).toBeLessThan(step * 4);
    expect(Math.max(...ends.subarray(0.6 * RATE))).toBeLessThan(1e-6);
  });

  test("waits for a late section with all its parts, and goes on from the same place", async ({ page }) => {
    const text = await example("band");
    const played = await record(page, { text, seconds: 3, from: 7.6, late: 2, then: { at: 1 } });
    const { sides } = await exported(text);
    expectSame(played, sides, { from: 7.6, seconds: 0.399 });
    // Silent, not half of the parts.
    for (const side of played) {
      expect(side.subarray(Math.round(0.44 * RATE), RATE).every((value) => value === 0)).toBe(true);
    }
    expectSame(played, sides, { at: 1 + LEAD, from: 8, seconds: 1.9, below: -100 });
  });

  test("a change after a join takes over at the same place", async ({ page }) => {
    const text = await example("band");
    const change = text.replace(/seed: \d+/, "seed: 4242");
    const played = await record(page, { text, seconds: 3, from: 7, then: { at: 1.5, text: change } });
    const [before, after] = [await exported(text), await exported(change)];
    expectSame(played, before.sides, { from: 7, seconds: 1.4 });
    expectSame(played, after.sides, { at: 1.55, from: 8.55 - LEAD, seconds: 1.4, below: -100 });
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

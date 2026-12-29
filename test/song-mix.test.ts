import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderScore } from "@flipbook-md/score";
import { createEngine, type Score } from "@flipbook-md/score/browser";
import { SongDocument } from "../src/ui/song/document.js";
import { atMost, followNames, loudest, type Place, placesOf, toDb, tooLoudBy } from "../src/ui/song/mix.js";

// US-67: volume, pan, mute, solo and the level.

const engine = await createEngine(
  fs.readFileSync(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
);
const BAND = fs.readFileSync(new URL("../fixtures/songs/band.score.yml", import.meta.url), "utf8");
/** The band, two seconds long, with changed parts. */
function band(change: (part: Score["parts"][number]) => object = () => ({})): Score {
  const score = engine.parse(BAND.replace("duration: 16", "duration: 2")).score!;
  return { ...score, parts: score.parts.map((part) => ({ ...part, ...change(part) })) };
}
const samples = new Map(
  band().parts.map(({ id }) => [id, engine.renderSection(band(), id, 0, 300 * 48_000).samples]),
);
const alone = new Map(
  [...samples].map(([id, own]) => [id, own.reduce((m, v) => Math.max(m, Math.abs(v)), 0)]),
);
const peakOf = (places: Place[]) =>
  loudest(places.map((place) => ({ ...place, samples: samples.get(place.id)! })));

describe("which parts are heard", () => {
  const part = (id: string, mute?: boolean) => ({ id, gain: 0.5, pan: 0, ...(mute ? { mute } : {}) });
  const heard = (solo: string[], parts = [part("a"), part("b"), part("c", true)]) =>
    placesOf(parts, solo)
      .filter((place) => place.gain)
      .map((place) => place.id);

  it("follows mute and solo, and mute wins", () => {
    expect(heard([])).toEqual(["a", "b"]);
    expect(heard(["a"])).toEqual(["a"]);
    expect(heard(["b", "a"])).toEqual(["a", "b"]);
    expect(heard(["b", "c"])).toEqual(["b"]);
    expect(heard(["c"])).toEqual([]);
    expect(heard(["gone"])).toEqual(["a", "b"]);
    expect(heard(["a"], [part("a", true), part("b", true)])).toEqual([]);
  });

  it("keeps solo on a part that is renamed, also when that is undone", () => {
    const doc = new SongDocument(BAND);
    const before = doc.getState().score.parts;
    doc.set(["parts", 1, "id"], "clap");
    const after = doc.getState().score.parts;
    expect(followNames(["snare", "bell"], before, after)).toEqual(["clap", "bell"]);
    expect(followNames(["clap"], after, before)).toEqual(["snare"]);
    expect(followNames(["snare"], before, before.slice(1))).toEqual(["snare"]);
  });
});

describe("the level", () => {
  it.each([
    ["quiet", () => ({ gain: 0.1 })],
    ["loud", (part: { id: string }) => ({ gain: 4, pan: part.id === "bass" ? -0.6 : 0.2 })],
    ["loud but muted", () => ({ gain: 4, mute: true })],
  ])("of a %s song matches Score's warning", async (name, change) => {
    const score = band(change);
    const { warnings } = await renderScore(score);
    const warning = warnings.find(({ code }) => code === "LEVEL_REDUCED");
    const peak = peakOf(placesOf(score.parts));
    expect(warning !== undefined).toBe(name === "loud");
    if (warning) expect(warning.message).toContain(` ${tooLoudBy(peak).toFixed(1)} dB `);
    else expect(tooLoudBy(peak)).toBe(0);
    if (name === "quiet") expect(toDb(peak)).toBeLessThan(-3);
    if (name === "loud but muted") expect(peak).toBe(0);
  });

  it("names the same missing parts as Score's warning", async () => {
    const score = band(({ id }) => (id === "bass" || id === "bell" ? { mute: true } : {}));
    const { warnings } = await renderScore(score);
    const { message } = warnings.find(({ code }) => code === "PART_MUTED")!;
    const missing = placesOf(score.parts).filter((place) => !place.gain);
    expect(message).toContain(missing.map(({ id }) => JSON.stringify(id)).join(", "));
  });

  it("is guessed high enough for louder parts, and needs no guess for quieter ones", () => {
    const known = placesOf(band().parts);
    const peak = peakOf(known);
    expect(atMost(known, known, peak, alone)).toBe(peak);
    // Always the same "random" mixes.
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 40; i++) {
      const louder = known.map((place) => (random() < 0.4 ? place : { ...place, gain: 1 + 3 * random() }));
      expect(atMost(louder, known, peak, alone)).toBeGreaterThanOrEqual(peakOf(louder) - 1e-9);
    }
    const quieter = known.map((place, i) => ({ ...place, gain: i % 2 ? 0 : 0.5 }));
    expect(atMost(quieter, known, peak, alone)).toBe(peak);
    const silence = known.map((place) => ({ ...place, gain: 0 }));
    expect(atMost(known, silence, 0, alone)).toBeGreaterThanOrEqual(peak);
  });
});

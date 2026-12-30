import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createEngine, type Score, type TempoPoint } from "@flipbook-md/score/browser";
import { guessEnd } from "../src/ui/song/blocks.js";
import { SongDocument } from "../src/ui/song/document.js";
import * as line from "../src/ui/song/tempo.js";

// US-83: the tempo line.

const engine = await createEngine(
  fs.readFileSync(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
);
const fixture = (name: string) =>
  fs.readFileSync(new URL(`../fixtures/songs/${name}.score.yml`, import.meta.url), "utf8");
const [MINE, CHANGES] = [fixture("my-song/track"), fixture("changes")];
const scoreOf = (text: string): Score => {
  const { score, issues } = engine.parse(text);
  if (!score) throw new Error(JSON.stringify(issues));
  return score;
};
const point = (beat: number, bpm: number, curve: TempoPoint["curve"] = "step"): TempoPoint => ({
  ...{ beat, bpm, curve },
});
const POINTS = [point(0, 90), point(4, 180, "linear"), point(9, 40), point(20, 20, "linear")];

it("has the same clock as the engine, for steps and gradual changes", () => {
  const { timeAt, beatAt } = line.clockOf(POINTS);
  const text = CHANGES.replace(
    /tempo:\n.*\n.*\n/,
    "tempo: [{ beat: 0, bpm: 90 }, { beat: 4, bpm: 180, curve: linear }, { beat: 9, bpm: 40 }, { beat: 20, bpm: 20, curve: linear }]\n",
  ).replace("duration: 12", "duration: 60");
  const score = scoreOf(text);
  expect(score.tempo).toEqual(POINTS);
  const { beatTimes, endBeat } = engine.plan(score);
  expect(beatTimes.length).toBeGreaterThan(24);
  for (const [beat, time] of beatTimes.entries()) {
    expect(timeAt(beat)).toBeCloseTo(time, 6);
    expect(beatAt(time)).toBeCloseTo(beat, 6);
  }
  for (let beat = 0; beat < 30; beat += 0.37) expect(beatAt(timeAt(beat))).toBeCloseTo(beat, 9);
  expect(guessEnd(score)).toBeCloseTo(endBeat, 6);
  expect(line.bpmAt(POINTS, 2)).toBe(135);
  expect(line.bpmAt(POINTS, 8.9)).toBe(180);
  expect(line.bpmAt(POINTS, 99)).toBe(20);
});

describe("where a tempo can go", () => {
  it("stays on whole beats between its neighbours", () => {
    const place = (i: number, wanted: number) => line.placeFor(POINTS, i, wanted, 32);
    expect(place(0, 5)).toBe(0);
    expect(place(1, 6.4)).toBe(6);
    expect(place(1, -3)).toBe(1);
    expect(place(1, 50)).toBe(8);
    expect(place(3, 99)).toBe(31);
    // One that is past the end can stay, and come back.
    expect(line.placeFor(POINTS, 3, 99, 12)).toBe(20);
    expect(line.placeFor(POINTS, 3, 11, 12)).toBe(11);
    const tight = [point(0, 90), point(0.5, 100), point(1, 110)];
    expect(line.placeFor(tight, 1, 9, 32)).toBe(0.5);
  });
  it("finds the wanted beat, or the next free bar", () => {
    expect(line.freeBeat(POINTS, 6, 4, 32)).toBe(6);
    expect(line.freeBeat(POINTS, 0, 4, 32)).toBe(8);
    expect(line.freeBeat(POINTS, 31, 4, 32)).toBe(31);
    expect(line.freeBeat(POINTS, 32, 4, 32)).toBeNull();
  });
});

describe("the song file", () => {
  const open = (text: string) => {
    const doc = new SongDocument(text);
    const add = (beat: number) => doc.edit((text, { tempo }) => line.addPoint(text, tempo, beat).text);
    const set = (i: number, change: Partial<TempoPoint>, drag?: string) =>
      doc.edit((text, { tempo }) => line.setPoint(text, tempo, i, change), drag);
    const remove = (i: number) => doc.edit((text) => line.removePoint(text, i));
    return { doc, add, set, remove, text: () => doc.getState().text };
  };

  it("changes only the tempo, and keeps comments and style", () => {
    const { doc, add, set, remove, text } = open(MINE);
    expect(add(8)).toBeNull();
    expect(text()).toBe(MINE.replace("bpm: 120 }]", "bpm: 120 }, { beat: 8, bpm: 120 }]"));
    expect(set(1, { bpm: 60 })).toBeNull();
    expect(set(1, { curve: "linear" })).toBeNull();
    expect(set(1, { beat: 6 })).toBeNull();
    expect(text()).toBe(MINE.replace("bpm: 120 }]", "bpm: 120 }, { beat: 6, bpm: 60, curve: linear }]"));
    expect(set(1, { curve: "step" })).toBeNull();
    expect(doc.score.tempo).toEqual([point(0, 120), point(6, 60)]);
    expect(remove(1)).toBeNull();
    expect(text()).toBe(MINE);
    for (let i = 0; i < 6; i++) doc.undo();
    expect(doc.getState()).toMatchObject({ text: MINE, canUndo: false });
  });

  it("keeps a gradual change as it sounds when a point is added on its way", () => {
    const { doc, add, text } = open(CHANGES);
    expect(add(4)).toBeNull();
    expect(doc.score.tempo).toEqual([point(0, 100), point(4, 120, "linear"), point(8, 140, "linear")]);
    const [before, after] = [CHANGES, text()].map((song) => engine.plan(scoreOf(song)).beatTimes);
    after!.forEach((time, beat) => expect(time).toBeCloseTo(before![beat]!, 6));
  });

  it("starts a tempo line in a song without a tempo", () => {
    const { doc, set, add } = open(MINE.replace(/^tempo.*\n/m, ""));
    expect(add(4)).toBeNull();
    expect(set(1, { bpm: 90 })).toBeNull();
    expect(doc.score.tempo).toEqual([point(0, 120), point(4, 90)]);
    const empty = open(MINE.replace(/^tempo.*$/m, "tempo: []"));
    expect(empty.set(0, { bpm: 90 })).toBeNull();
    expect(empty.doc.score.tempo).toEqual([point(0, 90)]);
  });

  it("refuses what a song cannot have, and keeps the last good one", () => {
    const { add, set, remove, text } = open(CHANGES);
    expect(set(0, { beat: 2 })).toBe(line.FIRST_STAYS);
    expect(remove(0)).toBe(line.FIRST_STAYS);
    for (const bpm of [19, 301]) expect(set(1, { bpm })).toMatch(/20|300/);
    expect(text()).toBe(CHANGES);
    expect(set(1, { bpm: 140 })).toBeNull();
    expect(text()).toBe(CHANGES);
    for (let beat = 9; beat < 71; beat++) expect(add(beat)).toBeNull();
    expect(scoreOf(text()).tempo).toHaveLength(64);
    expect(add(80)).toMatch("at most 64");
    expect(line.clockOf(scoreOf(text()).tempo).timeAt(70)).toBeGreaterThan(30);
  });

  it("makes one step of a drag", () => {
    const { doc, set } = open(CHANGES);
    for (const beat of [9, 10, 11]) set(1, { beat }, "tempo 1");
    expect(doc.score.tempo[1]!.beat).toBe(11);
    doc.undo();
    expect(doc.getState()).toMatchObject({ text: CHANGES, canUndo: false });
  });
});

it("keeps every part together", () => {
  const two = MINE.replace(/parts:[\s\S]*/, () =>
    [
      "parts:",
      ...["one", "two"].map(
        (id) =>
          `  - { id: ${id}, rhythm: { rule: euclidean, pulses: ${id === "one" ? 4 : 8}, steps: 8 }, melody: { rule: logistic } }`,
      ),
      "",
    ].join("\n"),
  );
  const doc = new SongDocument(two);
  const change = () => {
    doc.edit((text, { tempo }) => line.addPoint(text, tempo, 4).text);
    doc.edit((text, { tempo }) => line.setPoint(text, tempo, 1, { bpm: 200, curve: "linear" }));
  };
  const times = (id: string) =>
    engine.plan(scoreOf(doc.getState().text)).notes.flatMap((note) => (note.part === id ? [note.time] : []));
  const before = times("two");
  change();
  const [one, both] = [times("one"), times("two")];
  expect(both).not.toEqual(before);
  expect(one.length).toBeGreaterThan(8);
  const { beatAt } = line.clockOf(doc.score.tempo);
  // Every second note of the quick part is on a note of the slow one.
  one.forEach((time, i) => expect(both[i * 2]).toBeCloseTo(time, 6));
  both.forEach((time) =>
    expect(Math.abs(beatAt(time) * 4 - Math.round(beatAt(time) * 4))).toBeLessThan(1e-4),
  );
});

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createEngine, MODES, type Score, type WrittenNote } from "@flipbook-md/score/browser";
import { blocksOf } from "../src/ui/song/blocks.js";
import { SongDocument } from "../src/ui/song/document.js";
import { editListInSong, setListInSong, valueAt } from "../src/ui/song/edit.js";
import * as notes from "../src/ui/song/notes.js";
import { copyPart } from "../src/ui/song/parts.js";
import { inScale } from "../src/ui/song/pitch.js";

// US-64: notes that are written by hand.

const engine = await createEngine(
  fs.readFileSync(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
);
const fixture = (name: string) =>
  fs.readFileSync(new URL(`../fixtures/songs/${name}.score.yml`, import.meta.url), "utf8");
const [MINE, BAND, CHANGES] = [fixture("my-song/track"), fixture("band"), fixture("changes")];
const scoreOf = (text: string): Score => {
  const { score, issues } = engine.parse(text);
  if (!score) throw new Error(JSON.stringify(issues));
  return score;
};
const planned = (text: string, index: number) => {
  const score = scoreOf(text);
  return engine.plan(score).notes.filter((note) => note.part === score.parts[index]!.id);
};
const byHand = (text: string, index = 0) => notes.writeByHand(text, index, planned(text, index));
const own = (text: string, index = 0) => scoreOf(text).parts[index]!.notes!;
const heard = (text: string, index: number) => {
  const score = scoreOf(text);
  return engine.renderSection(score, score.parts[index]!.id, 0, 300 * 48_000).samples;
};

describe("written notes", () => {
  it.each([
    ["a small song", MINE],
    ["a band", BAND],
    ["a song that changes its tempo", CHANGES],
  ])("sound like the rules that made them, in %s", (_, text) => {
    for (const [index, part] of scoreOf(text).parts.entries()) {
      const next = byHand(text, index);
      const [rule, hand] = [planned(text, index), planned(next, index)];
      expect(hand).toHaveLength(rule.length);
      hand.forEach((note, i) => {
        expect(note.pitch).toBe(rule[i]!.pitch);
        expect(note.time).toBeCloseTo(rule[i]!.time, 5);
        expect(note.duration).toBeCloseTo(rule[i]!.duration, 5);
        expect(note.velocity).toBeCloseTo(rule[i]!.velocity, 3);
      });
      expect(blocksOf(scoreOf(next).parts[index]!)).toEqual([{ from: 0, to: null }]);
      if (part.sound !== "basic" || part.blocks) continue;
      const [a, b] = [heard(text, index), heard(next, index)];
      expect(a.reduce((most, value, i) => Math.max(most, Math.abs(value - b[i]!)), 0)).toBeLessThan(0.003);
    }
  });

  it("go into the file with a line each, and out again without a trace", () => {
    const next = byHand(MINE);
    expect(next.startsWith(MINE.trimEnd())).toBe(true);
    expect(next).toMatch(
      /\n {4}notes:\n {6}- \{ beat: 0, note: [A-G]#?\d, length: [\d.]+, strength: [\d.]+ \}\n/,
    );
    expect(notes.backToRules(next, 0)).toBe(MINE);
  });

  it("change without touching other lines", () => {
    const list = [
      "      - { beat: 0, note: Bb3, length: 1 } # the first",
      "      # A comment between two notes.",
      "      - beat: 1",
      "        note: C4",
      "        length: 0.5",
      "        strength: 0.3",
      "      - { note: D4, beat: 2, length: 1 } # the last",
    ];
    for (const [newline, end] of [
      ["\n", "\n"],
      ["\r\n", "\r\n"],
      ["\n", ""],
    ] as const) {
      const join = (lines: string[]) =>
        [...MINE.trimEnd().split("\n"), "    notes:", ...lines].join(newline) + end;
      const text = join(list);
      const now = own(text);
      const moved = notes.moveNotes(now, new Set([0]), { beats: 0.5, pitch: 0 }, 0.25, 16);
      expect(notes.editNotes(text, 0, now, { change: moved })).toBe(
        join(list.with(0, "      - { beat: 0.5, note: Bb3, length: 1 } # the first")),
      );
      expect(notes.editNotes(text, 0, now, { remove: new Set([1]) })).toBe(join(list.toSpliced(2, 4)));
      const added = { beat: 3, pitch: 61, length: 1, strength: 0.8 };
      expect(notes.editNotes(text, 0, now, { add: [added, { ...added, strength: 0.5 }] })).toBe(
        join([
          ...list,
          '      - { beat: 3, note: "C#4", length: 1 }',
          '      - { beat: 3, note: "C#4", length: 1, strength: 0.5 }',
        ]),
      );
      expect(notes.editNotes(text, 0, now, { remove: new Set([1, 2]), add: [added] })).toBe(
        join([...list.slice(0, 2), '      - { beat: 3, note: "C#4", length: 1 }']),
      );
      const empty = notes.editNotes(text, 0, now, { remove: new Set([0, 1, 2]) });
      expect(own(empty)).toEqual([]);
      expect(own(notes.editNotes(empty, 0, [], { add: [added] }))).toEqual([added]);
    }
  });

  it("change in a list on one line, and in a part on one line", () => {
    const list =
      MINE.trimEnd() + "\n    notes: [{ beat: 0, note: A3, length: 1 }, { beat: 1, note: C4, length: 1 }]\n";
    const now = own(list);
    const note = { beat: 2, pitch: 62, length: 1, strength: 0.8 };
    const grown = notes.editNotes(list, 0, now, {
      change: new Map([[0, { ...now[0]!, length: 2 }]]),
      add: [note],
    });
    expect(grown).toContain(
      "notes: [{ beat: 0, note: A3, length: 2 }, { beat: 1, note: C4, length: 1 }, { beat: 2, note: D4, length: 1 }]\n",
    );
    expect(own(notes.editNotes(list, 0, now, { remove: new Set([0]) }))).toEqual([now[1]]);
    const part =
      "version: 1\nseed: 1\nduration: 2\nscale: { root: A2, mode: minor }\ntempo: [{ beat: 0, bpm: 120 }]\nparts:\n  - { id: a, rhythm: { rule: euclidean, pulses: 1, steps: 4 }, melody: { rule: markov } }\n";
    const next = byHand(part);
    expect(own(next).length).toBeGreaterThan(1);
    expect(notes.backToRules(next, 0)).toBe(part);
  });

  it("shared with another part change only here", () => {
    const text =
      MINE.trimEnd() +
      "\n    notes: &tune\n      - { beat: 0, note: A3, length: 1 }\n  - id: two\n    notes: *tune\n";
    const next = notes.editNotes(text, 1, own(text, 1), { remove: new Set([0]) });
    expect(own(next, 0)).toHaveLength(1);
    expect(own(next, 1)).toEqual([]);
  });

  it("give a part without rules those of a new part", () => {
    const text = MINE.replace(/ {4}rhythm[^]*$/, "    notes: []\n");
    expect(scoreOf(notes.backToRules(text, 0)).parts[0]).toMatchObject({
      rhythm: { rule: "euclidean", pulses: 4, steps: 16 },
      melody: { rule: "markov" },
    });
  });

  it("are copied with the part", () => {
    const text = byHand(MINE);
    expect(own(copyPart(text, 0, "copy"), 1)).toEqual(own(text));
  });

  it("can be 4,000 in a part and no more", () => {
    const fast = MINE.replace("duration: 8", "duration: 300").replace(
      "{ rule: euclidean, pulses: 5, steps: 16 }",
      "{ rule: euclidean, pulses: 1, steps: 1, step: 0.125 }",
    );
    expect(planned(fast, 0)).toHaveLength(4800);
    expect(() => byHand(fast)).toThrow("4,800 notes, and up to 4,000");
    const full = byHand(fast.replace("duration: 300", "duration: 250"));
    expect(own(full)).toHaveLength(4000);
    const doc = new SongDocument(full);
    const add = [{ beat: 1, pitch: 60, length: 1, strength: 0.8 }];
    expect(doc.edit((text) => notes.editNotes(text, 0, own(text), { add }))).toContain("4000");
    expect(doc.getState().text).toBe(full);
  });

  it("refuse a place that the file does not have", () => {
    expect(() => editListInSong(byHand(MINE), ["parts", 0, "notes"], { remove: new Set([99]) })).toThrow(
      /fewer/,
    );
    const text = setListInSong(MINE, ["parts", 0, "notes"], []);
    expect(valueAt(text, ["parts", 0, "notes"])).toEqual([]);
  });
});

describe("many notes at once", () => {
  const all: WrittenNote[] = [
    { beat: 1, pitch: 60, length: 1, strength: 0.8 },
    { beat: 2.1, pitch: 64, length: 0.1, strength: 0.5 },
    { beat: 0, pitch: 40, length: 1, strength: 0.8 },
  ];
  const two = new Set([0, 1]);
  const moved = (beats: number, pitch: number) =>
    [...notes.moveNotes(all, two, { beats, pitch }, 0.25, 4).values()].map((note) => [note.beat, note.pitch]);

  it("move together and stop together", () => {
    expect(moved(0.5, 2)).toEqual([
      [1.5, 62],
      [2.6, 66],
    ]);
    expect(moved(-9, -99)).toEqual([
      [0, 0],
      [1.1, 4],
    ]);
    // The last one still starts before the end.
    expect(moved(9, 99)).toEqual([
      [2.75, 123],
      [3.85, 127],
    ]);
  });
  it("stretch, but keep something of each", () => {
    const lengths = (by: number) => [...notes.stretchNotes(all, two, by, 0.25).values()].map((n) => n.length);
    expect(lengths(0.5)).toEqual([1.5, 0.6]);
    expect(lengths(-5)).toEqual([0.25, 0.1]);
  });
  it("are copied to the first beat after them", () => {
    expect(notes.copiesOf(all, two, 16)!.map((note) => note.beat)).toEqual([3, 4.1]);
    expect(notes.copiesOf(all, two, 4)).toBeNull();
  });
  it("are found in the order that they are heard", () => {
    expect(notes.inOrder(all)).toEqual([2, 0, 1]);
    expect(notes.leadOf(all, two)).toBe(all[0]);
  });
  it("snap to thirds without a remainder", () => {
    expect([1, 2, 3].map((i) => notes.snap(i / 3 + 0.01, 1 / 3))).toEqual([0.333333, 0.666667, 1]);
    expect(notes.nextLine(0.333333, 1 / 3, 1)).toBe(0.666667);
    expect(notes.nextLine(0.333333, 1 / 3, -1)).toBe(0);
    expect(notes.nextLine(0.1, 0.25, -1)).toBe(0);
    expect(notes.nextLine(0.1, 0.25, 1)).toBe(0.25);
  });
});

it.each(MODES)("knows the notes of the scale %s like the engine", (mode) => {
  const text = MINE.replace("minor_pentatonic", mode)
    .replace("duration: 8", "duration: 200")
    .replace("pulses: 5", "pulses: 16");
  const { scale } = scoreOf(text);
  const found = new Set(planned(text, 0).map((note) => note.pitch % 12));
  expect([...found].sort()).toEqual([...Array(12).keys()].filter((pitch) => inScale(pitch, scale)).sort());
});

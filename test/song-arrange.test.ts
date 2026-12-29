import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { createEngine, type Score } from "@flipbook-md/score/browser";
import * as arrange from "../src/ui/song/blocks.js";
import { SongDocument } from "../src/ui/song/document.js";
import { copyInSong, removeItemFromSong } from "../src/ui/song/edit.js";
import * as parts from "../src/ui/song/parts.js";
import { beatsOf } from "../src/ui/song/player.js";
import type { SongSound } from "../src/ui/song/sound.js";

// US-65: blocks on the timeline, and the list of parts.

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
const notesOf = (text: string, id: string) => engine.plan(scoreOf(text)).notes.filter((n) => n.part === id);
const heard = (text: string) => {
  const score = scoreOf(text);
  return new Map(score.parts.map(({ id }) => [id, engine.renderSection(score, id, 0, 300 * 48_000).samples]));
};

it.each([
  ["steady", MINE, true],
  ["changing", CHANGES, false],
])("puts every beat of a %s tempo at the engine's time", (_, text, steady) => {
  const score = scoreOf(text);
  const { beatTimes, endBeat } = engine.plan(score);
  const beatAt = beatsOf({ beatTimes, endBeat, duration: score.duration } as SongSound);
  expect(beatTimes.length).toBeGreaterThan(8);
  beatTimes.forEach((time, beat) => expect(beatAt(time)).toBeCloseTo(beat, 6));
  const lengths = beatTimes.slice(1).map((time, i) => time - beatTimes[i]!);
  expect(Math.max(...lengths) - Math.min(...lengths) < 1e-6).toBe(steady);
});

describe("blocks", () => {
  const three = [
    { from: 0, to: 4 },
    { from: 8, to: 12 },
    { from: 14, to: null },
  ];

  it("moves to whole beats and stops at its neighbours and at the ends", () => {
    const start = (index: number, from: number) => arrange.moveBlock(three, index, from, 16)[index];
    expect(start(1, 6.4)).toEqual({ from: 6, to: 10 });
    expect(start(1, 1)).toEqual({ from: 4, to: 8 });
    expect(start(1, 13)).toEqual({ from: 10, to: 14 });
    expect(start(0, -3)).toEqual({ from: 0, to: 4 });
    expect(start(2, 99)).toEqual({ from: 14, to: null });
    expect(start(2, 12.9)).toEqual({ from: 13, to: 15 });
    expect(arrange.moveBlock(three, 1, 8.3, 16)).toBe(three);
  });

  it("stretches to whole beats and keeps at least one", () => {
    const edge = (index: number, name: arrange.Edge, beat: number) =>
      arrange.resizeBlock(three, index, name, beat, 16)[index];
    expect(edge(1, "from", 9.6)).toEqual({ from: 10, to: 12 });
    expect(edge(1, "from", 0)).toEqual({ from: 4, to: 12 });
    expect(edge(1, "from", 50)).toEqual({ from: 11, to: 12 });
    expect(edge(1, "to", 50)).toEqual({ from: 8, to: 14 });
    expect(edge(1, "to", 0)).toEqual({ from: 8, to: 9 });
    expect(edge(2, "to", 15)).toEqual({ from: 14, to: 15 });
    expect(arrange.resizeBlock([{ from: 0, to: 4 }], 0, "to", 99, 16)).toEqual([{ from: 0, to: null }]);
    // Edges that a file has between two beats stay until they are moved.
    const odd = [{ from: 1.5, to: 3.25 }];
    expect(arrange.resizeBlock(odd, 0, "to", 5, 16)).toEqual([{ from: 1.5, to: 5 }]);
    expect(arrange.resizeBlock([{ from: 1, to: 1.5 }], 0, "to", 1, 16)).toEqual([{ from: 1, to: 1.5 }]);
  });

  it("adds a block where there is room, first after the chosen beat", () => {
    const add = (length: number, after: number) => arrange.addBlock(three, length, after, 16);
    expect(add(2, 4)).toMatchObject({ index: 1, blocks: { 1: { from: 4, to: 6 } } });
    expect(add(2, 9)).toMatchObject({ index: 2, blocks: { 2: { from: 12, to: 14 } } });
    // Too long for that place, so shorter.
    expect(add(4, 9)).toMatchObject({ index: 2, blocks: { 2: { from: 12, to: 14 } } });
    // Nothing is free after it.
    expect(add(4, 14)).toMatchObject({ index: 1, blocks: { 1: { from: 4, to: 8 } } });
    expect(arrange.addBlock([{ from: 0, to: null }], 4, 0, 16)).toBeNull();
  });

  it("knows the end of the song before the engine does", () => {
    for (const text of [MINE, BAND]) {
      expect(arrange.guessEnd(scoreOf(text))).toBeCloseTo(engine.plan(scoreOf(text)).endBeat, 6);
    }
    const { endBeat } = engine.plan(scoreOf(CHANGES));
    expect(Math.abs(arrange.guessEnd(scoreOf(CHANGES)) - endBeat)).toBeLessThan(1);
    expect([15.2, 16, 16 + 1e-9, 0.2].map(arrange.lastBeat)).toEqual([16, 16, 16, 1]);
  });

  it("writes one block as from and to, more as blocks, and touches nothing else", () => {
    const set = (text: string, blocks: arrange.Block[]) => arrange.setBlocks(text, 0, blocks, 16);
    const later = set(MINE, [{ from: 4, to: null }]);
    expect(later).toBe(MINE.replace("# the tune\n", "# the tune\n    from: 4\n"));
    const short = set(later, [{ from: 4, to: 8 }]);
    expect(short).toBe(MINE.replace("# the tune\n", "# the tune\n    from: 4\n    to: 8\n"));
    const two = set(short, [
      { from: 4, to: 8 },
      { from: 12, to: null },
    ]);
    const written = "    blocks: [{ from: 4, to: 8 }, { from: 12, to: 16 }]\n";
    expect(two).toBe(MINE.replace("# the tune\n", `# the tune\n${written}`));
    const moved = set(two, [
      { from: 4, to: 8 },
      { from: 10, to: 14 },
    ]);
    expect(moved).toBe(two.replace("from: 12, to: 16", "from: 10, to: 14"));
    expect(set(two, [{ from: 0, to: null }])).toBe(MINE);
    expect(set(MINE, [{ from: 0, to: null }])).toBe(MINE);
    for (const text of [later, short, two, moved]) scoreOf(text);
  });

  it("lets a part rest and come back with the same phrase", () => {
    const blocks = [
      { from: 0, to: 4 },
      { from: 8, to: 12 },
    ];
    const notes = notesOf(arrange.setBlocks(MINE, 0, blocks, 16), "lead");
    const beat = 0.5;
    const [first, second] = [
      notes.filter((n) => n.time < 4 * beat),
      notes.filter((n) => n.time >= 8 * beat - 1e-9),
    ];
    expect(first.length).toBeGreaterThan(2);
    expect(first.length + second.length).toBe(notes.length);
    expect(second.map((n) => n.pitch)).toEqual(first.map((n) => n.pitch));
    second.forEach((n, i) => expect(n.time).toBeCloseTo(first[i]!.time + 8 * beat, 9));
    const all = notesOf(MINE, "lead").filter((n) => n.time < 4 * beat);
    expect(first.map((n) => n.pitch)).toEqual(all.map((n) => n.pitch));
  });
});

it("counts the blocks that go past the end of a song", () => {
  const part = (blocks: arrange.Block[]) => ({ ...scoreOf(MINE).parts[0]!, blocks }) as never;
  const parts = [
    part([
      { from: 0, to: 4 },
      { from: 6, to: 9 },
      { from: 8, to: null },
    ]),
    part([{ from: 0, to: null }]),
    part([
      { from: 0, to: 8 },
      { from: 12, to: 14 },
    ]),
  ];
  expect(arrange.blocksPast(parts, 14)).toBe(0);
  expect(arrange.blocksPast(parts, 9)).toBe(1);
  expect(arrange.blocksPast(parts, 8)).toBe(3);
  expect(arrange.blocksPast(parts, 7.5)).toBe(4);
});

describe("the list of parts", () => {
  const STYLES = { MINE, BAND, CHANGES, windows: MINE.replaceAll("\n", "\r\n") };
  /** Every line of `text` is still there, in the same order. */
  const keeps = (next: string, text: string) => {
    const lines = next.split("\n");
    let at = -1;
    for (const line of text.split("\n")) {
      at = lines.indexOf(line, at + 1);
      expect(at, line).toBeGreaterThanOrEqual(0);
    }
  };

  it.each(Object.entries(STYLES))("adds and copies parts, and the others sound the same: %s", (_, text) => {
    const before = heard(text);
    const score = scoreOf(text);
    const added = parts.addPart(text, score, "new");
    expect(scoreOf(added).parts.map(({ id }) => id)).toEqual([...before.keys(), "new"]);
    keeps(added, text);
    for (const [index, { id }] of score.parts.entries()) {
      const copied = parts.copyPart(text, index, "twin");
      expect(scoreOf(copied).parts[index + 1]!.id).toBe("twin");
      keeps(copied, text);
      const after = heard(copied);
      for (const [other, samples] of before) expect(after.get(other)).toEqual(samples);
      expect(after.get("twin")).toEqual(before.get(id));
      expect(parts.removePart(copied, index + 1)).toBe(text);
    }
    if (text.includes("\r")) expect(added.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
  });

  it("copies a part in its own style", () => {
    expect(parts.copyPart(MINE, 0, "lead-2")).toBe(
      `${MINE.trimEnd()}
  - id: lead-2   # the tune
    seedName: lead
    rhythm: { rule: euclidean, pulses: 5, steps: 16 }
    melody:
      rule: markov
      octaves: 2
`,
    );
  });

  it("renames a part, and it sounds the same", () => {
    const before = heard(BAND);
    const next = parts.renamePart(BAND, scoreOf(BAND), 5, "chimes");
    const after = heard(next);
    expect(after.get("chimes")).toEqual(before.get("bell"));
    for (const [id, samples] of before) if (id !== "bell") expect(after.get(id)).toEqual(samples);
    // Again, and then back to the first name.
    const twice = parts.renamePart(next, scoreOf(next), 5, "gong");
    expect(scoreOf(twice).parts[5]).toMatchObject({ id: "gong", seedName: "bell" });
    expect(parts.renamePart(twice, scoreOf(twice), 5, "bell")).toBe(BAND);
    expect(() => parts.renamePart(BAND, scoreOf(BAND), 5, "bass")).toThrow('"bass-2" is free');
    expect(parts.renamePart(BAND, scoreOf(BAND), 5, "bell")).toBe(BAND);
  });

  it("removes any part, and the others and their comments stay", () => {
    const text = BAND.replace("  - id: strings", "  # The strings.\n  - id: strings").replace(
      "  - id: bass\n",
      "  # Low.\n  - id: bass # deep\n",
    );
    const before = heard(text);
    for (const [index, id] of [...before.keys()].entries()) {
      const next = parts.removePart(text, index);
      const after = heard(next);
      expect(after.has(id)).toBe(false);
      for (const [other, samples] of after) expect(samples).toEqual(before.get(other));
      expect(next).toContain("  # The strings.\n");
      expect(next).toContain("  # Low.\n");
    }
    expect(() => parts.removePart(MINE, 0)).toThrow("cannot be removed");
  });

  it("works with lists in other styles", () => {
    const copy = (text: string) => copyInSong(text, ["a", 0]);
    expect(copy("a: [{ b: 1 }, { b: 2 }] # x\n")).toBe("a: [{ b: 1 }, { b: 1 }, { b: 2 }] # x\n");
    expect(copy("a:\n- b: 1 # x\n  c: 2\n  # y\n# z\n- b: 2")).toBe(
      "a:\n- b: 1 # x\n  c: 2\n- b: 1 # x\n  c: 2\n  # y\n# z\n- b: 2",
    );
    expect(copy("a:\n  -   b: 1\n      c: 2\n")).toBe("a:\n  -   b: 1\n      c: 2\n  -   b: 1\n      c: 2\n");
    const alone = "a:\n  -\n    b: 1\n    c: 2\n";
    expect(parse(copy(alone))).toEqual({
      a: [
        { b: 1, c: 2 },
        { b: 1, c: 2 },
      ],
    });
    // Shared values.
    const shared = "x: &r { q: 1 }\na:\n  - { b: *r, c: &s 4 }\n  - { b: *r, c: *s }\n";
    const twice = copy(shared);
    expect(parse(twice).a).toEqual(Array(3).fill({ b: { q: 1 }, c: 4 }));
    expect(parse(removeItemFromSong(twice, ["a", 0])).a).toEqual(Array(2).fill({ b: { q: 1 }, c: 4 }));
    expect(removeItemFromSong("a: [1, 2, 3]", ["a", 0])).toBe("a: [2, 3]");
    expect(removeItemFromSong("a: [1, 2, 3]", ["a", 2])).toBe("a: [1, 2]");
    expect(removeItemFromSong("a:\n  - 1\n  - 2", ["a", 1])).toBe("a:\n  - 1");
  });

  it("keeps the seeds that were tried when a part gets another name", () => {
    const doc = new SongDocument(MINE);
    doc.set(["parts", 0, "seed"], 11);
    expect(doc.edit((text, score) => parts.renamePart(text, score, 0, "tune"))).toBeNull();
    expect(doc.getState().tried.get("tune")).toEqual([11, 7]);
    doc.undo();
    expect(doc.getState().tried.get("lead")).toEqual([11, 7]);
  });
});

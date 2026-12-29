import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseScore } from "@flipbook-md/score/browser";
import { inline, removeFromSong, setInSong, valueAt, type SongValue } from "../src/ui/song/edit.js";

const fixture = (name: string) => fs.readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8");
const MINE = fixture("songs/my-song/track.score.yml");
const STARTER = fs.readFileSync(
  new URL("../node_modules/@flipbook-md/score/starter/track.score.yml", import.meta.url),
  "utf8",
);

describe("setInSong", () => {
  it.each<[string, string, (string | number)[], SongValue, string, string]>([
    ["a number, its spacing and comment", MINE, ["seed"], 8, "seed:   7 ", "seed:   8 "],
    ["text inside a one-line group", MINE, ["scale", "mode"], "dorian", "minor_pentatonic }", "dorian }"],
    ["text that needs quotes", MINE, ["scale", "root"], "A#2", "root: A2,", 'root: "A#2",'],
    ["an item of a list", MINE, ["tempo", 0, "bpm"], 90, "bpm: 120", "bpm: 90"],
    ["a value in an indented group", MINE, ["parts", 0, "melody", "octaves"], 3, "octaves: 2", "octaves: 3"],
    [
      "a missing one-line field",
      MINE,
      ["parts", 0, "rhythm", "gate"],
      0.5,
      "steps: 16 }",
      "steps: 16, gate: 0.5 }",
    ],
    [
      "a missing field in its usual place",
      MINE,
      ["beatsPerBar"],
      3,
      "duration: 8\n",
      "duration: 8\nbeatsPerBar: 3\n",
    ],
    [
      "a missing field after a comment",
      MINE,
      ["parts", 0, "gain"],
      0.5,
      "lead   # the tune\n",
      "lead   # the tune\n    gain: 0.5\n",
    ],
    [
      "the starter song",
      STARTER,
      ["parts", 1, "gain"],
      0.55,
      "sound: bass\n    gain: 0.8",
      "sound: bass\n    gain: 0.55",
    ],
  ])("changes only %s", (_name, text, path, value, before, after) => {
    expect(text.split(before)).toHaveLength(2);
    expect(setInSong(text, path, value)).toBe(text.replace(before, after));
  });

  it("replaces a whole indented group and keeps what follows", () => {
    const text = "parts:\n  - melody:\n      rule: markov\n      octaves: 2\n\n    # next\n    id: a\n";
    expect(setInSong(text, ["parts", 0, "melody"], { rule: "notes", notes: ["A3", "C#4"] })).toBe(
      'parts:\n  - melody:\n      { rule: notes, notes: [A3, "C#4"] }\n\n    # next\n    id: a\n',
    );
  });

  it("keeps Windows line endings", () => {
    const text = MINE.replaceAll("\n", "\r\n");
    const next = setInSong(setInSong(text, ["seed"], 9), ["beatsPerBar"], 3);
    expect(next.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    expect(parse(next)).toMatchObject({ seed: 9, beatsPerBar: 3 });
  });

  it("changes one place when a value is shared", () => {
    const text = [
      "a: &r { rule: euclidean, steps: 16 } # first",
      "parts:",
      "  - { id: one, rhythm: *r }",
      "  - { id: two, rhythm: *r }",
      "",
    ].join("\n");
    const one = setInSong(text, ["parts", 0, "rhythm", "steps"], 8);
    expect(one).toBe(text.replace("one, rhythm: *r", "one, rhythm: { rule: euclidean, steps: 8 }"));
    const first = setInSong(text, ["a", "steps"], 8);
    expect(parse(first)).toEqual({
      a: { rule: "euclidean", steps: 8 },
      parts: [
        { id: "one", rhythm: { rule: "euclidean", steps: 16 } },
        { id: "two", rhythm: { rule: "euclidean", steps: 16 } },
      ],
    });
  });

  it("fills an empty field, an empty group and a group whose first field comes later", () => {
    expect(setInSong("seed:\nduration: 2\n", ["seed"], 1)).toBe("seed: 1\nduration: 2\n");
    expect(setInSong("sounds: {}\n", ["sounds", "bell"], 1)).toBe("sounds: { bell: 1 }\n");
    expect(setInSong("duration: 2\n", ["version"], 1)).toBe("version: 1\nduration: 2\n");
    expect(setInSong("a: { gain: 2 }", ["a", "id"], "x")).toBe("a: { id: x, gain: 2 }");
  });

  it("refuses a place that does not exist and a broken file", () => {
    expect(() => setInSong(MINE, ["parts", 4, "gain"], 1)).toThrow(/no place/);
    expect(() => setInSong("a: [1", ["a"], 1)).toThrow(/mistake/);
  });

  // Every number of three differently written songs, one at a time.
  it.each([
    ["mine", MINE],
    ["the starter", STARTER],
    ["the first example", fixture("song-examples/first.score.yml")],
    ["the band example", fixture("song-examples/band.score.yml")],
    ["the track example", fixture("song-examples/track.score.yml")],
  ])("changes any number in %s without touching another line", (_name, text) => {
    let changed = 0;
    const visit = (value: unknown, path: (string | number)[]) => {
      if (typeof value === "number") {
        const lines = setInSong(text, path, value + 0.125).split("\n");
        const other = text.split("\n").filter((line, i) => line !== lines[i]);
        expect([path.join("."), lines.length, other.length]).toEqual([
          path.join("."),
          text.split("\n").length,
          1,
        ]);
        changed++;
      } else if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(value))
          visit(item, [...path, Array.isArray(value) ? Number(key) : key]);
      }
    };
    visit(parse(text), []);
    expect(changed).toBeGreaterThan(3);
    expect(parseScore(text).issues).toEqual([]);
  });
});

it("writes values that YAML reads back the same", () => {
  const values = [
    "a",
    "true",
    "No",
    "null",
    "1",
    "1e3",
    "",
    " a",
    "a: b",
    "# a",
    "*a",
    "é",
    0.1,
    1e-7,
    true,
    [],
    {},
    ["x", { a: [1, "~"] }],
  ];
  for (const value of values) expect(parse(`k: ${inline(value as SongValue)}`)).toEqual({ k: value });
});

describe("removeFromSong", () => {
  const block = "parts:\n  - id: a   # tune\n    # why\n    seed: 4   # nice\n    gain: 1\n";
  it.each<[string, string, (string | number)[], string]>([
    ["a line and its comment", block, ["parts", 0, "seed"], block.replace("    seed: 4   # nice\n", "")],
    ["the last line", block, ["parts", 0, "gain"], block.replace("    gain: 1\n", "")],
    ["the last line without a line break", "a: 1\nb: 2", ["b"], "a: 1"],
    [
      "the first field of a list item, but not the next comment",
      block,
      ["parts", 0, "id"],
      "parts:\n  - # why\n    seed: 4   # nice\n    gain: 1\n",
    ],
    ["the first of a one-line group", "a: { b: 1, c: 2 } # x\n", ["a", "b"], "a: { c: 2 } # x\n"],
    ["the last of a one-line group", "a: { b: 1, c: 2 } # x\n", ["a", "c"], "a: { b: 1 } # x\n"],
    ["the only field", "a:\n  b: 1\nc: 2\n", ["a", "b"], "a:\n  {}\nc: 2\n"],
    ["a group", "a: 1\nb:\n  c: 2\n\nd: 3\n", ["b"], "a: 1\n\nd: 3\n"],
    ["a line of a Windows file", "a: 1\r\nb: 2\r\nc: 3\r\n", ["b"], "a: 1\r\nc: 3\r\n"],
  ])("removes %s", (_name, text, path, after) => {
    expect(removeFromSong(text, path)).toBe(after);
  });

  it("changes only the chosen place of a shared group", () => {
    const next = removeFromSong("a: &x { b: 1, c: 2 }\nd: *x\n", ["d", "c"]);
    expect(parse(next)).toEqual({ a: { b: 1, c: 2 }, d: { b: 1 } });
  });

  it("refuses what is not there", () => {
    expect(() => removeFromSong("a: { b: 1 }", ["a", "c"])).toThrow("no a.c");
  });

  it("takes back what setInSong added", () => {
    const more = setInSong(MINE, ["parts", 0, "seed"], 12);
    expect(more).toContain("seed: 12");
    expect(removeFromSong(more, ["parts", 0, "seed"])).toBe(MINE);
  });
});

it("reads what the file says", () => {
  expect(valueAt("a: [{ b: [Bb3, C4] }]", ["a", 0, "b"])).toEqual(["Bb3", "C4"]);
});

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createEngine, type Score } from "@flipbook-md/score/browser";
import { SongDocument } from "../src/ui/song/document.js";
import type { SongPath, SongValue } from "../src/ui/song/edit.js";
import * as sounds from "../src/ui/song/sounds.js";
import { closeUp, outline } from "../src/ui/song/wave.js";

// US-63: the list of sounds and their settings.

const engine = await createEngine(
  fs.readFileSync(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
);
const BAND = fs.readFileSync(new URL("../fixtures/songs/band.score.yml", import.meta.url), "utf8");
const part = (id: string, sound = "") =>
  `  - { id: ${id}, ${sound}rhythm: { rule: euclidean, pulses: 3, steps: 8 }, melody: { rule: markov } }\n`;
const HEAD = "version: 1\nseed: 1\nduration: 1\nscale: { root: A3, mode: minor }\n";
const SONG = `${HEAD}sounds:
  # The first one.
  soft: { kind: additive, partials: [1, 1e-1] } # soft
  # Rain.
  rain: { kind: noise, envelope: { decay: 0.2 } }
parts:
${part("a", "sound: soft, ")}${part("b", "sound: soft, ")}${part("c", "sound: rain, ")}`;
/** Its parts use Score's own "basic", which is not in the file. */
const PLAIN = `${HEAD}parts:\n${part("a")}${part("b")}`;

const scoreOf = (text: string): Score => {
  const { score, issues } = engine.parse(text);
  if (!score) throw new Error(JSON.stringify(issues));
  return score;
};
const heard = (text: string) => {
  const score = scoreOf(text);
  return score.parts.map(({ id }) => engine.renderSection(score, id, 0, 300 * 48_000).samples);
};

describe("a sound's settings", () => {
  const fields: Record<sounds.SoundKind, [SongPath, SongValue][]> = {
    additive: [
      [["partials"], [1, 0.5, "exp(-t)"]],
      [["partials", 1], "0.5 * exp(-3 * t)"],
    ],
    fm: [
      [["ratio"], 3.5],
      [["index"], "4 * exp(-3 * t)"],
    ],
    resonator: [
      [["modes"], [1, 2]],
      [["modes", 1], 2.5],
      [["decay"], 3],
    ],
    noise: [
      [["filter"], "high"],
      [["cutoff"], "freq * 2"],
      [["q"], 9],
    ],
  };
  const shared: [SongPath, SongValue][] = [
    [["pitch"], "12 * exp(-9 * t)"],
    [["envelope", "attack"], 0.1],
    [["envelope", "decay"], 0.3],
    [["envelope", "sustain"], 0.4],
    [["envelope", "release"], 0.5],
  ];

  it.each(Object.entries(fields) as [sounds.SoundKind, [SongPath, SongValue][]][])(
    "changes every field of %s",
    (kind, own) => {
      let text = sounds.changeKind(SONG, scoreOf(SONG), "soft", kind);
      expect(scoreOf(text).sounds.soft!.kind).toBe(kind);
      for (const [at, value] of [...own, ...shared]) {
        text = sounds.setSound(text, scoreOf(text), "soft", at, value);
        const found = at.reduce<unknown>(
          (from, key) => (from as Record<string, unknown>)[key],
          scoreOf(text).sounds.soft,
        );
        expect(found).toEqual(value);
      }
      expect(text).toContain("# The first one.");
      expect(text).toContain("rain: { kind: noise, envelope: { decay: 0.2 } }");
    },
  );

  it("keeps the pitch and the loudness when the kind changes", () => {
    const text = sounds.changeKind(BAND, scoreOf(BAND), "kick", "fm");
    const [old, now] = [scoreOf(BAND).sounds.kick!, scoreOf(text).sounds.kick!];
    expect(now).toMatchObject({ kind: "fm", pitch: old.pitch, envelope: old.envelope });
  });

  it("writes Score's own sound into the file with its first change", () => {
    const score = scoreOf(PLAIN);
    expect(sounds.soundNames(PLAIN, score)).toEqual(["basic"]);
    const text = sounds.setSound(PLAIN, score, "basic", ["envelope", "decay"], 1);
    expect(text).not.toBe(PLAIN);
    expect(heard(text)).toEqual(heard(PLAIN));
    const { envelope } = scoreOf(sounds.setSound(text, scoreOf(text), "basic", ["envelope", "decay"], 2))
      .sounds.basic!;
    expect(envelope).toEqual({ ...score.sounds.basic!.envelope, decay: 2 });
  });

  it.each(["sounds: {}\n", "sounds:\n"])("also when the file says %j", (empty) => {
    const text = PLAIN.replace("parts:", `${empty}parts:`);
    expect(heard(sounds.setSound(text, scoreOf(text), "basic", ["pitch"], 0))).toEqual(heard(PLAIN));
  });
});

describe("the list of sounds", () => {
  it("knows the parts of shared and unused sounds", () => {
    const text = sounds.addSound(SONG, "extra");
    const score = scoreOf(text);
    expect(sounds.soundNames(text, score)).toEqual(["soft", "rain", "extra"]);
    expect(["soft", "rain", "extra"].map((name) => sounds.partsWith(score, name))).toEqual([
      ["a", "b"],
      ["c"],
      [],
    ]);
    expect(heard(text)).toEqual(heard(SONG));
    expect(heard(sounds.addSound(PLAIN, "extra"))).toEqual(heard(PLAIN));
  });

  it("renames a sound in every part, and the music stays the same", () => {
    const text = sounds.renameSound(SONG, scoreOf(SONG), "soft", "warm");
    expect(text).toBe(SONG.replace("  soft:", "  warm:").replaceAll("sound: soft", "sound: warm"));
    expect(heard(text)).toEqual(heard(SONG));
    const plain = sounds.renameSound(PLAIN, scoreOf(PLAIN), "basic", "pluck");
    expect(scoreOf(plain).parts.map(({ sound }) => sound)).toEqual(["pluck", "pluck"]);
    expect(heard(plain)).toEqual(heard(PLAIN));
    for (const name of Object.keys(scoreOf(BAND).sounds).filter((name) => name !== "basic")) {
      expect(heard(sounds.renameSound(BAND, scoreOf(BAND), name, "other"))).toEqual(heard(BAND));
    }
  });

  it("refuses names that are taken or not valid, and changes nothing", () => {
    const doc = new SongDocument(SONG);
    const rename = (name: string) => doc.edit((text, score) => sounds.renameSound(text, score, "soft", name));
    expect(rename("rain")).toBe('There is already a sound called "rain".');
    expect(rename("basic")).toContain("already");
    expect(rename("2 fast")).toContain("Start with a letter");
    expect(rename("")).toContain("Start with a letter");
    expect(rename("soft")).toBeNull();
    expect(doc.getState()).toMatchObject({ text: SONG, canUndo: false });
    expect(rename("warm")).toBeNull();
    doc.undo();
    expect(doc.getState()).toMatchObject({ text: SONG, canUndo: false });
  });

  it("copies a sound for one part, and the others do not change", () => {
    for (const [song, name] of [
      [SONG, "soft"],
      [PLAIN, "basic"],
    ] as const) {
      const text = sounds.copySound(song, scoreOf(song), name, `${name}-2`, 1);
      expect(
        scoreOf(text)
          .parts.slice(0, 2)
          .map(({ sound }) => sound),
      ).toEqual([name, `${name}-2`]);
      expect(heard(text)).toEqual(heard(song));
      const changed = heard(sounds.setSound(text, scoreOf(text), `${name}-2`, ["partials"], [0.3]));
      expect(changed[0]).toEqual(heard(song)[0]);
      expect(changed[1]).not.toEqual(heard(song)[1]);
    }
    const unused = sounds.copySound(SONG, scoreOf(SONG), "rain", "rain-2");
    expect(sounds.partsWith(scoreOf(unused), "rain-2")).toEqual([]);
  });

  it("removes only a sound that no part uses, and names the parts otherwise", () => {
    expect(() => sounds.removeSound(SONG, scoreOf(SONG), "soft")).toThrow('"soft" is used by a, b.');
    const free = SONG.replaceAll("sound: soft", "sound: rain");
    const text = sounds.removeSound(free, scoreOf(free), "soft");
    expect(sounds.soundNames(text, scoreOf(text))).toEqual(["rain"]);
    // The comment above the next sound is not about the removed one.
    expect(text).toContain("  # Rain.\n  rain:");
    expect(heard(text)).toEqual(heard(free));
    const added = sounds.addSound(SONG, "extra");
    expect(sounds.removeSound(added, scoreOf(added), "extra")).toBe(SONG);
  });

  it("finds free names", () => {
    const names = { bell: 0, "bell-2": 0, constant: 0 } as unknown as Score["sounds"];
    const score = { sounds: names } as Score;
    expect(sounds.freeName(score, "sound")).toBe("sound");
    expect(sounds.freeName(score, "bell")).toBe("bell-3");
    expect(sounds.freeName(score, "bell-2")).toBe("bell-3");
    expect(sounds.freeName(score, "constructor")).toBe("constructor");
    const long = "a".repeat(40);
    const next = sounds.freeName({ sounds: { [long]: 0 } } as unknown as Score, long);
    expect(next.length).toBeLessThanOrEqual(40);
  });
});

describe("the drawings", () => {
  const sine = Float32Array.from({ length: 48_000 }, (_, i) =>
    i < 24_000 ? 0.5 * Math.sin((2 * Math.PI * 480 * i) / 48_000) : 0,
  );
  it("shows where a note is loud and where it is silent", () => {
    const { columns, peak } = outline(sine, 100);
    expect(columns).toHaveLength(100);
    expect(peak).toBeCloseTo(0.5, 3);
    expect(columns[10]!.low).toBeCloseTo(-0.5, 3);
    expect(columns[90]).toEqual({ low: 0, high: 0 });
    expect(outline(sine.subarray(0, 3), 100).columns).toHaveLength(3);
    expect(outline(new Float32Array(), 100)).toEqual({ columns: [], peak: 0 });
  });
  it("shows a few waves that start where the wave rises", () => {
    const near = closeUp(sine, 69);
    expect(near).toHaveLength(436);
    expect(Math.max(...near)).toBeCloseTo(1, 5);
    expect(near[0]).toBeLessThan(0.1);
    expect(near[5]).toBeGreaterThan(near[0]!);
    expect(closeUp(new Float32Array(10), 69)).toEqual(Array(10).fill(0));
  });
});

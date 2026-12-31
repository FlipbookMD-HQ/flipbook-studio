import fs from "node:fs";
import { loadFile } from "../src/ui/song/audio-files.js";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { renderScore } from "@flipbook-md/score";
import { createEngine, type Engine, parseScore } from "@flipbook-md/score/browser";
import { trackFile } from "../src/shared/video.js";
import { createSoundMaker, type SoundAnswer } from "../src/ui/song/sound.js";
import { frameTime, SlowWatch } from "../src/ui/video/frames.js";
import { sectionOf, silence, timingOf, trackOf } from "../src/ui/video/timing.js";

// US-89: what the scene follows while its song is edited.

let engine: Engine;
let SONG: string;
beforeAll(async () => {
  engine = await createEngine(
    fs.readFileSync(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm"))),
  );
  const starter = fileURLToPath(new URL("../starter/", import.meta.resolve("@flipbook-md/motion")));
  SONG = fs.readFileSync(`${starter}track.score.yml`, "utf8");
});

type Answer<T extends SoundAnswer["type"]> = Extract<SoundAnswer, { type: T }>;
function setup() {
  const answers: SoundAnswer[] = [];
  const make = createSoundMaker(engine, (answer) => void answers.push(answer), loadFile);
  const all = <T extends SoundAnswer["type"]>(type: T) =>
    answers.filter((answer): answer is Answer<T> => answer.type === type);
  let version = 0;
  const load = (text: string) => make({ type: "load", version: ++version, text });
  const timing = (text: string, energy = all("measured").at(-1)!.energy) =>
    timingOf(all("plan").at(-1)!.sound, energy, parseScore(text).score!.beatsPerBar);
  return { load, make, all, answers, timing };
}
const exported = async (text: string) => {
  const { version, duration, beats, notes, energy } = (await renderScore(parseScore(text).score!)).timing;
  return { version, duration, beats, notes, energy };
};

describe("the timing of the open song", () => {
  const changes: [string, (song: string) => string][] = [
    ["as it is", (song) => song],
    ["with a new seed", (song) => song.replace("seed: 7", "seed: 99")],
    [
      "with a tempo change",
      (song) =>
        song.replace(
          "tempo: [{ beat: 0, bpm: 120 }]",
          "tempo: [{ beat: 0, bpm: 97 }, { beat: 6, bpm: 141 }]",
        ),
    ],
    ["with a muted part", (song) => song.replace("sound: bass\n", "sound: bass\n    mute: true\n")],
    ["with other volumes", (song) => song.replace("gain: 0.8", "gain: 0.3")],
    ["with three beats in a bar", (song) => song.replace("beatsPerBar: 4", "beatsPerBar: 3")],
  ];
  it("equals beats.json when it is measured, after every change", async () => {
    const { load, timing, all } = setup();
    for (const [name, change] of changes) {
      const text = change(SONG);
      if (name !== "as it is") expect(text, name).not.toBe(SONG);
      await load(text);
      expect(all("measured").at(-1)!.complete).toBe(true);
      const { audio, ...own } = timing(text);
      expect(audio.sampleRate).toBe(48_000);
      expect(own, name).toEqual(await exported(text));
    }
  });

  it("has the new beats and notes before any sound is made", async () => {
    const { load, all, answers, timing } = setup();
    await load(SONG);
    answers.length = 0;
    const text = SONG.replace("X...x...x...x...", "x.x.x.x.x.x.x.x.");
    const loading = load(text);
    while (!all("plan").length) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(all("measured")).toEqual([]);
    const { beats, notes } = timing(text, { mix: new Float64Array(), parts: {} });
    const whole = await exported(text);
    expect({ beats, notes }).toEqual({ beats: whole.beats, notes: whole.notes });
    await loading;
  });

  it("keeps the strength of the version before until the new one is measured there", async () => {
    const { load, make, all, answers } = setup();
    const long = SONG.replace("duration: 8", "duration: 60");
    await load(long);
    const before = all("measured").at(-1)!.energy;
    answers.length = 0;
    const loading = load(long.replace("seed: 7", "seed: 8"));
    while (!all("plan").length) await new Promise((resolve) => setTimeout(resolve, 1));
    const { parts } = all("plan")[0]!.sound;
    await make({ type: "want", sections: [{ index: 0, pieces: parts.map(({ piece }) => piece) }] });
    await loading;
    const first = all("measured")[0]!;
    expect(first.complete).toBe(false);
    // Nothing falls to zero, also where nothing was made yet.
    const end = (values: Float64Array) => Math.max(...values.slice(-240));
    expect(end(before.mix)).toBeGreaterThan(0.1);
    expect(end(first.energy.mix)).toBeGreaterThan(0.1);
    for (const [id, values] of Object.entries(before.parts))
      expect(end(first.energy.parts[id]!) > 0, id).toBe(end(values) > 0);
  });
});

describe("a scene without an open song", () => {
  it("counts seconds when there is no music", () => {
    const { sound, level } = silence(2.5);
    expect(sound).toMatchObject({ duration: 2.5, beatTimes: [0, 1, 2], endBeat: 2.5, parts: [] });
    expect(level.exact).toBe(true);
  });

  it("plays both sides of an exported track", async () => {
    const { timing, left, right } = await renderScore(parseScore(SONG).score!);
    const track = trackOf({ ...timing, audio: { file: "track.wav", sampleRate: 48_000, sha256: "" } }, [
      new Float32Array(left),
      new Float32Array(right),
    ]);
    // 8 seconds at 120 beats a minute.
    expect(track.sound).toMatchObject({ duration: 8, endBeat: 16 });
    const [first, second, after] = [0, 1, 2].map((index) => sectionOf(track, index, ["left", "right"]));
    const joined = [...first!.pieces[1]!.samples, ...second!.pieces[1]!.samples];
    expect(joined).toEqual([...right]);
    expect(after!.pieces[0]!.samples).toHaveLength(0);
    expect(trackOf(timing as never, [new Float32Array(left)]).sides.get("right")).toHaveLength(left.length);
  });

  it("finds the sound from the folder of the timing file", () => {
    expect(trackFile("build/beats.json", "track.wav")).toBe("build/track.wav");
    expect(trackFile("beats.json", "./audio/track.wav")).toBe("audio/track.wav");
    expect(trackFile("a/b/beats.json", "../track.wav")).toBe("a/track.wav");
  });
});

describe("the picture", () => {
  it("shows the same moments as a video", () => {
    const scene = { duration: 1.05, fps: 10 };
    const times = [0, 0.099, 0.1, 0.3, 1.04, 1.05, 9, -1].map((time) => frameTime(scene, time));
    expect(times).toEqual([0, 0, 0.1, 0.3, 1, 1, 1, 0]);
  });

  /** Seconds until it says that this is too slow, or null after 20 seconds. */
  const slowAfter = (drawnPerSecond: number, fps = 30) => {
    const watch = new SlowWatch();
    let drawn = 0;
    for (let now = 0; now < 20_000; now += 1000 / 60) {
      const isDrawn = (now / 1000) * drawnPerSecond >= drawn;
      if (isDrawn) drawn++;
      if (watch.look(now, isDrawn, fps)) return now / 1000;
    }
    return null;
  };
  it("tells about a slow computer after three seconds, and not about a scene with few pictures", () => {
    expect(slowAfter(30)).toBeNull();
    expect(slowAfter(16)).toBeNull();
    expect(slowAfter(10)).toBeCloseTo(3, 0);
    expect(slowAfter(10, 10)).toBeNull();
    expect(slowAfter(5, 10)).toBeCloseTo(3, 0);
  });
  it("forgets slow moments after a pause", () => {
    const watch = new SlowWatch();
    let told = false;
    for (let now = 0; now < 20_000; now += 200) {
      if (now % 2400 === 0) watch.reset();
      told ||= watch.look(now, true, 30);
    }
    expect(told).toBe(false);
  });
});

import fs from "node:fs";
import { loadFile } from "../src/ui/song/audio-files.js";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderScore } from "@flipbook-md/score";
import { createEngine, type Engine, parseScore, type Sound } from "@flipbook-md/score/browser";
import {
  createSoundMaker,
  type NoteAnswer,
  type NoteRequest,
  type SongSound,
  type SoundAnswer,
} from "../src/ui/song/sound.js";
import { loudest } from "../src/ui/song/mix.js";
import { SoundClient, type WorkerLike } from "../src/ui/song/sound-client.js";
import { beatAt, sectionsFor, timeAt } from "../src/ui/song/player.js";

const wasm = fs.readFileSync(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm")));
const real = await createEngine(wasm);

const SONG = `version: 1
seed: 1
duration: 1
scale: { root: A2, mode: minor }
sounds:
  soft: { kind: additive, partials: [1, 0.5] }
parts:
  - { id: a, sound: soft, gain: 0.5, pan: -1, rhythm: { rule: steps, pattern: "x.x." }, melody: { rule: markov } }
  - { id: b, sound: soft, rhythm: { rule: steps, pattern: "x..." }, melody: { rule: markov } }
  - { id: c, rhythm: { rule: steps, pattern: "..x." }, melody: { rule: markov } }
`;

type Answer<T extends SoundAnswer["type"]> = Extract<SoundAnswer, { type: T }>;

/** A worker's inside, and a page that asks for what it does not have yet. */
function setup(change: Partial<Engine> = {}) {
  const answers: SoundAnswer[] = [];
  const renderSection = vi.fn(change.renderSection ?? real.renderSection);
  const make = createSoundMaker(
    { ...real, ...change, renderSection },
    (answer) => void answers.push(answer),
    loadFile,
  );
  const all = <T extends SoundAnswer["type"]>(type: T) =>
    answers.filter((answer): answer is Answer<T> => answer.type === type);
  let version = 0;
  const load = async (text: string, solo: string[] = []) => {
    renderSection.mockClear();
    answers.length = 0;
    await make({ type: "load", version: ++version, text, solo });
    return {
      made: [...new Set(renderSection.mock.calls.map(([, id]) => id))],
      sections: renderSection.mock.calls.length,
      plan: all("plan").at(-1)!,
      measured: all("measured").at(-1)!,
      problem: all("problem").at(-1)?.issues[0],
    };
  };
  const want = async (sound: SongSound, ...indexes: number[]) => {
    const pieces = sound.parts.map(({ piece }) => piece);
    await make({ type: "want", sections: indexes.map((index) => ({ index, pieces })) });
    return all("section");
  };
  return { load, want, make, answers, all, renderSection };
}
/** 10 seconds: two whole sections and a half. */
const LONG = SONG.replace("duration: 1\n", "duration: 10\n");

describe("the sound maker", () => {
  it("makes every part once, then only the parts that change", async () => {
    const { load } = setup();
    expect((await load(SONG)).made).toEqual(["a", "b", "c"]);
    expect((await load(`${SONG}# a comment\n`)).made).toEqual([]);
    const one = SONG.replace('"x..."', '"xx.."');
    expect((await load(one)).made).toContain("b");
    // Undo brings back what is still known.
    expect((await load(SONG)).made).toEqual([]);
  });

  it("names the sound of a part, and the name changes only with the sound", async () => {
    const { load } = setup();
    const names = async (text: string) => (await load(text)).plan.sound.parts.map(({ piece }) => piece);
    const first = await names(SONG);
    expect(new Set(first).size).toBe(3);
    expect(await names(SONG.replace("gain: 0.5, pan: -1", "gain: 2, pan: 0"))).toEqual(first);
    expect(await names(SONG.replace("id: a,", "id: a, mute: true,"))).toEqual(first);
    const shared = await names(SONG.replace("[1, 0.5]", "[1, 0.2]"));
    expect(shared.map((name, i) => name === first[i])).toEqual([false, false, true]);
    const seeded = await names(SONG.replace("id: c,", "id: c, seed: 5,"));
    expect(seeded.map((name, i) => name === first[i])).toEqual([true, true, false]);
    const other = setup();
    expect((await other.load(SONG)).plan.sound.parts[0]!.piece).not.toBe(first[0]);
  });

  it("sends the engine's notes before any sound", async () => {
    const { load, answers } = setup();
    const { plan } = await load(SONG);
    expect(answers[0]).toBe(plan);
    expect(plan.sound.notes).toEqual(real.plan(real.parse(SONG).score!).notes);
    expect(plan.sound).toMatchObject({ duration: 1, version: 1 });
    const muted = (await load(SONG.replace("id: a,", "id: a, mute: true,"))).plan.sound;
    expect(muted.parts[0]).toMatchObject({ id: "a", gain: 0 });
    expect(muted.notes).toEqual(plan.sound.notes);
  });

  it("gives sections that join into what the engine makes of the whole song", async () => {
    const { load, want } = setup();
    const { sound } = (await load(LONG)).plan;
    const sections = await want(sound, 0, 1, 2);
    const { score } = real.parse(LONG);
    expect(sections.map(({ section }) => section.index)).toEqual([0, 1, 2]);
    for (const { id, piece } of sound.parts) {
      const joined = sections.flatMap(({ section }) => [
        ...section.pieces.find((own) => own.piece === piece)!.samples,
      ]);
      const whole = real.renderSection(score!, id, 0, 10 * 48_000).samples;
      expect(Buffer.compare(Buffer.from(Float32Array.from(joined).buffer), Buffer.from(whole.buffer))).toBe(
        0,
      );
    }
  });

  it("makes first what is asked for, and a jump replaces what was asked before", async () => {
    const { make, want, all } = setup();
    const load = make({ type: "load", version: 1, text: LONG });
    while (!all("plan").length) await new Promise((resolve) => setTimeout(resolve, 1));
    const { sound } = all("plan")[0]!;
    const first = want(sound, 1, 0);
    const second = want(sound, 2);
    await Promise.all([load, first, second]);
    expect(all("section").map(({ section }) => section.index)).toEqual([2]);
    // Everything was measured all the same, once.
    expect(all("measured").at(-1)).toMatchObject({ complete: true, level: { exact: true } });
    expect(all("making")).toHaveLength(9);
  });

  it("makes only the part that changed, where the song plays", async () => {
    const { load, want, all, answers, make, renderSection } = setup();
    await want((await load(LONG)).plan.sound, 0, 1);
    renderSection.mockClear();
    answers.length = 0;
    const loading = make({ type: "load", version: 2, text: LONG.replace('"x..."', '"xx.."') });
    while (!all("plan").length) await new Promise((resolve) => setTimeout(resolve, 1));
    const { piece } = all("plan")[0]!.sound.parts[1]!;
    await make({ type: "want", sections: [{ index: 1, pieces: [piece] }] });
    await loading;
    const until = answers.findIndex((answer) => answer.type === "section");
    const before = answers.slice(0, until).filter((answer) => answer.type === "making");
    // At most one piece of other work was under way when the wish arrived.
    expect(before.length).toBeLessThanOrEqual(2);
    expect(before.at(-1)).toMatchObject({ part: "b" });
    expect(all("section")[0]!.section.pieces.map((own) => own.piece)).toEqual([piece]);
  });

  it("makes nothing for volume and position in what is near, but works out the new level", async () => {
    const { load, want } = setup();
    const before = await load(SONG);
    await want(before.plan.sound, 0);
    const { made, measured } = await load(SONG.replace("gain: 0.5, pan: -1", "gain: 2, pan: 0"));
    expect(made).toEqual([]);
    expect(measured.level.peak).toBeGreaterThan(before.measured.level.peak);
    expect(measured.level.alone).toEqual(before.measured.level.alone);
  });

  it("never expects less than a louder mix can reach, before it was measured", async () => {
    const { load } = setup();
    const loud = LONG.replace("gain: 0.5", "gain: 4");
    const quiet = await load(LONG);
    const { plan, measured } = await load(loud);
    expect(plan.level).toMatchObject({ exact: false });
    expect(measured.level.peak).toBeGreaterThan(quiet.measured.level.peak);
    expect(plan.level.peak).toBeGreaterThanOrEqual(measured.level.peak);
    // Quieter again: the old level stays until it is certain. This mix is still known.
    expect((await load(LONG)).plan.level).toEqual(quiet.measured.level);
  });

  it("finds the same loudest moment and energy as an export, step by step", async () => {
    const { load, all } = setup();
    const text = LONG.replace("gain: 0.5", "gain: 4")
      .replace("id: b,", "id: b, gain: 4, pan: 0.3,")
      .replace("id: c,", "id: c, mute: true,");
    const { measured } = await load(text);
    const { warnings, timing } = await renderScore(real.parse(text).score!);
    const db = Number(/([\d.]+) dB/.exec(warnings.find((w) => w.code === "LEVEL_REDUCED")!.message)![1]);
    expect(20 * Math.log10(measured.level.peak / 0.98)).toBeCloseTo(db, 1);
    expect(measured).toMatchObject({ complete: true, level: { exact: true } });
    const { mix, parts } = measured.energy;
    for (const id of ["a", "b", "c"]) expect([...parts[id]!]).toEqual(timing.energy.parts[id]);
    expect(parts.c!.every((value) => value === 0)).toBe(true);
    expect(mix).toHaveLength(timing.energy.mix.length);
    for (const [i, value] of mix.entries())
      expect(Math.abs(value - timing.energy.mix[i]!)).toBeLessThan(0.0011);
    // It got better on the way, and the loudest moment never went down again.
    const steps = all("measured");
    expect(steps.length).toBeGreaterThan(1);
    expect(steps.filter((step) => step.complete)).toHaveLength(1);
    expect(loudest([])).toBe(0);
  });

  it("measures the parts that are heard alone", async () => {
    const { load } = setup();
    const { measured, plan } = await load(LONG, ["b"]);
    expect(plan.sound.solo).toEqual(["b"]);
    const { samples } = real.renderSection(real.parse(LONG).score!, "b", 0, 10 * 48_000);
    const [left] = [Math.SQRT2 * Math.cos(Math.PI / 4)];
    const alone = samples.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
    expect(measured.level.soloPeak).toBeCloseTo(alone * left, 6);
    expect(measured.level.soloPeak).toBeLessThan(measured.level.peak);
  });

  it("drops waiting work when a newer change arrives", async () => {
    const { make, all, renderSection } = setup();
    const texts = [1, 2, 3].map((seed) => SONG.replace("seed: 1", `seed: ${seed}`));
    await Promise.all(texts.map((text, i) => make({ type: "load", version: i + 1, text })));
    expect(all("plan").map((answer) => answer.version)).toEqual([3]);
    expect(renderSection.mock.calls).toHaveLength(3);
  });

  it("explains mistakes, also in formulas and in how they play, and then goes on", async () => {
    const { load, want } = setup();
    const { sound } = (await load(SONG)).plan;
    const code = async (text: string) => (await load(text)).problem;
    expect(await code(SONG.replace("duration: 1", "duration: 999"))).toMatchObject({ line: 3 });
    expect(await code(SONG.replace("0.5]", '"2 *"]'))).toMatchObject({
      line: 6,
      path: "sounds.soft.partials[1]",
    });
    expect(await code(SONG.replace("0.5]", '"1 / 0"]'))).toMatchObject({ message: expect.any(String) });
    // The page can still get the earlier song.
    expect((await want(sound, 0)).at(-1)!.section.pieces).toHaveLength(3);
    expect(await load(SONG)).toMatchObject({ problem: undefined, made: [] });
  });

  it("never passes on damaged audio", async () => {
    for (const bad of [NaN, Infinity]) {
      const section = { samples: new Float32Array([0, bad, 0]), peak: 0, power: [0] };
      const { load, all } = setup({ renderSection: () => section });
      expect((await load(SONG)).problem).toMatchObject({ message: expect.stringContaining('"a"') });
      expect(all("section")).toEqual([]);
    }
  });

  it("makes one note of a sound that is not in the song, before and after the song", async () => {
    const { load, make, answers } = setup();
    const { score } = parseScore(SONG);
    const request = { type: "note", id: 1, name: "soft", pitch: 60, hold: 0.5, score: score! } as const;
    const soft = score!.sounds.soft! as Extract<Sound, { kind: "additive" }>;
    const wanted = { pitch: 60, velocity: 0.8, duration: 0.5 };
    await make({ ...request, sound: soft });
    expect(answers.at(-1)).toMatchObject({ id: 1, issues: [] });
    expect((answers.at(-1) as NoteAnswer).samples).toEqual(real.renderNote(score!, "soft", wanted));
    await load(SONG);
    await make({ ...request, sound: { ...soft, partials: [0.2] } });
    const changed = (answers.at(-1) as NoteAnswer).samples!;
    expect(changed.length).toBeGreaterThan(24_000);
    expect(changed).not.toEqual(real.renderNote(score!, "soft", wanted));
  });

  it.each([
    ["2 *", "The formula ends too early."],
    ["2 * tt", 'Unknown name "tt" at character 5.'],
    ["1 / 0", "divides by zero 0.000 s into a note"],
    ["1 / (t - 0.25)", "outside -10 to 10, 0.151 s into a note"],
    ["1".repeat(257), "The formula is too long."],
  ])("says what is wrong with the formula %s, and where", async (formula, message) => {
    const { make, answers } = setup();
    const { score } = parseScore(SONG);
    const sound: Sound = { ...score!.sounds.soft!, kind: "additive", partials: [1, formula] };
    // Another sound with a mistake does not get in the way.
    score!.sounds.other = { ...sound, partials: ["("] };
    await make({ type: "note", id: 1, name: "soft", sound, pitch: 60, hold: 0.5, score: score! });
    expect(answers.at(-1)).toMatchObject({
      samples: null,
      issues: [{ path: "sounds.soft.partials[1]", message: expect.stringContaining(message) }],
    });
  });
});

// US-84
describe("effects", () => {
  /** 40 seconds: ten sections. */
  const song = (effects: string, duration = 40) =>
    SONG.replace("duration: 1\n", `duration: ${duration}\n`).replace(
      "id: b,",
      `id: b, effects: [${effects}],`,
    );
  const ECHO = "{ kind: echo, time: 0.75, feedback: 0.6 }";
  const ROOM = "{ kind: reverb, size: 0.3 }";
  const whole = (text: string) => real.renderSection(real.parse(text).score!, "b", 0, 300 * 48_000).samples;
  const samplesOf = ({ section }: Answer<"section">, sound: SongSound) =>
    section.pieces.find((own) => own.piece === sound.parts[1]!.piece)!.samples;
  /** The largest difference from the whole part, in decibels below its loudest moment. */
  function difference(all: Float32Array, index: number, samples: Float32Array) {
    const most = all.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
    const at = index * 192_000;
    const off = samples.reduce((max, value, i) => Math.max(max, Math.abs(value - all[at + i]!)), 1e-12);
    return 20 * Math.log10(off / most);
  }
  const sectionsMade = (calls: unknown[][]) => calls.map(([, id, from]) => `${id} ${Number(from) / 192_000}`);

  it("sound like the whole part, one after the other and after a jump", async () => {
    const { load, want } = setup();
    const text = song(`${ECHO}, ${ROOM}`);
    const { sound } = (await load(text)).plan;
    const all = whole(text);
    for (const answer of await want(sound, 7, 0, 1, 2, 5))
      expect(difference(all, answer.section.index, samplesOf(answer, sound))).toBeLessThan(-90);
  });

  it("measure like an export", async () => {
    const { load } = setup();
    const text = song(`${ECHO}, ${ROOM}`, 10);
    const { measured } = await load(text);
    const { timing } = await renderScore(real.parse(text).score!);
    for (const [i, value] of timing.energy.parts.b!.entries())
      expect(Math.abs(measured.energy.parts.b![i]! - value)).toBeLessThan(0.0011);
  });

  it("do not make the part's own sound again when they change, move or are bypassed", async () => {
    const { load, want, renderSection, all } = setup();
    const near = async (text: string) => {
      const { sound } = (await load(text)).plan;
      renderSection.mockClear();
      const sections = await want(sound, 3);
      return { sound, answer: sections.at(-1)!, calls: sectionsMade(renderSection.mock.calls) };
    };
    await near(song(""));
    const first = await near(song(`${ECHO}, ${ROOM}`));
    renderSection.mockClear();
    for (const effects of [
      `${ECHO.replace("0.6", "0.5")}, ${ROOM}`,
      `${ROOM}, ${ECHO}`,
      `${ECHO.replace("}", ", bypass: true }")}, ${ROOM}`,
    ]) {
      const { made } = await load(song(effects));
      // The others may be needed again, to measure the new mix.
      expect(made).not.toContain("b");
      const { answer, sound } = await near(song(effects));
      expect(sound.parts[1]!.piece).not.toBe(first.sound.parts[1]!.piece);
      expect(sound.parts[0]!.piece).toBe(first.sound.parts[0]!.piece);
      expect(difference(whole(song(effects)), 3, samplesOf(answer, sound))).toBeLessThan(-90);
    }
    // All bypassed is the same sound as none, so it is known already.
    const off = await load(song(ECHO.replace("}", ", bypass: true }")));
    expect(off.plan.sound.parts[1]!.piece).toBe((await load(song(""))).plan.sound.parts[1]!.piece);
    expect(all("problem")).toEqual([]);
  });

  it("let a newer wish go before a long echo that is being prepared", async () => {
    const { make, want, all, renderSection } = setup();
    const text = song("{ kind: echo, time: 4, feedback: 0.9 }", 300);
    const loading = make({ type: "load", version: 1, text });
    while (!all("plan").length) await new Promise((resolve) => setTimeout(resolve, 1));
    const { sound } = all("plan")[0]!;
    const late = make({ type: "want", sections: [{ index: 70, pieces: [sound.parts[1]!.piece] }] });
    while (renderSection.mock.calls.length < 5) await new Promise((resolve) => setTimeout(resolve, 0));
    const calls = renderSection.mock.calls.length;
    const answers = want(sound, 0);
    while (!all("section").length) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(all("section")[0]!.section.index).toBe(0);
    // The three parts there, and what was under way.
    expect(renderSection.mock.calls.length - calls).toBeLessThanOrEqual(6);
    await make({ type: "load", version: 2, text: SONG });
    await Promise.all([loading, late, answers]);
  });
});

describe("the sound client", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function client() {
    const workers: (WorkerLike & { posted: unknown[]; stopped: boolean })[] = [];
    const plans: number[] = [];
    const sections: number[] = [];
    const problems: string[] = [];
    const fine = vi.fn();
    const it = new SoundClient(
      {
        plan: (sound) => plans.push(sound.version),
        section: (_, version) => sections.push(version),
        measured: () => {},
        problem: ([issue]) => problems.push(issue!.message),
        fine,
      },
      () => {
        const worker = {
          posted: [] as unknown[],
          stopped: false,
          postMessage: (message: unknown) => void worker.posted.push(message),
          terminate: () => void (worker.stopped = true),
          onmessage: null,
          onerror: null,
        };
        workers.push(worker);
        return worker;
      },
    );
    const answer = (data: unknown) => workers.at(-1)!.onmessage!({ data } as MessageEvent<SoundAnswer>);
    return { it, workers, plans, sections, problems, fine, answer };
  }

  it("names the part that is stuck, and starts a new worker with the next change", () => {
    const { it, workers, problems, answer } = client();
    it.load("one");
    vi.advanceTimersByTime(9000);
    answer({ type: "making", version: 1, part: "bells" });
    vi.advanceTimersByTime(9000);
    expect(problems).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(problems).toEqual(['Making the sound took too long in the part "bells".']);
    expect(workers[0]!.stopped).toBe(true);
    it.load("two");
    expect(workers).toHaveLength(2);
    expect(workers[1]!.posted).toEqual([{ type: "load", version: 2, text: "two", solo: [] }]);
    answer({ type: "plan", version: 2, sound: { version: 2 } });
    vi.advanceTimersByTime(60_000);
    it.want([]);
    answer({ type: "making", version: 2, part: "bells" });
    answer({ type: "section", version: 2, section: {} });
    vi.advanceTimersByTime(60_000);
    expect(problems).toHaveLength(1);
  });

  it("makes the last good song again after one that got stuck, and keeps the problem", () => {
    const { it, workers, plans, problems, fine, answer } = client();
    it.load("good", ["a"]);
    answer({ type: "measured", version: 1, complete: true });
    expect(fine).toHaveBeenCalledTimes(1);
    it.load("bad");
    vi.advanceTimersByTime(10_000);
    expect(problems).toHaveLength(1);
    expect(workers[1]!.posted).toEqual([{ type: "load", version: 3, text: "good", solo: ["a"] }]);
    answer({ type: "plan", version: 3, sound: { version: 3 } });
    answer({ type: "section", version: 3, section: {} });
    expect(plans).toEqual([3]);
    expect(fine).toHaveBeenCalledTimes(1);
    // If that one stops too, there is nothing left to go back to.
    workers[1]!.onerror!({} as ErrorEvent);
    expect(workers).toHaveLength(2);
  });

  it("reports a worker that stops working", () => {
    const { it, workers, problems } = client();
    it.load("one");
    workers[0]!.onerror!({} as ErrorEvent);
    expect(problems).toEqual(["The sound stopped working."]);
    expect(workers[0]!.stopped).toBe(true);
  });

  it("keeps a problem while the page gets sections of an earlier version", () => {
    const { it, fine, problems, sections, answer } = client();
    it.load("bad");
    answer({ type: "problem", version: 1, issues: [{ message: "no" }] });
    answer({ type: "section", version: 1, section: {} });
    expect([problems, sections]).toEqual([["no"], [1]]);
    expect(fine).not.toHaveBeenCalled();
    it.load("better");
    answer({ type: "section", version: 2, section: {} });
    expect(fine).toHaveBeenCalledTimes(1);
  });

  it("gives each note to who asked for it, and lets nobody wait for a stopped worker", async () => {
    const { it, workers, answer } = client();
    const request = { name: "a" } as NoteRequest;
    const [one, two, three] = [it.note(request), it.note(request), it.note(request)];
    expect(workers).toHaveLength(1);
    const samples = new Float32Array([1]);
    answer({ type: "note", id: 2, samples, issues: [] });
    answer({ type: "note", id: 1, samples: null, issues: [{ message: "no" }] });
    expect(await two).toEqual({ samples, issues: [] });
    expect(await one).toEqual({ samples: null, issues: [{ message: "no" }] });
    workers[0]!.onerror!({} as ErrorEvent);
    expect(await three).toEqual({ samples: null, issues: [] });
  });

  it("tells when the notes asked for so far were answered", async () => {
    const { it, answer } = client();
    const done = vi.fn();
    it.whenAnswered(done);
    expect(done).toHaveBeenCalledTimes(1);
    const used = it.note({ name: "a" } as NoteRequest).then(() => expect(done).toHaveBeenCalledTimes(1));
    it.whenAnswered(done);
    vi.advanceTimersByTime(100);
    expect(done).toHaveBeenCalledTimes(1);
    answer({ type: "note", id: 1, samples: null, issues: [] });
    void it.note({ name: "b" } as NoteRequest);
    await used;
    vi.advanceTimersByTime(20);
    expect(done).toHaveBeenCalledTimes(2);
  });

  it("ignores old problems and plans, but not old sections, which parts may still use", () => {
    const { it, plans, sections, problems, answer } = client();
    it.load("one");
    it.load("two");
    answer({ type: "problem", version: 1, issues: [{ message: "old" }] });
    answer({ type: "plan", version: 1, sound: { version: 1 } });
    answer({ type: "section", version: 1, section: {} });
    expect([problems, plans, sections]).toEqual([[], [], [1]]);
    answer({ type: "problem", version: 2, issues: [{ message: "new" }] });
    expect(problems).toEqual(["new"]);
  });
});

it("keeps the sections near the marker, and those of a repeated range", () => {
  const sound = { duration: 300 } as SongSound;
  expect(sectionsFor(sound, 0, null)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(sectionsFor(sound, 50, null)).toEqual([12, 13, 14, 15, 16, 17, 11]);
  // The fade-in of a pass that starts at a join needs the section before it first.
  expect(sectionsFor(sound, 48, null).slice(0, 2)).toEqual([12, 11]);
  expect(sectionsFor(sound, 299, null)).toEqual([74, 73]);
  // Where the range starts again comes soon after what is heard now.
  expect(sectionsFor(sound, 26, { from: 10, to: 30 })).toEqual([6, 7, 2, 3, 4, 5]);
  expect(sectionsFor(sound, 50, { from: 4, to: 100 })).toEqual([12, 13, 14, 15, 16, 17, 1, 0, 2, 11]);
  expect(sectionsFor(sound, 125, { from: 0, to: 8 })).toEqual([31, 32, 33, 34, 35, 36, 30]);
  expect(sectionsFor({ duration: 1 } as SongSound, 0, { from: 0, to: 1 })).toEqual([0]);
});

it("converts between beats and seconds, also when the tempo changes", () => {
  const sound = { duration: 3.25, endBeat: 4.5, beatTimes: [0, 0.5, 1, 2, 3] } as SongSound;
  const pairs = [
    [0, 0],
    [1, 0.5],
    [2.5, 1.5],
    [4, 3],
    [4.5, 3.25],
  ] as const;
  for (const [beat, time] of pairs) {
    expect(timeAt(sound, beat)).toBeCloseTo(time, 9);
    expect(beatAt(sound, time)).toBeCloseTo(beat, 9);
  }
  expect(timeAt(sound, 99)).toBe(3.25);
  expect(beatAt(sound, 99)).toBeGreaterThanOrEqual(4.5);
});

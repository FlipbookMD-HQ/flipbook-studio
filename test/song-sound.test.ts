import fs from "node:fs";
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
import { beatAt, timeAt } from "../src/ui/song/player.js";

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

function setup(change: Partial<Engine> = {}) {
  const answers: SoundAnswer[] = [];
  const renderPart = vi.fn(real.renderPart);
  const make = createSoundMaker({ ...real, renderPart, ...change }, (answer) => void answers.push(answer));
  let version = 0;
  const load = async (text: string) => {
    renderPart.mockClear();
    await make({ type: "load", version: ++version, text });
    const last = answers.at(-1)!;
    return {
      answer: last,
      made: renderPart.mock.calls.map(([, id]) => id),
      sent:
        last.type === "sound" ? last.sound.parts.filter((part) => part.samples).map((part) => part.id) : [],
    };
  };
  return { load, make, answers, renderPart };
}

describe("the sound maker", () => {
  it("makes every part once, then only the parts that change", async () => {
    const { load } = setup();
    expect(await load(SONG)).toMatchObject({ made: ["a", "b", "c"], sent: ["a", "b", "c"] });
    expect(await load(`${SONG}# a comment\n`)).toMatchObject({ made: [], sent: [] });
    const one = SONG.replace('"x..."', '"xx.."');
    expect(await load(one)).toMatchObject({ made: ["b"], sent: ["b"] });
    const shared = one.replace("[1, 0.5]", "[1, 0.2]");
    expect(await load(shared)).toMatchObject({ made: ["a", "b"], sent: ["a", "b"] });
    expect(await load(shared.replace("seed: 1", "seed: 2"))).toMatchObject({ made: ["a", "b", "c"] });
  });

  it("sends the engine's notes, and keeps a muted part ready but silent", async () => {
    const { load } = setup();
    const before = ((await load(SONG)).answer as { sound: SongSound }).sound;
    expect(before.notes).toEqual(real.plan(real.parse(SONG).score!).notes);
    const { made, answer } = await load(SONG.replace("id: a,", "id: a, mute: true,"));
    const after = (answer as { sound: SongSound }).sound;
    expect(made).toEqual([]);
    expect(after.parts[0]).toMatchObject({ id: "a", gain: 0 });
    expect(after.notes).toEqual(before.notes);
    expect(after.peak).not.toBe(before.peak);
  });

  it("makes only the part with a new seed", async () => {
    const { load } = setup();
    await load(SONG);
    expect(await load(SONG.replace("id: c,", "id: c, seed: 5,"))).toMatchObject({ made: ["c"], sent: ["c"] });
  });

  it("makes nothing for volume and position, but works out the new level", async () => {
    const { load } = setup();
    const before = (await load(SONG)).answer as { sound: SongSound };
    const { made, sent, answer } = await load(SONG.replace("gain: 0.5, pan: -1", "gain: 2, pan: 0"));
    expect({ made, sent }).toEqual({ made: [], sent: [] });
    const { sound } = answer as { sound: SongSound };
    expect(sound.parts[0]).toEqual({ id: "a", gain: 2, pan: 0, peak: expect.any(Number) });
    expect(sound.peak).toBeGreaterThan(before.sound.peak);
  });

  it("gives the same sound for a part as the engine does with the whole song", async () => {
    const { load } = setup();
    const { sound } = (await load(SONG)).answer as { sound: SongSound };
    const { score } = real.parse(SONG);
    for (const { id, samples } of sound.parts) expect(samples).toEqual(real.renderPart(score!, id));
  });

  it("finds the same loudest moment as an export", async () => {
    const { load } = setup();
    const text = SONG.replace("gain: 0.5", "gain: 4").replace("id: b,", "id: b, gain: 4, pan: 0.3,");
    const { sound } = (await load(text)).answer as { sound: SongSound };
    const { warnings } = await renderScore(real.parse(text).score!);
    expect(warnings.map((warning) => warning.code)).toContain("LEVEL_REDUCED");
    const db = Number(/([\d.]+) dB/.exec(warnings.find((w) => w.code === "LEVEL_REDUCED")!.message)![1]);
    expect(20 * Math.log10(sound.peak / 0.98)).toBeCloseTo(db, 1);
    expect(loudest([])).toBe(0);
  });

  it("drops waiting work when a newer change arrives, and still sends all that changed", async () => {
    const { make, answers, renderPart } = setup();
    const texts = [SONG, SONG.replace("seed: 1", "seed: 2"), SONG.replace("seed: 1", "seed: 3")];
    await Promise.all(texts.map((text, i) => make({ type: "load", version: i + 1, text })));
    const sounds = answers.filter((answer) => answer.type === "sound");
    expect(sounds.map((answer) => answer.version)).toEqual([3]);
    expect(sounds[0]!.sound.parts.every((part) => part.samples)).toBe(true);
    expect(renderPart.mock.calls.length).toBeLessThan(6);
  });

  it("explains mistakes, also in formulas and in how they play, and then goes on", async () => {
    const { load } = setup();
    await load(SONG);
    const code = async (text: string) => {
      const { answer } = await load(text);
      return answer.type === "problem" ? answer.issues[0] : answer.type;
    };
    expect(await code(SONG.replace("duration: 1", "duration: 99"))).toMatchObject({ line: 3 });
    expect(await code(SONG.replace("0.5]", '"2 *"]'))).toMatchObject({
      line: 6,
      path: "sounds.soft.partials[1]",
    });
    expect(await code(SONG.replace("0.5]", '"1 / 0"]'))).toMatchObject({ message: expect.any(String) });
    expect(await load(SONG)).toMatchObject({ answer: { type: "sound" }, sent: [] });
  });

  it("never passes on damaged audio", async () => {
    for (const bad of [NaN, Infinity]) {
      const { load } = setup({ renderPart: () => new Float32Array([0, bad, 0]) });
      const { answer } = await load(SONG);
      expect(answer).toMatchObject({
        type: "problem",
        issues: [{ message: expect.stringContaining('"a"') }],
      });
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

describe("the sound client", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function client() {
    const workers: (WorkerLike & { posted: unknown[]; stopped: boolean })[] = [];
    const sounds: SongSound[] = [];
    const problems: string[] = [];
    const it = new SoundClient(
      { sound: (sound) => sounds.push(sound), problem: ([issue]) => problems.push(issue!.message) },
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
    return { it, workers, sounds, problems, answer };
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
    answer({ type: "sound", version: 2, sound: {} });
    vi.advanceTimersByTime(60_000);
    expect(problems).toHaveLength(1);
  });

  it("reports a worker that stops working", () => {
    const { it, workers, problems } = client();
    it.load("one");
    workers[0]!.onerror!({} as ErrorEvent);
    expect(problems).toEqual(["The sound stopped working."]);
    expect(workers[0]!.stopped).toBe(true);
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

  it("ignores old problems but not old sounds, whose parts are sent only once", () => {
    const { it, sounds, problems, answer } = client();
    it.load("one");
    it.load("two");
    answer({ type: "problem", version: 1, issues: [{ message: "old" }] });
    answer({ type: "sound", version: 1, sound: {} });
    expect([problems.length, sounds.length]).toEqual([0, 1]);
    answer({ type: "problem", version: 2, issues: [{ message: "new" }] });
    expect(problems).toEqual(["new"]);
  });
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

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { renderScore } from "@flipbook-md/score";
import { main as scoreCli } from "@flipbook-md/score/cli";
import { createEngine, parseScore, type PartAudio, readWav } from "@flipbook-md/score/browser";
import { AuthStore } from "../src/server/auth/store.js";
import { SettingsStore } from "../src/server/settings.js";
import { CSRF_HEADER } from "../src/shared/api.js";
import { trackOf } from "../src/shared/video.js";
import { RecordingProblem } from "../src/ui/song/audio-files.js";
import { SongDocument } from "../src/ui/song/document.js";
import { wavOf } from "../src/ui/song/import-audio.js";
import { copyPart, renamePart } from "../src/ui/song/parts.js";
import {
  addRecordingPart,
  moveRecording,
  partName,
  setRecording,
  spanOf,
  startGain,
  trimRecording,
} from "../src/ui/song/recording.js";
import { createSoundMaker, SECTION, type SoundAnswer } from "../src/ui/song/sound.js";
import { sourcesFor } from "../src/ui/video/animations.js";
import { headers, makeApp, PORT, tempDir, write } from "./helpers.js";
import { wavFile } from "./support/wav.js";

// US-66: recordings in a song.

const wasm = await fs.readFile(fileURLToPath(import.meta.resolve("@flipbook-md/score/engine.wasm")));
const engine = await createEngine(wasm);
const SONG = `version: 1
seed: 1
duration: 10
scale: { root: A2, mode: minor }
tempo: [{ beat: 0, bpm: 120 }]
parts:
  - { id: bass, rhythm: { rule: steps, pattern: "x..." }, melody: { rule: markov } }
  - id: voice
    audio: { src: assets/voice.wav, at: 7, from: 0.25 }
    effects: [{ kind: echo, time: 0.5 }]
`;
const VOICE = wavFile({ seconds: 3 });
const steady = [{ beat: 0, bpm: 120, curve: "step" as const }];

describe("placing a recording", () => {
  const audio: PartAudio = { src: "a.wav", at: 4, from: 1 };

  it("covers as many beats as the tempo gives it, and ends with the song", () => {
    expect(spanOf(audio, steady, 5, 40)).toEqual({ from: 4, to: 12 });
    expect(spanOf(audio, [{ beat: 0, bpm: 60, curve: "step" }], 5, 40)).toEqual({ from: 4, to: 8 });
    expect(spanOf({ ...audio, to: 2 }, steady, null, 40)).toEqual({ from: 4, to: 6 });
    expect(spanOf(audio, steady, 5, 10)).toEqual({ from: 4, to: 10 });
    expect(spanOf(audio, steady, null, 10)).toEqual({ from: 4, to: 10 });
  });

  it("moves to whole beats inside the song", () => {
    expect(moveRecording(audio, 6.4, 20)).toEqual({ ...audio, at: 6 });
    expect(moveRecording(audio, -3, 20).at).toBe(0);
    expect(moveRecording(audio, 99, 20).at).toBe(19);
    expect(moveRecording(audio, 4.2, 20)).toBe(audio);
  });

  it("cuts both ends, and what is left stays at its time", () => {
    const cut = (edge: "from" | "to", beat: number, of = audio) => trimRecording(of, edge, beat, steady, 5);
    expect(cut("from", 6)).toEqual({ src: "a.wav", at: 6, from: 2 });
    expect(cut("to", 8)).toEqual({ ...audio, to: 3 });
    // Back to the end of the file, and to its start.
    expect(cut("to", 30, { ...audio, to: 3 })).toEqual(audio);
    expect(cut("from", 0)).toEqual({ src: "a.wav", at: 2, from: 0 });
    expect(cut("from", 3, { ...audio, from: 0.25 })).toEqual({ src: "a.wav", at: 3.5, from: 0 });
    // Something always stays.
    expect(cut("from", 30)).toBe(audio);
    expect(cut("to", 0).to).toBeCloseTo(1.05);
  });

  it("changes only the fields of the recording, in their usual order", () => {
    const { score } = parseScore(SONG);
    const old = score!.parts[1]!.audio!;
    const line = (next: PartAudio, text = SONG) =>
      /audio: (.*)/.exec(setRecording(text, 1, parseScore(text).score!.parts[1]!.audio!, next))![1];
    expect(line({ ...old, at: 3 })).toBe("{ src: assets/voice.wav, at: 3, from: 0.25 }");
    expect(line({ ...old, to: 2 })).toBe("{ src: assets/voice.wav, at: 7, from: 0.25, to: 2 }");
    expect(line({ ...old, from: 0 })).toBe("{ src: assets/voice.wav, at: 7 }");
    const cut = SONG.replace("from: 0.25", "to: 2");
    expect(line({ ...old, from: 0.5, to: 2 }, cut)).toBe(
      "{ src: assets/voice.wav, at: 7, from: 0.5, to: 2 }",
    );
  });

  it("adds, copies and renames a part, and takes it back", () => {
    const doc = new SongDocument(SONG);
    const added = { id: "take", src: "assets/take.wav", at: 2, gain: 0.63 };
    expect(doc.edit((text, score) => addRecordingPart(text, score, added))).toBeNull();
    expect(doc.score.parts[2]).toMatchObject({ id: "take", gain: 0.63, audio: { src: added.src, at: 2 } });
    expect(doc.edit((text) => copyPart(text, 1, "voice-2"))).toBeNull();
    expect(doc.score.parts[2]!.audio).toEqual(doc.score.parts[1]!.audio);
    expect(doc.edit((text, score) => renamePart(text, score, 2, "choir"))).toBeNull();
    expect(doc.score.parts[2]).toMatchObject({ id: "choir" });
    expect(doc.score.parts[2]!.seedName).toBeUndefined();
    for (let i = 0; i < 3; i++) doc.undo();
    expect(doc.getState().text).toBe(SONG);
  });

  it("names a part after its file, and is never louder than the file", () => {
    expect(["My Voice (2).mp3", "Canção.wav", "01 take.wav", "声.wav", "a".repeat(60)].map(partName)).toEqual(
      [...["my-voice-2", "cancao", "recording-01-take", "recording", "a".repeat(24)]],
    );
    expect([startGain(1), startGain(0.5), startGain(0.01), startGain(0)]).toEqual([0.5, 1, 1, 1]);
  });

  it("gives a scene its loudness, and no notes", () => {
    const track = trackOf(parseScore(SONG).score!);
    expect(track).toMatchObject({ notes: ["bass"], energy: ["bass", "voice"] });
    expect(sourcesFor("scale", trackOf({ duration: 1, parts: [parseScore(SONG).score!.parts[1]!] }))).toEqual(
      [...["beat", "energy", "keys"]],
    );
  });

  it("writes a WAV file that Score reads", () => {
    const { samples } = readWav(wavOf(new Float32Array([0, 0.5, -0.5, 2, -2])));
    expect([...samples!]).toEqual([0, 0.5, -0.5, 32_767 / 32_768, -1]);
  });
});

describe("the sound of a recording", () => {
  type Answer<T extends SoundAnswer["type"]> = Extract<SoundAnswer, { type: T }>;
  function setup(files: Record<string, Buffer> = { "assets/voice.wav": VOICE }) {
    const answers: SoundAnswer[] = [];
    const loadFile = vi.fn((address: string) => {
      const file = files[address.replace("/files/", "")];
      if (!file)
        return Promise.reject(new RecordingProblem({ message: "The file is missing.", hint: "Hm." }));
      return Promise.resolve(new Blob([new Uint8Array(file)]));
    });
    const make = createSoundMaker(engine, (answer) => void answers.push(answer), loadFile);
    const all = <T extends SoundAnswer["type"]>(type: T) =>
      answers.filter((answer): answer is Answer<T> => answer.type === type);
    let version = 0;
    const load = (text: string) => make({ type: "load", version: ++version, text, files: "/files/" });
    return { load, make, all, files, loadFile };
  }

  it("plays the same samples as an export, also through an effect", async () => {
    const { load, make, all, loadFile } = setup();
    await load(SONG);
    const { piece } = all("plan")[0]!.sound.parts[1]!;
    await make({ type: "want", sections: [0, 1, 2].map((index) => ({ index, pieces: [piece] })) });
    const played = new Float32Array(3 * SECTION);
    for (const { section } of all("section")) played.set(section.pieces[0]!.samples, section.index * SECTION);

    const { score } = parseScore(SONG);
    const alone = { ...score!, parts: [{ ...score!.parts[1]!, pan: -1 }] };
    const whole = await renderScore(alone, { audio: async () => readWav(VOICE).samples! });
    const exported = whole.left;
    const most = (values: Float32Array) => values.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
    expect(most(played)).toBeGreaterThan(0.1);
    // The export can turn the whole song down.
    const scale = most(played) / most(exported);
    const wrong = exported.findIndex((value, i) => Math.abs(value * scale - played[i]!) > 1e-4);
    expect(wrong).toBe(-1);
    expect(loadFile).toHaveBeenCalledTimes(1);
    expect(all("measured").at(-1)!.complete).toBe(true);
    expect(Math.max(...all("measured").at(-1)!.energy.parts.voice!)).toBe(1);
  });

  it("tells how long it is, and how loud at every moment", async () => {
    const { load, all } = setup();
    await load(SONG);
    const [info] = all("recording");
    expect(info).toMatchObject({ src: "assets/voice.wav", duration: 3, problem: null });
    if (!info || info.problem) throw new Error("It has no wave.");
    expect(info.wave).toHaveLength(180);
    expect(info.wave[100]).toBeCloseTo(0.8, 2);
    expect(info.wave[0]).toBeLessThan(0.1);
  });

  it("explains a file that is missing or damaged, and tries again after a change", async () => {
    const { load, all, files } = setup({});
    await load(SONG);
    expect(all("plan")).toHaveLength(1);
    expect(all("problem").at(-1)!.issues[0]!.message).toBe("assets/voice.wav: The file is missing.");
    files["assets/voice.wav"] = VOICE.subarray(0, 9_000);
    await load(`${SONG}# again\n`);
    expect(all("problem").at(-1)!.issues[0]!.message).toMatch(/voice.wav: The end of the recording/);
    expect(all("recording").at(-1)!.problem).toMatchObject({ message: /end of the recording/ });
    files["assets/voice.wav"] = VOICE;
    const before = all("problem").length;
    await load(`${SONG}# and again\n`);
    expect(all("problem")).toHaveLength(before);
    expect(all("measured").at(-1)!.complete).toBe(true);
  });

  it("needs no file for a song that does not reach it", async () => {
    const { load, all } = setup({});
    await load(SONG.replace("duration: 10", "duration: 3"));
    expect(all("problem")).toEqual([]);
    expect(all("measured").at(-1)!.complete).toBe(true);
  });
});

describe("the files of a song", () => {
  const PROJECT = "version: 1\ntitle: With a voice\nscore: track.score.yml\nscenes: []\n";
  const idOf = (relative: string) => Buffer.from(relative).toString("base64url");
  const [MINE, LONE] = [idOf("mine"), idOf("lone.score.yml")];
  type Failure = { error: { code: string; message: string } };
  async function setup() {
    const root = await tempDir();
    const silent = SONG.slice(0, SONG.indexOf("  - id: voice"));
    await write(root, {
      ...{ "mine/project.yml": PROJECT, "mine/track.score.yml": silent, "lone.score.yml": silent },
      "clip/project.yml": PROJECT.replace("scenes: []", "scenes: [main.scene.yml]"),
      "clip/track.score.yml": silent,
      "clip/main.scene.yml":
        "version: 1\nduration: 2\nnodes:\n  - { id: a, type: text, space: 2d, text: A }\n",
    });
    const app = await makeApp(root);
    const url = (at: string) => `http://127.0.0.1:${PORT}/api${at}`;
    const add = async (id: string, name: string, data: Buffer, kind = "songs") => {
      const body = new FormData();
      body.append("file", new File([new Uint8Array(data)], name));
      const init = { method: "POST", headers: headers(), body };
      const response = await app.request(url(`/${kind}/${id}/files`), init);
      return { status: response.status, body: (await response.json()) as { src: string } & Failure };
    };
    const get = (id: string, src: string, kind = "songs") =>
      app.request(url(`/${kind}/${id}/files/${src}`), { headers: headers() });
    return { root, app, add, get, url };
  }

  it("stores a recording in the project, or beside a song without one", async () => {
    const { root, add, get } = await setup();
    for (const [id, dir, kind] of [
      [MINE, "mine", "songs"],
      [LONE, ".", "songs"],
      [idOf("clip"), "clip", "songs"],
    ] as const) {
      const { status, body } = await add(id, "My voice.wav", VOICE, kind);
      expect([status, body]).toEqual([201, { src: "assets/My-voice.wav" }]);
      expect((await fs.readFile(path.join(root, dir, body.src))).equals(VOICE)).toBe(true);
      const response = await get(id, body.src);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("audio/wav");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(Buffer.from(await response.arrayBuffer()).equals(VOICE)).toBe(true);
    }
    expect((await add(idOf("clip"), "other.wav", VOICE, "videos")).body.src).toBe("assets/other.wav");
    expect((await get(idOf("clip"), "assets/other.wav", "videos")).status).toBe(200);
    expect((await add(MINE, "My voice.wav", VOICE)).body.src).toBe("assets/My-voice.wav");
    expect((await add(MINE, "My voice.wav", wavFile({ seconds: 1 }))).body.src).toBe("assets/My-voice-2.wav");
  });

  it("gives only the recordings that the song uses", async () => {
    const { root, get } = await setup();
    await write(root, { "mine/secret.wav": "no", "mine/notes.txt": "no", "secret.wav": "no" });
    for (const src of ["secret.wav", "notes.txt", "track.score.yml", "..%2Fsecret.wav", "%2Fetc%2Fhosts"])
      expect((await get(MINE, src)).status, src).toBe(404);
    await write(root, { "mine/track.score.yml": SONG.replace("assets/voice.wav", "secret.wav") });
    expect((await get(MINE, "secret.wav")).status).toBe(200);
  });

  it("explains a file that cannot be used, and stores nothing", async () => {
    const { root, add } = await setup();
    const cases: [string, Buffer, number, string, RegExp][] = [
      ["a.mp3", VOICE, 415, "ASSET_UNSUPPORTED", /not a WAV file/],
      ["a.wav", Buffer.from("hello"), 422, "ASSET_DAMAGED", /not a WAV file/],
      ["a.wav", VOICE.subarray(0, 5_000), 422, "ASSET_DAMAGED", /end of the recording is missing/],
      ["a.wav", wavFile({ rate: 44_100 }), 422, "ASSET_DAMAGED", /44,100 samples a second/],
      ["a.wav", Buffer.alloc(100_000_001), 413, "ASSET_TOO_LARGE", /at most 100 MB/],
      ["a.wav", Buffer.alloc(106 * 1024 * 1024), 413, "ASSET_TOO_LARGE", /has more/],
    ];
    for (const [name, data, status, code, message] of cases) {
      const answer = await add(MINE, name, data);
      expect([answer.status, answer.body.error.code], name).toEqual([status, code]);
      expect(answer.body.error.message).toMatch(message);
    }
    await expect(fs.access(path.join(root, "mine/assets"))).rejects.toThrow();
  });

  const quiet = { out: () => {}, err: () => {} };
  it("exports the same audio as the command line, also for a song alone", async () => {
    const { root, app, add, url } = await setup();
    for (const [id, file] of [
      [MINE, "mine/track.score.yml"],
      [LONE, "lone.score.yml"],
    ] as const) {
      await add(id, "voice.wav", VOICE);
      await write(root, { [file]: SONG });
      const { hash } = (await (await app.request(url(`/songs/${id}`), { headers: headers() })).json()) as {
        hash: string;
      };
      const init = { method: "POST", headers: headers({ "content-type": "application/json" }) };
      const begun = await app.request(url(`/songs/${id}/export`), {
        ...init,
        body: JSON.stringify({ hash }),
      });
      const { jobId } = (await begun.json()) as { jobId: string };
      const events = await (await app.request(url(`/jobs/${jobId}/events`), { headers: headers() })).text();
      const built = /[\w./-]+track\.wav/.exec(events)?.[0];
      expect(built, `${JSON.stringify(jobId)} ${events}`).toBeDefined();
      const out = path.join(root, `cli-${id}`);
      expect(await scoreCli(["export", path.join(root, file), "--output", out], quiet)).toBe(0);
      const own = await fs.readFile(path.join(root, built!));
      expect(own.equals(await fs.readFile(path.join(out, "track.wav")))).toBe(true);
    }
  });

  it("lets a viewer listen, but not add", async () => {
    const { root } = await setup();
    await write(root, { "mine/track.score.yml": SONG, "lone.score.yml": SONG });
    for (const dir of ["mine/assets", "assets"]) {
      await fs.mkdir(path.join(root, dir));
      await fs.writeFile(path.join(root, dir, "voice.wav"), VOICE);
    }
    const config = await tempDir();
    const authStore = await AuthStore.open(config);
    const user = (username: string) => ({
      ...{ username, displayName: username, email: `${username}@team.local`, password: "password-1234" },
    });
    await authStore.setupAdmin(user("admin"));
    await authStore.createUser({ ...user("viewer"), role: "viewer" });
    await authStore.setDeckAccess(LONE, { mode: "allowlist", userIds: [] });
    const settings = await SettingsStore.open(config, () => {});
    const app = await makeApp(root, [], { mode: "team", host: "127.0.0.1", authStore, settings });
    const base = { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` };
    const login = await app.request(`http://127.0.0.1:${PORT}/api/auth/login`, {
      method: "POST",
      headers: { ...base, "content-type": "application/json" },
      body: JSON.stringify({ username: "viewer", password: "password-1234" }),
    });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const { csrfToken } = (await login.json()) as { csrfToken: string };
    const own = { ...base, cookie, [CSRF_HEADER]: csrfToken };
    const at = (id: string, rest = "") => `http://127.0.0.1:${PORT}/api/songs/${id}/files${rest}`;
    const get = async (id: string, headers: Record<string, string>) =>
      (await app.request(at(id, "/assets/voice.wav"), { headers })).status;
    expect(await get(MINE, own)).toBe(200);
    expect(await get(LONE, own)).toBe(403);
    expect(await get(MINE, base)).toBe(401);
    const body = new FormData();
    body.append("file", new File([new Uint8Array(VOICE)], "b.wav"));
    expect((await app.request(at(MINE), { method: "POST", headers: own, body })).status).toBe(403);
    expect(await fs.readdir(path.join(root, "mine/assets"))).toEqual(["voice.wav"]);
  });
});

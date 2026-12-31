import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createProject } from "@flipbook-md/motion";
import { main as motionCli } from "@flipbook-md/motion/cli";
import { main as scoreCli } from "@flipbook-md/score/cli";
import { SongExports } from "../src/server/song-exports.js";
import { exportEnv, VideoExports } from "../src/server/video-exports.js";
import type { ExportJob, JobEvent, VideoExportsInfo } from "../src/shared/api.js";
import { wavFile } from "./support/wav.js";
import { headers, makeApp, PORT, tempDir } from "./helpers.js";

// US-88: Studio makes the same videos as the CLI, and never leaves half of one behind.

// Without a graphics card, as on GitHub, every picture takes longer.
vi.setConfig({ testTimeout: 90_000 });

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const idOf = (relative: string) => Buffer.from(relative).toString("base64url");
const support = (name: string) => new URL(`./support/${name}.process.ts`, import.meta.url);
const quiet = { out: () => {}, err: () => {} };
const VIDEOS = ["main-9x16.mp4", "main-16x9.mp4"];
const SONG_FILES = ["beats.json", "track.mid", "track.wav"];

let example: string;
let SONG: string;
let SCENE: string;
beforeAll(async () => {
  example = path.join(await tempDir(), "example");
  await createProject(example, { title: "My clip" });
  SONG = await fs.readFile(path.join(example, "track.score.yml"), "utf8");
  const scene = await fs.readFile(path.join(example, "main.scene.yml"), "utf8");
  // Few pictures, so that a test is quick.
  SCENE = scene.replace(/^fps: .*$/m, "fps: 5").replace(/^duration: .*$/m, "duration: 1");
});

async function setup({
  scene = SCENE,
  song = SONG,
  names = ["clip"],
  program = undefined as URL | undefined,
} = {}) {
  const root = await tempDir();
  for (const name of names) {
    await fs.cp(example, path.join(root, name), { recursive: true });
    await fs.writeFile(path.join(root, name, "main.scene.yml"), scene);
    await fs.writeFile(path.join(root, name, "track.score.yml"), song);
    // The example comes with an exported track, which is older than the song here.
    await fs.rm(path.join(root, name, "build"), { recursive: true });
  }
  const logs: string[] = [];
  const songExports = new SongExports((line) => logs.push(line));
  const videoExports = new VideoExports((line) => logs.push(line), songExports, program);
  const app = await makeApp(root, logs, { songExports, videoExports });
  const api = (at: string, method = "GET", body?: unknown) =>
    app.request(`http://127.0.0.1:${PORT}/api${at}`, {
      method,
      headers: headers({ "content-type": "application/json" }),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const ask = (more: object = {}) => ({
    ...{ sceneHash: sha(scene), songHash: sha(song), formats: ["9x16", "16x9"], quality: "high" },
    ...more,
  });
  const post = (more: object = {}, name = "clip") => api(`/videos/${idOf(name)}/exports`, "POST", ask(more));
  const begin = async (more: object = {}, name = "clip") => {
    const response = await post(more, name);
    const body = (await response.json()) as { jobId: string };
    expect(response.status, JSON.stringify(body)).toBe(202);
    return body.jobId;
  };
  const events = async (job: string) =>
    [...(await (await api(`/jobs/${job}/events`)).text()).matchAll(/^data: *(.*)$/gm)].map(
      ([, data]) => JSON.parse(data!) as JobEvent,
    );
  const info = async () => (await (await api(`/videos/${idOf("clip")}/exports`)).json()) as VideoExportsInfo;
  const cancel = (job: string) => api(`/jobs/${job}`, "DELETE");
  const at = (...parts: string[]) => path.join(root, "clip", ...parts);
  const built = async () => (await fs.readdir(at("build")).catch(() => [])).sort();
  return { root, app, api, post, begin, events, info, cancel, at, built, logs };
}
/** Waits until the export is at a step. */
const reach = (app: { jobs: { get(id: string): ExportJob | null } }, job: string, step: string) =>
  expect.poll(() => app.jobs.get(job)?.progress.step, { interval: 5, timeout: 60_000 }).toBe(step);

describe("exporting a video", () => {
  it("makes the same files as the CLI, with the song as it is now", async () => {
    // US-66: with a recording.
    const voice = "  - { id: voice, audio: { src: assets/voice.wav, at: 1 } }\n";
    const song = `${SONG.replace(/seed: +\d+/, "seed: 4242").trimEnd()}\n${voice}`;
    const { root, begin, events, at, built, info } = await setup({ song });
    await fs.writeFile(at("assets/voice.wav"), wavFile({ seconds: 1 }));
    const all = await events(await begin());
    expect(all.at(-1)).toMatchObject({
      ...{ type: "done", outputDir: "clip/build" },
      files: VIDEOS.map((name) => `clip/build/${name}`),
    });
    const steps = all.flatMap((event) => (event.type === "progress" ? [event.step] : []));
    expect([...new Set(steps)]).toEqual(["song", "9x16", "16x9"]);
    expect(await built()).toEqual([...VIDEOS, ...SONG_FILES].sort());
    expect((await info()).job).toMatchObject({ state: "done", format: "scene" });

    await fs.cp(at(), path.join(root, "cli"), { recursive: true });
    await fs.rm(path.join(root, "cli/build"), { recursive: true });
    expect(await scoreCli(["export", path.join(root, "cli")], quiet)).toBe(0);
    expect(await motionCli(["export", path.join(root, "cli")], quiet)).toBe(0);
    for (const name of [...VIDEOS, ...SONG_FILES]) {
      const [mine, cli] = await Promise.all(
        [at("build", name), path.join(root, "cli/build", name)].map((f) => fs.readFile(f)),
      );
      expect(mine!.equals(cli!), name).toBe(true);
    }
  });

  it("makes one format in the smaller size, and keeps the other video", async () => {
    const { begin, events, at, built } = await setup();
    await events(await begin({ formats: ["16x9"] }));
    const large = (await fs.stat(at("build", VIDEOS[1]!))).size;
    await fs.writeFile(at("build", VIDEOS[0]!), "old");
    expect((await events(await begin({ formats: ["16x9"], quality: "small" }))).at(-1)).toMatchObject({
      files: ["clip/build/main-16x9.mp4"],
    });
    expect((await fs.stat(at("build", VIDEOS[1]!))).size).toBeLessThan(large);
    expect(await fs.readFile(at("build", VIDEOS[0]!), "utf8")).toBe("old");
    expect(await built()).toEqual([...VIDEOS, ...SONG_FILES].sort());
  });

  it("uses the saved version from its start, also when the project changes", async () => {
    const { app, begin, events, at } = await setup();
    await events(await begin({ formats: ["16x9"] }));
    const before = await fs.readFile(at("build", VIDEOS[1]!));
    const job = await begin({ formats: ["16x9"] });
    await reach(app, job, "16x9");
    await fs.writeFile(at("main.scene.yml"), "broken: [");
    await fs.rm(at("assets"), { recursive: true });
    expect((await events(job)).at(-1)).toMatchObject({ type: "done" });
    expect((await fs.readFile(at("build", VIDEOS[1]!))).equals(before)).toBe(true);
  });

  it("works without a song, with the timing that the scene names", async () => {
    const { root, begin, events, at, built } = await setup();
    await events(await begin({ formats: ["16x9"] }));
    const before = await fs.readFile(at("build", VIDEOS[1]!));
    await fs.rename(at("build"), at("out"));
    await fs.rm(at("track.score.yml"));
    await fs.writeFile(at("project.yml"), "version: 1\ntitle: My clip\nscenes: [main.scene.yml]\n");
    const scene = SCENE.replace("build/beats.json", "out/beats.json");
    await fs.writeFile(path.join(root, "clip/main.scene.yml"), scene);
    const job = await begin({ formats: ["16x9"], songHash: null, sceneHash: sha(scene) });
    expect((await events(job)).at(-1)).toMatchObject({ type: "done" });
    expect((await fs.readFile(at("build", VIDEOS[1]!))).equals(before)).toBe(true);
    expect(await built()).toEqual([VIDEOS[1]]);
  });
});

describe("before an export starts", () => {
  it("refuses other versions, mistakes and missing programs", async () => {
    const { post, at, built } = await setup();
    const answer = async (more: object) => {
      const response = await post(more);
      return { status: response.status, ...((await response.json()) as object) };
    };
    for (const more of [{ sceneHash: "x" }, { songHash: "x" }, { songHash: null }])
      expect(await answer(more)).toMatchObject({ status: 409, error: { code: "FILE_CONFLICT" } });
    expect(await answer({ formats: [] })).toMatchObject({ status: 422 });
    const broken = SCENE.replace("assets/robot.glb", "assets/nobody.glb");
    await fs.writeFile(at("main.scene.yml"), broken);
    expect(await answer({ sceneHash: sha(broken) })).toMatchObject({
      status: 422,
      error: { code: "SCENE_INVALID" },
    });
    expect(await built()).toEqual([]);

    const other = await setup({ program: support("no-ffmpeg") });
    const response = await other.post();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: "FFMPEG_MISSING", message: "Export needs ffmpeg. Run: brew install ffmpeg" },
    });
    expect((await other.info()).missing).toMatchObject([{ code: "FFMPEG_MISSING" }]);
    expect(await other.built()).toEqual([]);
  });

  it("does not follow a build folder out of the workspace", async () => {
    const { post, at } = await setup();
    const outside = await tempDir();
    await fs.symlink(outside, at("build"));
    expect((await post()).status).toBe(403);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("exports a project once at a time, and two projects at most", async () => {
    const names = ["clip", "two", "three"];
    const { api, app, post, begin, cancel, events } = await setup({
      names,
      scene: SCENE.replace("fps: 5", "fps: 60").replace("duration: 1", "duration: 8"),
    });
    const jobs = [await begin(), await begin({}, "two")];
    for (const name of ["clip", "three"]) {
      const response = await post({}, name);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: { code: "JOB_RUNNING" } });
    }
    // Its song shares the folder.
    const song = await api(`/songs/${idOf("clip")}/export`, "POST", { hash: sha(SONG) });
    expect(await song.json()).toMatchObject({ error: { code: "JOB_RUNNING" } });
    expect(app.jobs.latest(idOf("clip"))).toBeNull();
    expect(app.jobs.latest(idOf("clip"), "song")).toBeNull();
    for (const job of jobs) await cancel(job);
    for (const job of jobs) expect((await events(job)).at(-1)).toMatchObject({ type: "cancelled" });
    // Two requests that wait for the same cancelled export wake up together.
    const again = await begin();
    await cancel(again);
    const both = await Promise.all([post(), post()]);
    expect(both.map(({ status }) => status).sort()).toEqual([202, 409]);
    const { jobId } = (await both.find(({ status }) => status === 202)!.json()) as { jobId: string };
    await cancel(jobId);
    await events(jobId);
    const last = await begin({}, "three");
    await cancel(last);
    expect((await events(last)).at(-1)).toMatchObject({ type: "cancelled" });
  });

  it("does not pass on secret keys", () => {
    const env = {
      PATH: "/bin",
      HOME: "/me",
      LC_ALL: "C",
      OPENAI_API_KEY: "a",
      FLIPBOOK_STUDIO_TOKEN: "b",
      NODE_OPTIONS: "c",
    };
    expect(exportEnv(env)).toEqual({ PATH: "/bin", HOME: "/me", LC_ALL: "C" });
  });
});

describe("an export that ends early", () => {
  it.each(["song", "9x16", "16x9"])("leaves only complete files when it is cancelled at %s", async (step) => {
    const { app, begin, events, cancel, at, built } = await setup({
      scene: SCENE.replace("fps: 5", "fps: 30"),
    });
    await fs.mkdir(at("build"));
    for (const name of VIDEOS) await fs.writeFile(at("build", name), "old");
    const job = await begin();
    await reach(app, job, step);
    await cancel(job);
    const end = (await events(job)).at(-1)!;
    expect(end).toMatchObject({
      type: "cancelled",
      files: step === "16x9" ? ["clip/build/main-9x16.mp4"] : [],
    });
    expect((await built()).filter((name) => !SONG_FILES.includes(name))).toEqual([...VIDEOS].sort());
    expect(await fs.readFile(at("build", VIDEOS[1]!), "utf8")).toBe("old");
    const first = await fs.readFile(at("build", VIDEOS[0]!));
    expect(String(first) === "old").toBe(step !== "16x9");
  });

  it("starts again at once after a cancel, also when stopping takes a while", async () => {
    const { app, post, begin, cancel, events } = await setup({ program: support("slow-stop") });
    const job = await begin({ formats: ["16x9"] });
    await expect
      .poll(() => app.jobs.get(job)!.progress, { timeout: 15_000 })
      .toMatchObject({ done: 1, total: 10 });
    await cancel(job);
    const next = await begin({ formats: ["16x9"] });
    expect(app.jobs.get(job)!.state).toBe("cancelled");
    // One that nobody cancelled is not waited for.
    expect((await post()).status).toBe(409);
    await cancel(next);
    expect((await events(next)).at(-1)).toMatchObject({ type: "cancelled" });
  });

  it("stops with Studio, and tidies up", async () => {
    const { app, begin, events, built } = await setup({ scene: SCENE.replace("fps: 5", "fps: 60") });
    const job = await begin();
    await reach(app, job, "9x16");
    await app.shutdown();
    expect(app.jobs.get(job)!.state).toBe("cancelled");
    expect((await events(job)).at(-1)).toMatchObject({ type: "cancelled" });
    expect(await built()).toEqual(SONG_FILES);
  });

  it("keeps the finished video when the process crashes, and names the other one", async () => {
    process.env.SECRET_FOR_TEST = "hidden";
    const { begin, events, at, built, logs, info } = await setup({ program: support("crash") });
    // What an earlier crash of the whole computer left. No process has this number.
    await fs.mkdir(at("build/.studio-99999999-abc/videos"), { recursive: true });
    const end = (await events(await begin())).at(-1)!;
    delete process.env.SECRET_FOR_TEST;
    expect(end).toMatchObject({
      type: "failed",
      files: ["clip/build/main-9x16.mp4"],
      error: { code: "EXPORT_FAILED" },
    });
    expect(end.type === "failed" && end.error.message).toMatch(
      /^The horizontal video \(16:9\) could not be made\./,
    );
    expect(await fs.readFile(at("build", VIDEOS[0]!), "utf8")).not.toContain("hidden");
    expect(await built()).toEqual([VIDEOS[0], ...SONG_FILES].sort());
    expect(logs.join()).toContain("EXPORT_FAILED");
    expect((await info()).job).toMatchObject({ state: "failed", files: ["clip/build/main-9x16.mp4"] });
  });

  it("explains a folder that cannot be written", async () => {
    const { root, begin, events, at } = await setup();
    await fs.writeFile(at("build"), "not a folder");
    const end = (await events(await begin())).at(-1);
    expect(end).toMatchObject({ type: "failed", error: { code: "WRITE_FAILED", path: "clip/build" } });
    expect(JSON.stringify(end)).not.toContain(root);
  });
});

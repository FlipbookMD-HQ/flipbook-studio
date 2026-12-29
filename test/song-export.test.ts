import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main as scoreCli } from "@flipbook-md/score/cli";
import { SongExports } from "../src/server/song-exports.js";
import type { ExportJob, JobEvent, SongExport } from "../src/shared/api.js";
import { headers, makeApp, PORT, tempDir, write } from "./helpers.js";

// US-73: Studio exports the same files as the CLI, and never leaves half a set behind.

const fixture = (name: string) => fs.readFile(new URL(`../fixtures/songs/${name}`, import.meta.url), "utf8");
const SONG = await fixture("my-song/track.score.yml");
const PROJECT = await fixture("my-song/project.yml");
const BAND = (await fixture("band.score.yml")).replace("duration: 16", "duration: 4");
const NAMES = ["track.wav", "track.mid", "beats.json"];
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const idOf = (relative: string) => Buffer.from(relative).toString("base64url");
const MINE = idOf("my-song");
const exists = (file: string) =>
  fs.access(file).then(
    () => true,
    () => false,
  );

/** Takes the engine about a second or more. */
const LONG = `${SONG.split("parts:\n")[0]!.replace("duration: 8", "duration: 60")}parts:\n${Array.from(
  { length: 32 },
  (_, i) =>
    `  - { id: p${i}, rhythm: { rule: euclidean, pulses: 11, steps: 16 }, melody: { rule: markov } }\n`,
).join("")}`;

const support = (name: string) => new URL(`./support/${name}.worker.ts`, import.meta.url);
async function setup(files: Record<string, string> = {}, worker?: URL) {
  const root = await tempDir();
  await write(root, { "my-song/project.yml": PROJECT, "my-song/track.score.yml": SONG, ...files });
  const logs: string[] = [];
  const songExports = new SongExports((line) => logs.push(line), worker);
  const app = await makeApp(root, logs, { songExports });
  const api = (at: string, init: RequestInit = {}) =>
    app.request(`http://127.0.0.1:${PORT}/api${at}`, {
      headers: headers({ "content-type": "application/json" }),
      ...init,
    });
  const begin = (id: string, text: string) =>
    api(`/songs/${id}/export`, { method: "POST", body: JSON.stringify({ hash: sha(text) }) });
  const events = async (job: string) =>
    [...(await (await api(`/jobs/${job}/events`)).text()).matchAll(/^data: *(.*)$/gm)].map(
      ([, data]) => JSON.parse(data!) as JobEvent,
    );
  const cancel = (job: string) => api(`/jobs/${job}`, { method: "DELETE" });
  /** Starts an export and waits for its end. The body is the refusal, or how the job ended. */
  const post = async (id: string, text: string) => {
    const response = await begin(id, text);
    const body = (await response.json()) as { jobId: string };
    return {
      status: response.status,
      body: (response.ok ? (await events(body.jobId)).at(-1) : body) as never,
    };
  };
  const get = (at: string) => app.request(`http://127.0.0.1:${PORT}/api${at}`, { headers: headers() });
  const read = (dir: string) => Promise.all(NAMES.map((name) => fs.readFile(path.join(root, dir, name))));
  return { root, app, post, begin, events, cancel, get, read, logs };
}
type Failure = { error: { code: string; message: string; path?: string } };

describe("exporting a song", () => {
  it.each([
    ["a project", MINE, SONG, "my-song", "my-song/build"],
    ["a single file", idOf("band.score.yml"), BAND, "band.score.yml", "build/band"],
  ])("writes the same three files as the CLI for %s", async (_, id, text, song, dir) => {
    const { root, post, read } = await setup({ "band.score.yml": BAND });
    const { status, body } = await post(id, text);
    expect(status).toBe(202);
    expect(body).toMatchObject({ type: "done", outputDir: dir });
    expect((body as SongExport).files).toEqual(NAMES.map((name) => `${dir}/${name}`));
    const quiet = { out: () => {}, err: () => {} };
    expect(await scoreCli(["export", path.join(root, song), "--output", path.join(root, "cli")], quiet)).toBe(
      0,
    );
    const [mine, cli] = [await read(dir), await read("cli")];
    for (const i of [0, 1, 2]) expect(mine[i]!.equals(cli[i]!), NAMES[i]).toBe(true);
    expect((await fs.readdir(path.join(root, dir))).sort()).toEqual([...NAMES].sort());
  });

  it("replaces the files of the export before, also after a change", async () => {
    const { root, post, read } = await setup();
    await post(MINE, SONG);
    const first = await read("my-song/build");
    const next = SONG.replace(/seed: +\d+/, "seed: 4242");
    await fs.writeFile(path.join(root, "my-song/track.score.yml"), next);
    // The version on the screen is not the one on disk any more.
    expect(await post(MINE, SONG)).toMatchObject({ status: 409, body: { error: { code: "FILE_CONFLICT" } } });
    expect(await read("my-song/build")).toEqual(first);
    expect((await post(MINE, next)).body).toMatchObject({ type: "done" });
    const [wav, , beats] = await read("my-song/build");
    expect(wav!.equals(first[0]!)).toBe(false);
    expect(JSON.parse(String(beats)).audio.sha256).toBe(sha(wav!));
  });

  it("tells about muted parts and a mix that is too loud", async () => {
    const text = BAND.replace("id: hat,", "id: hat, mute: true,").replace("id: kick,", "id: kick, gain: 4,");
    const { post } = await setup({ "band.score.yml": text });
    const { body } = await post(idOf("band.score.yml"), text);
    const { warnings } = body as SongExport;
    expect(warnings.map(({ code }) => code)).toEqual(["LEVEL_REDUCED", "PART_MUTED", "NOTES_TRIMMED"]);
    expect(warnings[1]!.message).toContain('"hat"');
  });

  it("refuses a song with a mistake, also one that only shows while it plays", async () => {
    const broken = SONG.replace("duration: 8", "duration: 999");
    const { root, post } = await setup({ "my-song/track.score.yml": broken });
    expect(await post(MINE, broken)).toMatchObject({
      status: 422,
      body: { error: { code: "SONG_INVALID" } },
    });
    const late = BAND.replace("partials: [2.5]", 'partials: ["1 / (beat - 2)"]');
    await write(root, { "band.score.yml": late });
    const answer = await post(idOf("band.score.yml"), late);
    expect(answer).toMatchObject({ body: { type: "failed", error: { code: "SONG_INVALID" } } });
    expect(await exists(path.join(root, "build"))).toBe(false);
  });

  it("does not follow a build folder out of the workspace", async () => {
    const { root, post } = await setup();
    const outside = await tempDir();
    await fs.symlink(outside, path.join(root, "my-song/build"));
    expect(await post(MINE, SONG)).toMatchObject({
      status: 403,
      body: { error: { code: "PATH_OUTSIDE_ROOT" } },
    });
    expect(await fs.readdir(outside)).toEqual([]);
  });
});

describe("while a long song is exported", () => {
  const job = async (response: Response) => ((await response.json()) as { jobId: string }).jobId;

  it("tells how far it is, answers other requests, refuses a second export, and stops at once", async () => {
    const { root, app, begin, events, cancel, get } = await setup({ "my-song/track.score.yml": LONG });
    await write(root, { "my-song/build/track.wav": "old" });
    const first = await job(await begin(MINE, LONG));
    const seen = events(first);
    // It takes about four seconds, so it is still busy after a moment.
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(await (await begin(MINE, LONG)).json()).toMatchObject({ error: { code: "JOB_RUNNING" } });
    expect((await get("/workspace")).status).toBe(200);
    // A page that opens now finds the same export, and how far it is.
    const { job: running } = (await (await get(`/songs/${MINE}/export`)).json()) as { job: ExportJob };
    expect(running).toMatchObject({ id: first, state: "running", format: "song" });
    expect(running.progress.total).toBe(32);
    expect(running.progress.done).toBeGreaterThan(0);
    const before = performance.now();
    expect((await cancel(first)).status).toBe(200);
    const all = await seen;
    expect(performance.now() - before).toBeLessThan(500);
    expect(all[0]).toEqual({ type: "progress", done: 0, total: 32 });
    expect(all.at(-1)).toMatchObject({ type: "cancelled", files: [] });
    const counts = all.flatMap((event) => (event.type === "progress" ? [event.done] : []));
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    expect(await fs.readdir(path.join(root, "my-song/build"))).toEqual(["track.wav"]);

    // The song is free again. Closing Studio also stops the export.
    const next = events(await job(await begin(MINE, LONG)));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await app.shutdown();
    expect((await next).at(-1)).toMatchObject({ type: "cancelled" });
    expect(await fs.readFile(path.join(root, "my-song/build/track.wav"), "utf8")).toBe("old");
  });

  it("goes on when nobody follows it any more, and tells the end to who comes back", async () => {
    const { app, begin, events, read } = await setup();
    const id = await job(await begin(MINE, SONG));
    const page = new AbortController();
    const at = `http://127.0.0.1:${PORT}/api/jobs/${id}/events`;
    const stream = await app.request(at, { headers: headers(), signal: page.signal });
    const reader = stream.body!.getReader();
    await reader.read();
    await reader.cancel();
    page.abort();
    expect((await events(id)).at(-1)).toMatchObject({ type: "done", outputDir: "my-song/build" });
    expect(await read("my-song/build")).toHaveLength(3);
  });

  it("does not mix up a deck and a song in the same folder", async () => {
    const { app, begin, events } = await setup();
    await events(await job(await begin(MINE, SONG)));
    expect(app.jobs.latest(MINE)).toBeNull();
    expect(app.jobs.latest(MINE, "song")).toMatchObject({ state: "done" });
  });
});

describe("when writing goes wrong", () => {
  const OLD = Object.fromEntries(NAMES.map((name) => [`my-song/build/${name}`, `old ${name}`]));
  const kept = async (root: string) => {
    const dir = path.join(root, "my-song/build");
    expect((await fs.readdir(dir)).sort()).toEqual([...NAMES].sort());
    for (const name of NAMES) expect(await fs.readFile(path.join(dir, name), "utf8")).toBe(`old ${name}`);
  };

  it("keeps the earlier files when the disk is full", async () => {
    const { root, post } = await setup(OLD, support("full-disk"));
    const { body } = await post(MINE, SONG);
    expect(body).toMatchObject({ type: "failed" });
    const { error } = body as Failure;
    expect(error).toMatchObject({ code: "WRITE_FAILED", path: "my-song/build" });
    expect(error.message).toContain('"my-song/build" could not be written (ENOSPC)');
    expect(error.message).not.toContain(root);
    await kept(root);
  });

  it("keeps the earlier files when it is cancelled while it writes", async () => {
    const mark = path.join(await tempDir(), "writing");
    process.env.SLOW_DISK_MARK = mark;
    const { root, begin, events, cancel } = await setup(OLD, support("slow-disk"));
    const start = async () => ((await (await begin(MINE, SONG)).json()) as { jobId: string }).jobId;
    const first = await start();
    await expect.poll(() => exists(mark), { interval: 10 }).toBe(true);
    await cancel(first);
    // A new export does not trip over the one that is still being undone.
    const second = await start();
    expect((await events(first)).at(-1)).toMatchObject({ type: "cancelled" });
    await kept(root);
    await cancel(second);
    expect((await events(second)).at(-1)).toMatchObject({ type: "cancelled" });
    await kept(root);
  });

  it("explains a thread that stops, and Studio goes on", async () => {
    const { root, post, get, logs } = await setup(OLD, support("missing"));
    expect(await post(MINE, SONG)).toMatchObject({
      body: { type: "failed", error: { code: "EXPORT_FAILED" } },
    });
    expect(logs.join()).toContain("EXPORT_FAILED");
    expect((await get("/workspace")).status).toBe(200);
    await kept(root);
  });
});

/** Motion is not a dependency of Studio. This needs its built repository next to this one. */
const motion = new URL("../../flipbook-motion/dist/index.js", import.meta.url);
describe.skipIf(!(await exists(fileURLToPath(motion))))("a Motion preview that is open", () => {
  it("reads the new timing and music after every export", async () => {
    const { createProject, startPreview } = (await import(motion.href)) as {
      createProject(dir: string): Promise<unknown>;
      startPreview(dir: string): Promise<{ url: string; close(): Promise<void> }>;
    };
    const { root, post, read } = await setup();
    const file = path.join(root, "video/track.score.yml");
    await createProject(path.join(root, "video"));
    const preview = await startPreview(path.join(root, "video"));
    try {
      const login = await fetch(preview.url, { redirect: "manual" });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
      const get = (at: string) => fetch(new URL(at, preview.url), { headers: { cookie } });
      const seen = async () => {
        const { view, errors } = (await (await get("/api/scene")).json()) as {
          view: { audio: string; timing: { audio: { sha256: string }; notes: unknown[] } };
          errors: unknown[];
        };
        expect(errors).toEqual([]);
        return { timing: view.timing, wav: Buffer.from(await (await get(view.audio)).arrayBuffer()) };
      };
      const original = await fs.readFile(file, "utf8");
      const earlier = [sha((await seen()).wav)];
      for (const seed of [11, 12]) {
        const text = original.replace(/seed: +\d+/, `seed: ${seed}`);
        await fs.writeFile(file, text);
        expect((await post(idOf("video"), text)).body).toMatchObject({ type: "done" });
        const [wav, , beats] = await read("video/build");
        const { audio, notes } = JSON.parse(String(beats)) as Awaited<ReturnType<typeof seen>>["timing"];
        await expect
          .poll(async () => (await seen()).timing.audio.sha256, { timeout: 5000 })
          .toBe(audio.sha256);
        const now = await seen();
        expect(now.timing.notes).toEqual(notes);
        expect(now.wav.equals(wav!)).toBe(true);
        expect(earlier).not.toContain(sha(now.wav));
        earlier.push(sha(now.wav));
      }
    } finally {
      await preview.close();
    }
  }, 20_000);
});

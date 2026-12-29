import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AuthStore } from "../src/server/auth/store.js";
import { SettingsStore } from "../src/server/settings.js";
import { CSRF_HEADER, SESSION_COOKIE, type SongDetail, type Workspace } from "../src/shared/api.js";
import { FOLDER_DECK, headers, makeApp, PORT, tempDir, write } from "./helpers.js";

const fixture = (name: string) => fs.readFile(new URL(`../fixtures/songs/${name}`, import.meta.url), "utf8");
const SONG = await fixture("my-song/track.score.yml");
const PROJECT = await fixture("my-song/project.yml");
const BROKEN = await fixture("broken.score.yml");
const idOf = (relative: string) => Buffer.from(relative).toString("base64url");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

async function setup(files: Record<string, string> = {}) {
  const root = await tempDir();
  await write(root, { "my-song/project.yml": PROJECT, "my-song/track.score.yml": SONG, ...files });
  const app = await makeApp(root);
  const call = async (method: string, url: string, body?: unknown, extra: Record<string, string> = {}) => {
    const response = await app.request(`http://127.0.0.1:${PORT}/api${url}`, {
      method,
      headers: headers(body === undefined ? extra : { "content-type": "application/json", ...extra }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as never };
  };
  return { root, call, song: path.join(root, "my-song/track.score.yml") };
}
type Failure = { error: { code: string; message: string; path?: string; details?: { issues: unknown[] } } };

describe("the song list", () => {
  it("finds projects, Motion projects and single files, but not decks or other folders", async () => {
    const { call } = await setup({
      "loop.score.yml": SONG,
      "video/project.yml": "version: 1\ntitle: Video\nscore: a.score.yml\nscenes: [main.scene.yml]\n",
      "video/a.score.yml": SONG,
      "silent/project.yml": "version: 1\ntitle: No music\nscenes: [main.scene.yml]\n",
      "nested/deep/project.yml": PROJECT,
      ...Object.fromEntries(Object.entries(FOLDER_DECK).map(([name, text]) => [`deck/${name}`, text])),
    });
    const { songs, decks } = (await call("GET", "/workspace")).body as Workspace;
    expect(songs).toEqual([
      expect.objectContaining({ id: idOf("loop.score.yml"), title: "loop", kind: "single", error: null }),
      {
        id: idOf("my-song"),
        path: "my-song",
        kind: "project",
        title: "Morning song",
        duration: 8,
        parts: 1,
        error: null,
      },
      expect.objectContaining({ path: "video", title: "Video" }),
    ]);
    expect(decks.map((deck) => deck.path)).toEqual(["deck"]);
  });

  it("lists songs with a mistake", async () => {
    const { call } = await setup({
      "broken.score.yml": BROKEN,
      "lost/project.yml": "version: 1\nscore: gone.score.yml\n",
      "messy/project.yml": "title: [",
    });
    const { songs } = (await call("GET", "/workspace")).body as Workspace;
    const errors = Object.fromEntries(songs.map((song) => [song.path, song.error?.code ?? null]));
    expect(errors).toEqual({
      "broken.score.yml": "SONG_INVALID",
      "my-song": null,
      lost: "SONG_INVALID",
      messy: "SONG_INVALID",
    });
  });

  it("does not follow links out of the workspace", async () => {
    const outside = await tempDir();
    await write(outside, { "project.yml": PROJECT, "track.score.yml": SONG });
    const { root, call } = await setup({ "inner/project.yml": "version: 1\nscore: link.score.yml\n" });
    await fs.symlink(outside, path.join(root, "linked"));
    await fs.symlink(path.join(outside, "track.score.yml"), path.join(root, "linked.score.yml"));
    await fs.symlink(path.join(outside, "track.score.yml"), path.join(root, "inner/link.score.yml"));
    const { songs } = (await call("GET", "/workspace")).body as Workspace;
    expect(songs.filter((song) => !song.error).map((song) => song.path)).toEqual(["my-song"]);
    expect((await call("GET", `/songs/${idOf("linked")}`)).status).toBe(404);
    expect((await call("GET", `/songs/${idOf("inner")}`)).status).toBe(422);
  });
});

describe("opening a song", () => {
  it("returns its text and fingerprint", async () => {
    const { call } = await setup();
    const { status, body } = await call("GET", `/songs/${idOf("my-song")}`);
    expect(status).toBe(200);
    expect(body).toEqual({
      song: {
        id: idOf("my-song"),
        path: "my-song",
        kind: "project",
        title: "Morning song",
        file: "my-song/track.score.yml",
      },
      text: SONG,
      hash: sha(SONG),
      issues: [],
      draft: null,
    });
  });

  it("explains mistakes with their line, and leaves the file alone", async () => {
    const { root, call } = await setup({ "broken.score.yml": BROKEN });
    const { status, body } = await call("GET", `/songs/${idOf("broken.score.yml")}`);
    expect(status).toBe(200);
    expect((body as SongDetail).issues).toEqual([
      expect.objectContaining({ path: "duration", line: 3, file: "broken.score.yml" }),
    ]);
    expect(await fs.readFile(path.join(root, "broken.score.yml"), "utf8")).toBe(BROKEN);
  });

  it.each(["nope", idOf("../x"), idOf("gone")])("answers 404 for the ID %s", async (id) => {
    const { call } = await setup();
    const { status, body } = await call("GET", `/songs/${id}`);
    expect([status, (body as Failure).error.code]).toEqual([404, "SONG_NOT_FOUND"]);
  });
});

describe("creating a song", () => {
  it("makes a folder with a song that is ready to play", async () => {
    const { root, call } = await setup();
    const { status, body } = await call("POST", "/songs", { name: "first-light", title: "First: light" });
    expect(status).toBe(201);
    expect(body).toMatchObject({ song: { path: "first-light", title: "First: light" }, issues: [] });
    expect((await fs.readdir(path.join(root, "first-light"))).sort()).toEqual([
      "project.yml",
      "track.score.yml",
    ]);
  });

  it.each(["my-song", "empty"])("does not use the folder %s that is already there", async (name) => {
    const { root, call } = await setup();
    await fs.mkdir(path.join(root, "empty"));
    const { status, body } = await call("POST", "/songs", { name, title: "Mine" });
    expect([status, (body as Failure).error.code]).toEqual([409, "SONG_EXISTS"]);
    expect(await fs.readdir(path.join(root, "empty"))).toEqual([]);
  });

  it.each([
    ["../out", "Title"],
    ["Name", "Title"],
    ["name", " "],
    ["name", "x".repeat(81)],
  ])("refuses the name %j with the title %j", async (name, title) => {
    const { call } = await setup();
    const { status, body } = await call("POST", "/songs", { name, title });
    expect([status, (body as Failure).error.code]).toEqual([422, "VALIDATION_FAILED"]);
  });
});

describe("saving a song", () => {
  const url = `/songs/${idOf("my-song")}`;
  const next = SONG.replace("bpm: 120", "bpm: 90");

  it("writes the text and returns its fingerprint", async () => {
    const { call, song } = await setup();
    const { status, body } = await call("PUT", url, { baseHash: sha(SONG), text: next });
    expect([status, body]).toEqual([200, { hash: sha(next) }]);
    expect(await fs.readFile(song, "utf8")).toBe(next);
    expect((await fs.readdir(path.dirname(song))).sort()).toEqual(["project.yml", "track.score.yml"]);
  });

  it("never replaces a change made outside Studio", async () => {
    const { call, song } = await setup();
    await fs.writeFile(song, `${SONG}# theirs\n`);
    const { status, body } = await call("PUT", url, { baseHash: sha(SONG), text: next });
    expect([status, (body as Failure).error.code]).toEqual([409, "FILE_CONFLICT"]);
    expect(await fs.readFile(song, "utf8")).toBe(`${SONG}# theirs\n`);
  });

  it("refuses mistakes, even inside formulas, and names all of them", async () => {
    const { call, song } = await setup();
    const text = `${SONG.replace("bpm: 120", "bpm: 999")}sounds: { x: { kind: fm, ratio: 1, index: "2 *" } }\n`;
    const { status, body } = await call("PUT", url, { baseHash: sha(SONG), text });
    expect([status, (body as Failure).error.code]).toEqual([422, "SONG_INVALID"]);
    expect((body as Failure).error.details!.issues).toHaveLength(2);
    expect(await fs.readFile(song, "utf8")).toBe(SONG);
  });

  it("refuses more than 1 MB and a song that is gone", async () => {
    const { root, call } = await setup();
    const large = await call("PUT", url, { baseHash: sha(SONG), text: `${SONG}# ${"é".repeat(600_000)}` });
    expect([large.status, (large.body as Failure).error.code]).toEqual([413, "PAYLOAD_TOO_LARGE"]);
    await fs.rename(path.join(root, "my-song"), path.join(root, ".hidden"));
    const gone = await call("PUT", url, { baseHash: sha(SONG), text: next });
    expect([gone.status, (gone.body as Failure).error.code]).toEqual([404, "SONG_NOT_FOUND"]);
  });

  it("needs the launch token and Studio's own page", async () => {
    const { call } = await setup();
    const body = { baseHash: sha(SONG), text: next };
    expect((await call("PUT", url, body, { "x-flipbook-token": "wrong" })).status).toBe(403);
    expect((await call("PUT", url, body, { origin: "http://evil.example" })).status).toBe(403);
  });
});

describe("the recovery copy of a song", () => {
  const url = `/songs/${idOf("my-song")}`;
  const mine = `${SONG}# mine\n`;
  const draftOf = async (call: Awaited<ReturnType<typeof setup>>["call"]) =>
    ((await call("GET", url)).body as SongDetail).draft;
  // No body comes back, so the shared helper cannot be used.
  const send = async (root: string, method: string, body?: unknown, id = "my-song") =>
    (await makeApp(root)).request(`http://127.0.0.1:${PORT}/api/songs/${idOf(id)}/draft`, {
      method,
      headers: headers({ "content-type": "application/json" }),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  it("is offered until it is discarded, and leaves the song file alone", async () => {
    const { root, call, song } = await setup();
    expect((await send(root, "PUT", { baseHash: sha(SONG), text: mine })).status).toBe(204);
    expect(await draftOf(call)).toEqual({ baseHash: sha(SONG), text: mine, savedAt: expect.any(String) });
    expect(await fs.readFile(song, "utf8")).toBe(SONG);
    expect((await send(root, "DELETE")).status).toBe(204);
    expect(await draftOf(call)).toBeNull();
  });

  it("goes away with a save, and when the file has the same text", async () => {
    const { root, call, song } = await setup();
    await send(root, "PUT", { baseHash: sha(SONG), text: mine });
    await call("PUT", url, { baseHash: sha(SONG), text: `${SONG}# other\n` });
    expect(await draftOf(call)).toBeNull();
    await send(root, "PUT", { baseHash: sha(SONG), text: mine });
    await fs.writeFile(song, mine);
    expect(await draftOf(call)).toBeNull();
    await fs.writeFile(song, SONG);
    expect(await draftOf(call)).toBeNull();
  });

  it("stays when a save is refused", async () => {
    const { root, call, song } = await setup();
    await send(root, "PUT", { baseHash: sha(SONG), text: mine });
    await fs.writeFile(song, `${SONG}# theirs\n`);
    expect((await call("PUT", url, { baseHash: sha(SONG), text: mine })).status).toBe(409);
    expect(await draftOf(call)).toMatchObject({ text: mine });
  });

  it("has the same size limit as a song, and needs one that exists", async () => {
    const { root } = await setup();
    const large = { baseHash: sha(SONG), text: "é".repeat(600_000) };
    expect((await send(root, "PUT", large)).status).toBe(413);
    expect((await send(root, "PUT", { baseHash: sha(SONG), text: mine }, "gone")).status).toBe(404);
  });
});

describe("the sound worker's rules", () => {
  it("lets only the worker's own file run WebAssembly", async () => {
    const uiDir = await tempDir();
    const names = [
      "sound.worker-aB_-9.js",
      "index-aB9.js",
      "xsound.worker-a.js",
      "sound.worker-a.css",
      "engine-a.wasm",
    ];
    await write(uiDir, Object.fromEntries(names.map((name) => [`assets/${name}`, "x"])));
    await write(uiDir, { "index.html": "<p>shell</p>" });
    const app = await makeApp(await tempDir(), [], { uiDir });
    const get = (at: string) => app.request(`http://127.0.0.1:${PORT}${at}`, { headers: headers() });
    const rules = await Promise.all(
      names.map(async (name) => (await get(`/assets/${name}`)).headers.get("content-security-policy")),
    );
    expect(rules).toEqual([
      "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'",
      null,
      null,
      null,
      null,
    ]);
    expect((await get("/assets/engine-a.wasm")).headers.get("content-type")).toBe("application/wasm");
    const page = (await get("/songs/x")).headers.get("content-security-policy")!;
    expect(page).toContain("script-src 'self';");
    expect(page).not.toContain("wasm");
  });
});

describe("songs in team mode", () => {
  it("lets viewers read, members change, and nobody pass a deck's access rule", async () => {
    const workspace = await tempDir();
    await write(workspace, {
      "my-song/project.yml": PROJECT,
      "my-song/track.score.yml": SONG,
      "both/project.yml": PROJECT,
      "both/track.score.yml": SONG,
      ...Object.fromEntries(Object.entries(FOLDER_DECK).map(([name, text]) => [`both/${name}`, text])),
    });
    const config = await tempDir();
    const authStore = await AuthStore.open(config);
    const user = (username: string) => ({
      username,
      displayName: username,
      email: `${username}@team.local`,
      password: "password-1234",
    });
    await authStore.setupAdmin(user("admin"));
    for (const role of ["member", "viewer"] as const) await authStore.createUser({ ...user(role), role });
    await authStore.setDeckAccess(idOf("both"), { mode: "allowlist", userIds: [] });
    const settings = await SettingsStore.open(config, () => {});
    const app = await makeApp(workspace, [], { mode: "team", host: "127.0.0.1", authStore, settings });
    const base = { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` };
    const url = (at: string) => `http://127.0.0.1:${PORT}/api${at}`;

    const as = async (username: string) => {
      const login = await app.request(url("/auth/login"), {
        method: "POST",
        headers: { ...base, "content-type": "application/json" },
        body: JSON.stringify({ username, password: "password-1234" }),
      });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
      expect(cookie).toContain(SESSION_COOKIE);
      const { csrfToken } = (await login.json()) as { csrfToken: string };
      return async (method: string, at: string, body?: unknown) => {
        const response = await app.request(url(at), {
          method,
          headers: { ...base, cookie, [CSRF_HEADER]: csrfToken, "content-type": "application/json" },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const text = await response.text();
        return { status: response.status, body: (text ? JSON.parse(text) : null) as Workspace };
      };
    };
    const save = { baseHash: sha(SONG), text: `${SONG}# more\n` };
    const [song, both] = [`/songs/${idOf("my-song")}`, `/songs/${idOf("both")}`];

    const viewer = await as("viewer");
    expect((await viewer("GET", "/workspace")).body.songs.map((entry) => entry.path)).toEqual(["my-song"]);
    expect((await viewer("GET", song)).status).toBe(200);
    expect((await viewer("PUT", song, save)).status).toBe(403);
    expect((await viewer("POST", "/songs", { name: "new", title: "New" })).status).toBe(403);
    expect((await viewer("PUT", `${song}/draft`, save)).status).toBe(403);
    expect((await viewer("DELETE", `${song}/draft`)).status).toBe(403);
    const version = { hash: sha(SONG) };
    expect((await viewer("POST", `${song}/export`, version)).status).toBe(403);
    const member = await as("member");
    expect((await member("POST", `${song}/export`, version)).status).toBe(200);
    expect((await member("POST", `${both}/export`, version)).status).toBe(403);
    const draft = async (who: typeof viewer) =>
      ((await who("GET", song)).body as unknown as SongDetail).draft;
    expect((await member("PUT", `${both}/draft`, save)).status).toBe(403);
    expect((await member("PUT", `${song}/draft`, save)).status).toBe(204);
    expect(await draft(member)).toMatchObject(save);
    expect(await draft(viewer)).toBeNull();
    expect(await draft(await as("admin"))).toBeNull();
    expect((await member("GET", both)).status).toBe(403);
    expect((await member("PUT", both, save)).status).toBe(403);
    expect((await member("PUT", song, save)).status).toBe(200);
    expect((await (await as("admin"))("GET", both)).status).toBe(200);
    const nobody = await app.request(url(song), { headers: base });
    expect(nobody.status).toBe(401);
  });
});

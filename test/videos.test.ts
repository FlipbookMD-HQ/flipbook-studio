import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createProject } from "@flipbook-md/motion";
import { VERSION_PREVIEW_CSP } from "../src/server/app.js";
import { AuthStore } from "../src/server/auth/store.js";
import { ReplaceConflict, ReplaceFailed, replaceFiles } from "../src/server/replace-files.js";
import { SettingsStore } from "../src/server/settings.js";
import { VideoDraftStore } from "../src/server/video-drafts.js";
import {
  CSRF_HEADER,
  type VideoDetail,
  VideoDetailSchema,
  type Workspace,
  WorkspaceSchema,
} from "../src/shared/api.js";
import { headers, makeApp, PORT, tempDir, write } from "./helpers.js";

const idOf = (relative: string) => Buffer.from(relative).toString("base64url");
const sha = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const ID = idOf("clip");
const VIDEO = `/videos/${ID}`;

let example: string;
let SCENE: string;
let SONG: string;
beforeAll(async () => {
  example = path.join(await tempDir(), "example");
  await createProject(example, { title: "My clip" });
  SCENE = await fs.readFile(path.join(example, "main.scene.yml"), "utf8");
  SONG = await fs.readFile(path.join(example, "track.score.yml"), "utf8");
});

async function setup(files: Record<string, string> = {}) {
  const root = await tempDir();
  await fs.cp(example, path.join(root, "clip"), { recursive: true });
  await write(root, files);
  const logs: string[] = [];
  const drafts = await tempDir("studio-drafts-");
  const start = () => makeApp(root, logs, { videoDrafts: new VideoDraftStore(drafts) });
  let app = await start();
  const send = (method: string, url: string, body?: unknown) =>
    app.request(`http://127.0.0.1:${PORT}/api${url}`, {
      method,
      headers: headers(body === undefined ? {} : { "content-type": "application/json" }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const call = async (method: string, url: string, body?: unknown) => {
    const response = await send(method, url, body);
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as never };
  };
  const open = async () => VideoDetailSchema.parse((await call("GET", VIDEO)).body);
  const list = async () => WorkspaceSchema.parse((await call("GET", "/workspace")).body);
  const read = (name: string) => fs.readFile(path.join(root, "clip", name), "utf8");
  const restart = async () => void (app = await start());
  return { root, logs, send, call, open, list, read, restart };
}
type Failure = {
  error: { code: string; message: string; path?: string; details: Record<string, never[]> };
};
const change = (from: string, text: string) => ({ baseHash: sha(from), text });

describe("the video list", () => {
  it("lists a project with a scene once, under videos, with its song", async () => {
    const { list } = await setup({
      "silent/project.yml": "version: 1\ntitle: No music\nscenes: [a.scene.yml]\n",
      "silent/a.scene.yml":
        "version: 1\nduration: 2\nnodes:\n  - { id: a, type: text, space: 2d, text: A }\n",
      "song/project.yml": "version: 1\ntitle: Only a song\nscore: a.score.yml\nscenes: []\n",
      "song/a.score.yml": SONG,
    });
    const { videos, songs } = await list();
    const { duration } = videos[0]!;
    expect(duration).toBeGreaterThan(1);
    expect(videos).toEqual([
      { id: ID, path: "clip", title: "My clip", duration, song: "track.score.yml", error: null },
      { id: idOf("silent"), path: "silent", title: "No music", duration: 2, song: null, error: null },
    ]);
    expect(songs.map((song) => song.path)).toEqual(["song"]);
  });

  it("lists a video with a mistake, and one that is damaged", async () => {
    const { list } = await setup({
      "clip/main.scene.yml": SCENE.replace("type: light", "type: lamp"),
      "gone/project.yml": "version: 1\nscenes: [gone.scene.yml]\n",
      "odd/project.yml": "version: 1\nscenes: 4\n",
      "lost/project.yml": "version: 1\nscore: gone.score.yml\nscenes: [a.scene.yml]\n",
      "lost/a.scene.yml": "version: 1\nduration: 2\nnodes:\n  - { id: a, type: text, space: 2d, text: A }\n",
    });
    const { videos } = await list();
    const errors = Object.fromEntries(videos.map((video) => [video.path, video.error?.code ?? null]));
    expect(errors).toEqual({
      clip: "SCENE_INVALID",
      gone: "SCENE_INVALID",
      lost: "SCENE_INVALID",
      odd: "SCENE_INVALID",
    });
  });
});

describe("opening a video", () => {
  it("returns both texts, their fingerprints and the files of the scene", async () => {
    const { open, call } = await setup();
    const { video, scene, song, files, draft } = await open();
    expect(video).toEqual({ id: ID, path: "clip", title: "My clip", otherScenes: [], issues: [] });
    expect(scene).toEqual({ file: "main.scene.yml", text: SCENE, hash: sha(SCENE), issues: [] });
    expect(song).toEqual({ file: "track.score.yml", text: SONG, hash: sha(SONG), issues: [] });
    expect(files).toEqual([
      expect.objectContaining({ src: "assets/robot.glb", type: "character", problem: null }),
    ]);
    expect(files[0]!.clips).toContain("Wave");
    expect(draft).toBeNull();
    const asSong = (await call("GET", `/songs/${ID}`)).body as { song: { video: boolean } };
    expect(asSong.song.video).toBe(true);
  });

  it("explains a mistake in one file with its line, and still opens the other", async () => {
    const wrong = SCENE.replace("type: light", "type: lamp");
    const { open, read } = await setup({ "clip/main.scene.yml": wrong });
    const { scene, song } = await open();
    const line = wrong.split("\n").findIndex((text) => text.includes("lamp")) + 1;
    expect(scene.issues[0]).toMatchObject({ file: "main.scene.yml", line });
    expect(scene.issues[0]!.hint).not.toBe("");
    expect(song!.issues).toEqual([]);
    expect(await read("main.scene.yml")).toBe(wrong);

    const other = await setup({ "clip/track.score.yml": "version: 1\nduration: [" });
    const opened = await other.open();
    expect(opened.song!.issues[0]!.line).toBeGreaterThan(0);
    expect(opened.scene.issues).toEqual([]);
  });

  it("opens the first of several scenes, and tells which parts the others follow", async () => {
    const project =
      "version: 1\ntitle: Two\nscenes: [main.scene.yml, two.scene.yml, odd.scene.yml]\nscore: track.score.yml\n";
    const { open } = await setup({
      "clip/project.yml": project,
      "clip/two.scene.yml": SCENE,
      "clip/odd.scene.yml": "version: [",
    });
    expect(await open()).toMatchObject({
      video: {
        otherScenes: [
          { file: "two.scene.yml", parts: ["lead"] },
          { file: "odd.scene.yml", parts: null },
        ],
      },
      scene: { file: "main.scene.yml" },
    });
  });

  it("opens the scene when the song is missing or outside the project", async () => {
    for (const score of ["gone.score.yml", "../outside.score.yml"]) {
      const { open } = await setup({
        "clip/project.yml": `version: 1\ntitle: My clip\nscenes: [main.scene.yml]\nscore: ${score}\n`,
        "outside.score.yml": SONG,
      });
      const { video, scene, song, files } = await open();
      expect(song).toBeNull();
      expect(video.issues).toHaveLength(1);
      // The exported track keeps the scene going.
      expect(scene.issues).toEqual([]);
      expect(files.find(({ type }) => type === "timing")!.track!.notes).toContain("lead");
    }
  });

  it("opens a scene with a damaged character, and says what is wrong with it", async () => {
    const { open, root } = await setup();
    expect((await open()).files[0]!.problem).toBeNull();
    await fs.writeFile(path.join(root, "clip/assets/robot.glb"), "not a model");
    const { scene, files } = await open();
    expect(scene.issues).toEqual([]);
    expect(files[0]!.problem).toMatchObject({ code: expect.stringMatching(/^ASSET/) as string });
  });

  it("refuses a video that is not there, a file that is too large and a folder outside", async () => {
    const { call, root } = await setup();
    expect((await call("GET", `/videos/${idOf("nope")}`)).status).toBe(404);
    expect((await call("GET", `/videos/${idOf("../clip")}`)).status).toBe(404);
    await fs.appendFile(path.join(root, "clip/main.scene.yml"), `# ${"x".repeat(1024 * 1024)}\n`);
    expect((await call("GET", VIDEO)).status).toBe(413);
  });
});

describe("the page rules (US-89)", () => {
  // US-66: the page looks at the length of a sound file before it reads all of it.
  it("allow blob: for pictures, loaded data and sound, and nothing else new", async () => {
    const uiDir = await tempDir();
    await write(uiDir, { "index.html": "<p>shell</p>" });
    const app = await makeApp(await tempDir(), [], { uiDir });
    const page = await app.request(`http://127.0.0.1:${PORT}/videos/x`, { headers: headers() });
    // The whole rule, so that every later change is noticed.
    const [images, data] = ["img-src 'self' data:", "connect-src 'self'"];
    const rest = {
      before: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';",
      fonts: "font-src 'self' data: https: http:;",
      after: "frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    };
    expect(page.headers.get("content-security-policy")).toBe(
      `${rest.before} ${images} blob: https: http:; ${rest.fonts} ${data} blob:; media-src blob:; ${rest.after}`,
    );
    expect(VERSION_PREVIEW_CSP).toBe(
      `${rest.before} ${images} https: http:; ${rest.fonts} ${data}; ${rest.after}; sandbox`,
    );
  });
});

describe("the files of a video", () => {
  it("serves only what the scene uses, with a fixed type", async () => {
    const { send, root } = await setup();
    const robot = await send("GET", `${VIDEO}/files/assets/robot.glb`);
    expect(robot.status).toBe(200);
    expect(robot.headers.get("content-type")).toBe("model/gltf-binary");
    expect(robot.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = Buffer.from(await robot.arrayBuffer());
    expect(sha(bytes)).toBe(sha(await fs.readFile(path.join(root, "clip/assets/robot.glb"))));
    for (const other of ["project.yml", "track.score.yml", "build/track.wav", "..%2Fsecret", "%E0%A4%A"])
      expect((await send("GET", `${VIDEO}/files/${other}`)).status, other).toBe(404);
  });

  it("serves the exported track only when the project has no song (US-89)", async () => {
    const { send, open } = await setup({
      "clip/project.yml": "version: 1\ntitle: My clip\nscenes: [main.scene.yml]\n",
    });
    expect((await open()).files.find(({ type }) => type === "timing")).toMatchObject({
      src: "build/beats.json",
      problem: null,
    });
    const timing = await send("GET", `${VIDEO}/files/build/beats.json?v=1`);
    expect([timing.status, timing.headers.get("content-type")]).toEqual([200, "application/json"]);
    const track = await send("GET", `${VIDEO}/files/build/track.wav`);
    expect([track.status, track.headers.get("content-type")]).toEqual([200, "audio/wav"]);
    expect((await track.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    for (const other of ["build/other.wav", "track.score.yml", "build"])
      expect((await send("GET", `${VIDEO}/files/${other}`)).status, other).toBe(404);
  });

  it("does not follow a link out of the project", async () => {
    const { send, open, root } = await setup({ "secret.glb": "secret" });
    await fs.rm(path.join(root, "clip/assets/robot.glb"));
    await fs.symlink(path.join(root, "secret.glb"), path.join(root, "clip/assets/robot.glb"));
    expect((await send("GET", `${VIDEO}/files/assets/robot.glb`)).status).toBe(404);
    expect((await open()).files[0]!.problem).not.toBeNull();
  });
});

describe("adding a file to a video (US-90)", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64",
  );
  const other = Buffer.concat([PNG, Buffer.from("more")]);
  async function adding(files: Record<string, string> = {}) {
    const made = await setup(files);
    const app = await makeApp(made.root, made.logs);
    const at = (url: string) => `http://127.0.0.1:${PORT}/api${VIDEO}${url}`;
    const add = async (name: string, data: Buffer) => {
      const body = new FormData();
      body.append("file", new File([new Uint8Array(data)], name));
      const response = await app.request(at("/files"), { method: "POST", headers: headers(), body });
      return { status: response.status, body: (await response.json()) as { src: string } & Failure };
    };
    const get = async (src: string) =>
      (await app.request(at(`/files/${src}`), { headers: headers() })).status;
    const assets = async () => (await fs.readdir(path.join(made.root, "clip/assets"))).sort();
    return { ...made, app, at, add, get, assets };
  }

  it("stores a picture, and can show it before the scene is saved", async () => {
    const { add, get, assets, root } = await adding();
    const before = await assets();
    expect(await get("assets/My-photo.png")).toBe(404);
    const { status, body } = await add("My photo.PNG", PNG);
    expect([status, body]).toEqual([
      201,
      {
        src: "assets/My-photo.png",
        file: {
          src: "assets/My-photo.png",
          type: "image",
          problem: null,
          version: expect.stringMatching(/^\d+-\d+$/),
        },
      },
    ]);
    expect(await assets()).toEqual([...before, "My-photo.png"].sort());
    expect((await fs.readFile(path.join(root, "clip", body.src))).equals(PNG)).toBe(true);
    expect(await get(body.src)).toBe(200);
    // Files that nobody added or used stay private.
    await fs.writeFile(path.join(root, "clip/assets/private.png"), PNG);
    expect(await get("assets/private.png")).toBe(404);
  });

  it("stores the same file once, and gives another one a number", async () => {
    const { add, assets, read } = await adding();
    const robot = await fs.readFile(path.join(example, "assets/robot.glb"));
    const again = await add("robot.glb", robot);
    expect(again.body).toMatchObject({
      src: "assets/robot.glb",
      file: { clips: expect.arrayContaining(["Wave"]) },
    });
    expect((await add("a.png", PNG)).body.src).toBe("assets/a.png");
    expect((await add("a.png", other)).body.src).toBe("assets/a-2.png");
    expect((await add("a.png", other)).body.src).toBe("assets/a-2.png");
    expect((await add("A.png", PNG)).body.src).toBe("assets/a.png");
    expect(await assets()).toEqual(["a-2.png", "a.png", "robot.glb"]);
    expect(await read("main.scene.yml")).toBe(SCENE);
  });

  it("explains a file that cannot be used, and stores nothing", async () => {
    const { add, assets } = await adding();
    const robot = await fs.readFile(path.join(example, "assets/robot.glb"));
    const large = Buffer.alloc(20 * 1024 * 1024 + 1);
    PNG.copy(large);
    const cases: [string, Buffer, number, string, RegExp][] = [
      ["a.svg", Buffer.from("<svg/>"), 415, "ASSET_UNSUPPORTED", /\.png, \.jpg, \.jpeg, \.webp, \.glb/],
      ["noending", PNG, 415, "ASSET_UNSUPPORTED", /cannot be used in a scene/],
      ["a.png", Buffer.from("no picture"), 415, "ASSET_UNSUPPORTED", /does not match its file type/],
      ["a.png", large, 413, "ASSET_TOO_LARGE", /at most 20 MB. This file has 21 MB/],
      ["half.glb", robot.subarray(0, 5000), 422, "ASSET_DAMAGED", /its end is missing.*Export it again/],
    ];
    for (const [name, data, status, code, message] of cases) {
      const answer = await add(name, data);
      expect([answer.status, answer.body.error.code], name).toEqual([status, code]);
      expect(answer.body.error.message).toMatch(message);
    }
    expect(await assets()).toEqual(["robot.glb"]);
  });

  it("keeps every file in the project's own folder", async () => {
    const { add, root, assets } = await adding();
    for (const name of ["../../../out.png", "..\\..\\out.png", "/etc/out.png"])
      expect((await add(name, PNG)).body.src, name).toBe("assets/out.png");
    expect((await add("...png", PNG)).body.src).toBe("assets/file.png");
    expect(await fs.readdir(root)).toEqual(["clip"]);
    expect(await assets()).toEqual(["file.png", "out.png", "robot.glb"]);
    // A link would lead out of it.
    const outside = await tempDir();
    await fs.rm(path.join(root, "clip/assets"), { recursive: true });
    await fs.symlink(outside, path.join(root, "clip/assets"));
    expect((await add("out.png", PNG)).status).toBe(403);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("refuses a body without a file, one over every limit, and another website", async () => {
    const { app, at, add } = await adding();
    const send = (init: RequestInit) => app.request(at("/files"), { method: "POST", ...init });
    expect((await send({ headers: headers(), body: new FormData() })).status).toBe(422);
    const huge = headers({ "content-length": String(101 * 1024 * 1024), "content-type": "image/png" });
    expect((await send({ headers: huge, body: "x" })).status).toBe(413);
    expect((await send({ headers: headers({ origin: "https://example.com" }), body: "x" })).status).toBe(403);
    expect((await add("a.png", PNG)).status).toBe(201);
  });

  it("knows the files of work that was not saved, also after Studio stops", async () => {
    const { call, open, send, restart, root } = await setup();
    await fs.writeFile(path.join(root, "clip/assets/late.png"), PNG);
    const text = SCENE.replace(
      "nodes:\n",
      "nodes:\n  - { id: late, type: image, space: 2d, src: assets/late.png }\n",
    );
    expect((await call("PUT", `${VIDEO}/draft`, { scene: change(SCENE, text), song: null })).status).toBe(
      204,
    );
    await restart();
    expect((await open()).files.map(({ src }) => src)).toEqual(["assets/robot.glb", "assets/late.png"]);
    expect((await send("GET", `${VIDEO}/files/assets/late.png`)).status).toBe(200);
  });
});

describe("a new video", () => {
  it("starts from an example without mistakes", async () => {
    const { call, root } = await setup();
    const { status, body } = await call("POST", "/videos", { name: "new-one", title: "New one" });
    expect(status).toBe(201);
    const { video, scene, song, files } = VideoDetailSchema.parse(body);
    expect(video).toMatchObject({ path: "new-one", title: "New one", issues: [] });
    expect([...scene.issues, ...song!.issues, ...files.flatMap((file) => file.problem ?? [])]).toEqual([]);
    await fs.access(path.join(root, "new-one/build/track.wav"));
  });

  it("refuses a taken or wrong name, and changes nothing", async () => {
    const { call, root } = await setup({ "taken/notes.txt": "mine" });
    await fs.mkdir(path.join(root, "empty"));
    for (const name of ["taken", "empty", "clip"]) {
      const { status, body } = await call("POST", "/videos", { name, title: "Mine" });
      expect([status, (body as Failure).error.code], name).toEqual([409, "VIDEO_EXISTS"]);
    }
    expect(await fs.readdir(path.join(root, "taken"))).toEqual(["notes.txt"]);
    expect(await fs.readdir(path.join(root, "empty"))).toEqual([]);
    for (const name of ["../out", "Upper", "", "a/b"])
      expect((await call("POST", "/videos", { name, title: "Mine" })).status, name).toBe(422);
  });
});

describe("saving a video", () => {
  it("saves the scene, the song or both, and gives the new fingerprints", async () => {
    const { call, read } = await setup();
    const [scene, song] = [`${SCENE}# one\n`, `${SONG}# two\n`];
    const first = await call("PUT", VIDEO, { scene: change(SCENE, scene) });
    expect(first).toEqual({ status: 200, body: { scene: sha(scene), song: sha(SONG) } });
    const both = { scene: change(scene, SCENE), song: change(SONG, song) };
    expect((await call("PUT", VIDEO, both)).body).toEqual({ scene: sha(SCENE), song: sha(song) });
    expect([await read("main.scene.yml"), await read("track.score.yml")]).toEqual([SCENE, song]);
    expect((await call("PUT", VIDEO, {})).status).toBe(422);
  });

  it("checks the scene against the song that comes with it", async () => {
    const { call, read } = await setup();
    const renamed = SONG.replace(/\blead\b/g, "voice");
    const scene = SCENE.replace("part: lead", "part: voice");
    const alone = await call("PUT", VIDEO, { scene: change(SCENE, scene) });
    expect(alone.status).toBe(422);
    expect((alone.body as Failure).error).toMatchObject({ code: "SCENE_INVALID", path: "main.scene.yml" });
    expect(await read("main.scene.yml")).toBe(SCENE);
    const both = { scene: change(SCENE, scene), song: change(SONG, renamed) };
    expect((await call("PUT", VIDEO, both)).status).toBe(200);
  });

  it("writes neither file when one of them has a mistake", async () => {
    const { call, read } = await setup();
    const answer = await call("PUT", VIDEO, {
      scene: change(SCENE, `${SCENE}# fine\n`),
      song: change(SONG, "version: 9\n"),
    });
    expect(answer.status).toBe(422);
    expect((answer.body as Failure).error.code).toBe("SONG_INVALID");
    expect(await read("main.scene.yml")).toBe(SCENE);
  });

  it("writes neither file when either one changed outside", async () => {
    for (const [which, file] of [
      ["scene", "main.scene.yml"],
      ["song", "track.score.yml"],
    ] as const) {
      const { call, read, root } = await setup();
      const outside = `${await read(file)}# outside\n`;
      await fs.writeFile(path.join(root, "clip", file), outside);
      const { status, body } = await call("PUT", VIDEO, {
        scene: change(SCENE, `${SCENE}# mine\n`),
        song: change(SONG, `${SONG}# mine\n`),
      });
      expect(status).toBe(409);
      expect((body as Failure).error).toMatchObject({
        code: "FILE_CONFLICT",
        details: { files: [{ which, file, currentHash: sha(outside) }] },
      });
      const texts = { "main.scene.yml": SCENE, "track.score.yml": SONG, [file]: outside };
      for (const [name, text] of Object.entries(texts)) expect(await read(name)).toBe(text);
      expect((await fs.readdir(path.join(root, "clip"))).sort()).toHaveLength(5);
    }
  });

  it("lets only one of two saves at the same time win", async () => {
    const { call, read } = await setup();
    const texts = ["a", "b"].map((name) => `${SCENE}# ${name}\n`);
    const answers = await Promise.all(
      texts.map((text) => call("PUT", VIDEO, { scene: change(SCENE, text) })),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(texts[answers.findIndex(({ status }) => status === 200)]).toBe(await read("main.scene.yml"));
  });

  it("takes two large files, but none over 1 MB", async () => {
    const { call } = await setup();
    const large = (text: string, bytes: number) => `${text}# ${'"'.repeat(bytes - text.length - 3)}\n`;
    const fits = { scene: change(SCENE, large(SCENE, 1e6)), song: change(SONG, large(SONG, 1e6)) };
    expect((await call("PUT", VIDEO, fits)).status).toBe(200);
    const over = { scene: change(SCENE, large(SCENE, 1.1e6)) };
    expect((await call("PUT", VIDEO, over)).status).toBe(413);
  });
});

describe("replacing two files as one", () => {
  const files = async () => {
    const dir = await tempDir();
    await write(dir, { one: "1", two: "2" });
    const next = (name: string, from: string) => ({
      absolute: path.join(dir, name),
      baseHash: sha(from),
      data: Buffer.from(`new ${name}`),
    });
    const now = async () => {
      const names = (await fs.readdir(dir)).sort();
      return Object.fromEntries(
        await Promise.all(names.map(async (name) => [name, await fs.readFile(path.join(dir, name), "utf8")])),
      ) as Record<string, string>;
    };
    return { next, now };
  };

  it("replaces both and leaves nothing beside them", async () => {
    const { next, now } = await files();
    await replaceFiles([next("one", "1"), next("two", "2")]);
    expect(await now()).toEqual({ one: "new one", two: "new two" });
  });

  it("puts the first file back when the second one cannot be replaced", async () => {
    const { next, now } = await files();
    let calls = 0;
    let between: Record<string, string> = {};
    const failing = async (from: string, to: string) => {
      if (++calls === 1) return fs.rename(from, to);
      between = await now();
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    };
    const saved = replaceFiles([next("one", "1"), next("two", "2")], failing as typeof fs.rename);
    await expect(saved).rejects.toBeInstanceOf(ReplaceFailed);
    expect(between.one).toBe("new one");
    expect(await now()).toEqual({ one: "1", two: "2" });
  });

  it("replaces nothing when the second file changed", async () => {
    const { next, now } = await files();
    const saved = replaceFiles([next("one", "1"), next("two", "other")]);
    await expect(saved).rejects.toBeInstanceOf(ReplaceConflict);
    expect(await now()).toEqual({ one: "1", two: "2" });
  });
});

describe("the recovery copy of a video", () => {
  it("is offered after Studio stops, and goes away when it is saved", async () => {
    const { call, open, restart } = await setup();
    const mine = { scene: change(SCENE, `${SCENE}# mine\n`), song: change(SONG, `${SONG}# mine\n`) };
    expect((await call("PUT", `${VIDEO}/draft`, mine)).status).toBe(204);
    await restart();
    expect((await open()).draft).toMatchObject(mine);
    expect((await call("PUT", VIDEO, mine)).status).toBe(200);
    expect((await open()).draft).toBeNull();
  });

  it("keeps a text with a mistake, and can be thrown away", async () => {
    const { call, open } = await setup();
    const broken = { scene: change(SCENE, "nodes: [") };
    expect((await call("PUT", `${VIDEO}/draft`, broken)).status).toBe(204);
    expect((await open()).draft).toMatchObject({ ...broken, song: null });
    expect((await call("DELETE", `${VIDEO}/draft`)).status).toBe(204);
    expect((await open()).draft).toBeNull();
  });
});

it("never writes texts to the log", async () => {
  const { call, logs } = await setup();
  await call("PUT", VIDEO, { scene: change(SCENE, `${SCENE}# private words\n`) });
  await call("PUT", VIDEO, { scene: change(SCENE, "private words: [") });
  expect(logs.length).toBeGreaterThan(1);
  expect(logs.join("\n")).not.toContain("private words");
});

describe("a team", () => {
  it("lets viewers look, and applies the access rule of a deck in the same folder", async () => {
    const root = await tempDir();
    for (const name of ["clip", "both"]) await fs.cp(example, path.join(root, name), { recursive: true });
    await write(root, {
      "both/presentation.yml": "title: Deck\nslides: [a.slide.md]\n",
      "both/a.slide.md": "# A\n",
    });
    const config = await tempDir("studio-config-");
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
    const videoDrafts = new VideoDraftStore(await tempDir("studio-drafts-"));
    const app = await makeApp(root, [], {
      mode: "team",
      host: "127.0.0.1",
      authStore,
      settings,
      videoDrafts,
    });
    const base = { host: `127.0.0.1:${PORT}`, origin: `http://127.0.0.1:${PORT}` };
    const url = (at: string) => `http://127.0.0.1:${PORT}/api${at}`;
    const as = async (username: string) => {
      const login = await app.request(url("/auth/login"), {
        method: "POST",
        headers: { ...base, "content-type": "application/json" },
        body: JSON.stringify({ username, password: "password-1234" }),
      });
      const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
      const { csrfToken } = (await login.json()) as { csrfToken: string };
      return (method: string, at: string, body?: unknown) =>
        app.request(url(at), {
          method,
          headers: { ...base, cookie, [CSRF_HEADER]: csrfToken, "content-type": "application/json" },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
    };
    const mine = { scene: change(SCENE, `${SCENE}# mine\n`) };
    const both = `/videos/${idOf("both")}`;
    const file = "/files/assets/robot.glb";

    const viewer = await as("viewer");
    const seen = (await (await viewer("GET", "/workspace")).json()) as Workspace;
    expect(seen.videos.map((video) => video.path)).toEqual(["clip"]);
    expect((await viewer("GET", VIDEO)).status).toBe(200);
    expect((await viewer("GET", VIDEO + file)).status).toBe(200);
    // US-88: a viewer can follow an export. Studio starts no programs for that.
    expect(await (await viewer("GET", `${VIDEO}/exports`)).json()).toEqual({ job: null, missing: [] });
    const wanted = { sceneHash: "a", songHash: "b", formats: ["16x9"], quality: "high" };
    const running = app.jobs.start(
      { deckId: idOf("clip"), preset: "high", format: "scene", outputDir: "clip/build" },
      1,
      ({ signal }) =>
        new Promise((resolve) =>
          signal.addEventListener("abort", () =>
            resolve({ outputDir: "clip/build", files: [], cancelled: true }),
          ),
        ),
      () => ({ code: "INTERNAL", message: "" }),
    );
    expect(await (await viewer("GET", `${VIDEO}/exports`)).json()).toMatchObject({
      job: { id: running.id, state: "running" },
    });
    expect((await viewer("DELETE", `/jobs/${running.id}`)).status).toBe(403);
    expect(app.jobs.get(running.id)!.state).toBe("running");
    for (const [method, at, body] of [
      ["PUT", VIDEO, mine],
      ["PUT", `${VIDEO}/draft`, mine],
      ["DELETE", `${VIDEO}/draft`],
      ["POST", `${VIDEO}/files`],
      ["POST", `${VIDEO}/exports`, wanted],
      ["POST", `${VIDEO}/send`, { file: "main-16x9.mp4", deckId: idOf("both"), existing: "replace" }],
      ["POST", "/videos", { name: "new", title: "New" }],
    ] as const)
      expect((await viewer(method, at, body)).status, `${method} ${at}`).toBe(403);

    const member = await as("member");
    for (const [method, at, body] of [
      ["GET", both],
      ["GET", both + file],
      ["PUT", both, mine],
      ["PUT", `${both}/draft`, mine],
      ["DELETE", `${both}/draft`],
      ["POST", `${both}/files`],
      ["GET", `${both}/exports`],
      ["POST", `${both}/exports`, wanted],
      ["GET", `${both}/send`],
      ["POST", `${both}/send`, { file: "main-16x9.mp4", deckId: idOf("both"), existing: "replace" }],
      // US-74: their own video, but not their deck.
      ["POST", `${VIDEO}/send`, { file: "main-16x9.mp4", deckId: idOf("both"), existing: "replace" }],
    ] as const)
      expect((await member(method, at, body)).status, `${method} ${at}`).toBe(403);
    expect((await member("DELETE", `/jobs/${running.id}`)).status).toBe(200);
    expect((await member("PUT", `${VIDEO}/draft`, mine)).status).toBe(204);
    const draftFor = async (who: typeof member) =>
      ((await (await who("GET", VIDEO)).json()) as VideoDetail).draft;
    expect(await draftFor(member)).toMatchObject(mine);
    expect(await draftFor(viewer)).toBeNull();
    expect(await draftFor(await as("admin"))).toBeNull();
    expect((await app.request(url(VIDEO), { headers: base })).status).toBe(401);
    expect((await app.request(url(VIDEO + file), { headers: base })).status).toBe(401);
  });
});

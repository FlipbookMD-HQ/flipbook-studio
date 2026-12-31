import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createProject } from "@flipbook-md/motion";
import { beforeAll, describe, expect, it } from "vitest";
import { nameInDeck } from "../src/server/send-video.js";
import type { DeckDetail, FinishedVideos, SendVideoResponse } from "../src/shared/api.js";
import { isSentVideo } from "../src/shared/video.js";
import { FOLDER_DECK, headers, makeApp, PORT, SINGLE_DECK, tempDir, write } from "./helpers.js";

// US-74: a finished video goes into a deck and on a slide, as one step.

const idOf = (relative: string) => Buffer.from(relative).toString("base64url");
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const MB = 1024 * 1024;
/** Enough of a video for the checks. */
const video = (words: string, bytes = 100) => {
  const data = Buffer.alloc(bytes, words);
  data.write("\0\0\0\x20ftypisom", 0, "latin1");
  return data;
};
const WIDE = "main-16x9.mp4";
const NAME = "assets/clip-main-16x9.mp4";
const TALK = idOf("talk");
const SINGLE = idOf("single.slide.md");

let example: string;
beforeAll(async () => {
  example = path.join(await tempDir(), "example");
  await createProject(example, { title: "My [best] clip" });
});

async function setup(files: Record<string, Buffer> = { [WIDE]: video("one") }) {
  const root = await tempDir();
  await fs.cp(example, path.join(root, "clip"), { recursive: true });
  for (const [name, data] of Object.entries(FOLDER_DECK)) await write(root, { [`talk/${name}`]: data });
  await write(root, { "single.slide.md": SINGLE_DECK });
  const finish = (name: string, data: Buffer) => fs.writeFile(path.join(root, "clip/build", name), data);
  for (const [name, data] of Object.entries(files)) await finish(name, data);
  const app = await makeApp(root);
  const call = async <T>(method: string, at: string, body?: unknown) => {
    const response = await app.request(`http://127.0.0.1:${PORT}/api${at}`, {
      method,
      headers: headers({ "content-type": "application/json" }),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: (await response.json()) as T };
  };
  type Answer = SendVideoResponse & { error: { code: string; details: { paths: string[] } } };
  const send = (body: object, id = "clip") =>
    call<Answer>("POST", `/videos/${idOf(id)}/send`, { file: WIDE, deckId: TALK, ...body });
  const deck = async (id = TALK) => (await call<DeckDetail>("GET", `/decks/${id}`)).body;
  const read = (name: string) => fs.readFile(path.join(root, name));
  const after = async (id = TALK, slide = -1) => {
    const { slides, hashes, kind, path } = await deck(id);
    const baseHash = hashes[kind === "folder" ? "presentation.yml" : path]!;
    return { slide: { after: slides.at(slide)!.id, baseHash } };
  };
  /** Every file of the workspace with its content. */
  const all = async () => {
    const found = await fs.readdir(root, { recursive: true, withFileTypes: true });
    const names = found.filter((entry) => entry.isFile()).map((e) => path.join(e.parentPath, e.name));
    return Object.fromEntries(
      await Promise.all(
        names.sort().map(async (f) => [path.relative(root, f), sha(await fs.readFile(f))] as const),
      ),
    );
  };
  const move = (direction: "undo" | "redo", id = TALK) =>
    call<{ history: object }>("POST", `/decks/${id}/${direction}`);
  return { root, app, call, send, deck, read, after, all, finish, move };
}

describe("sending a video", () => {
  it("adds a new slide with the video, as one step", async () => {
    const { send, deck, read, after, all, move, root } = await setup();
    const before = await all();
    const { status, body } = await send(await after(TALK, 0));
    expect(status, JSON.stringify(body)).toBe(201);
    expect(body).toEqual({ deckId: TALK, slideId: "slides/03_slide.slide.md", path: NAME });
    expect((await read(`talk/${NAME}`)).equals(video("one"))).toBe(true);
    const { slides } = await deck();
    expect(slides.map(({ id }) => id)).toEqual([
      "slides/01.slide.md",
      "slides/03_slide.slide.md",
      "slides/02.slide.md",
    ]);
    expect(slides[1]!.draft.markdown).toBe(`![My best clip](${NAME})`);
    expect(slides[1]!.html).toContain("<video");
    const sent = await all();

    expect((await move("undo")).body.history).toEqual({ undo: null, redo: "Send video My [best] clip" });
    const undone = await all();
    for (const name of Object.keys(undone)) if (name.startsWith(".flipbook-studio-tmp")) delete undone[name];
    expect(undone).toEqual(before);
    expect((await move("redo")).status).toBe(200);
    expect(await all()).toEqual(sent);
    expect(await fs.readdir(path.join(root, ".flipbook-studio-tmp/videos"))).toEqual([]);
  });

  it("adds it to the end of a slide, in both kinds of decks, and keeps the notes", async () => {
    const { send, deck, read, root } = await setup();
    const folder = "talk/slides/02.slide.md";
    await fs.writeFile(path.join(root, folder), "# Second\n\nText.\n\n<!-- notes: Say hello. -->\n");
    for (const [id, slide] of [
      [TALK, "slides/02.slide.md"],
      [SINGLE, "#0"],
    ] as const) {
      const { slides, hashes } = await deck(id);
      const { file } = slides.find((other) => other.id === slide)!;
      const { status, body } = await send({ deckId: id, slide: { in: slide, baseHash: hashes[file] } });
      expect(status, JSON.stringify(body)).toBe(201);
      expect(body.slideId).toBe(slide);
      const now = (await deck(id)).slides;
      expect(now).toHaveLength(2);
      expect(now.find((other) => other.id === slide)!.draft.markdown).toMatch(
        /(Text|Hello)\.\n\n!\[My best clip\]\(assets\/clip-main-16x9\.mp4\)$/,
      );
    }
    expect((await deck()).slides[1]!.draft.notes).toBe("Say hello.");
    expect((await read(NAME)).equals(video("one"))).toBe(true);
  });

  it("copies nothing when the deck changed meanwhile", async () => {
    const { send, deck, after, all, call, root } = await setup();
    const place = await after();
    const old = (await deck()).hashes["slides/01.slide.md"];
    await fs.appendFile(path.join(root, "talk/presentation.yml"), "# mine\n");
    await fs.appendFile(path.join(root, "talk/slides/01.slide.md"), "Mine.\n");
    const before = await all();
    for (const body of [
      place,
      { slide: { in: "slides/01.slide.md", baseHash: old } },
      { slide: { in: "slides/gone.slide.md", baseHash: old } },
      { ...place, existing: "replace" },
    ]) {
      const answer = await send(body);
      expect([answer.status, answer.body.error.code]).toEqual([409, "FILE_CONFLICT"]);
    }
    // The place is gone, but the list of slides is the one that was read.
    const gone = await send({ slide: { ...(await after()).slide, after: "slides/gone.slide.md" } });
    expect(gone.status).toBeGreaterThanOrEqual(400);
    expect(await all()).toEqual(before);
    expect((await call("GET", `/decks/${TALK}/history`)).body).toEqual({ undo: null, redo: null });
  });

  it("asks before it replaces an earlier version, or keeps both", async () => {
    const { send, read, after, finish, move, deck } = await setup();
    await send(await after());
    await finish(WIDE, video("two"));
    const asked = await send(await after());
    expect([asked.status, asked.body.error.code]).toEqual([409, "VIDEO_EXISTS"]);
    expect(asked.body.error.details.paths).toEqual([NAME]);
    expect((await read(`talk/${NAME}`)).equals(video("one"))).toBe(true);

    // The slide stays as it is, and shows the new version.
    const replaced = await send({ existing: "replace" });
    expect(replaced.body).toEqual({ deckId: TALK, slideId: null, path: NAME });
    expect((await deck()).slides).toHaveLength(3);
    expect((await read(`talk/${NAME}`)).equals(video("two"))).toBe(true);
    await move("undo");
    expect((await read(`talk/${NAME}`)).equals(video("one"))).toBe(true);
    await move("redo");
    expect((await read(`talk/${NAME}`)).equals(video("two"))).toBe(true);

    await finish(WIDE, video("three"));
    const second = NAME.replace(".mp4", "-2.mp4");
    expect((await send({ ...(await after()), existing: "keep" })).body.path).toBe(second);
    expect((await read(`talk/${NAME}`)).equals(video("two"))).toBe(true);
    // With two of them, the choice needs a name.
    expect((await send({ existing: "replace" })).status).toBe(422);
    await finish(WIDE, video("four"));
    expect((await send({ existing: "replace", path: second })).status).toBe(201);
    expect((await read(`talk/${second}`)).equals(video("four"))).toBe(true);
    expect((await read(`talk/${NAME}`)).equals(video("two"))).toBe(true);
    expect((await send({ existing: "replace", path: "assets/logo.svg" })).status).toBe(409);
    expect((await send({})).status).toBe(422);
  });

  it("takes a video that is too large for the usual history, and undoes it", async () => {
    const [one, two] = [video("one", 40 * MB), video("two", 41 * MB)];
    const { send, read, after, finish, move, root } = await setup({ [WIDE]: one });
    expect((await send(await after())).status).toBe(201);
    await finish(WIDE, two);
    expect((await send({ existing: "replace" })).status).toBe(201);
    await move("undo");
    expect((await read(`talk/${NAME}`)).equals(one)).toBe(true);
    await move("undo");
    await expect(read(`talk/${NAME}`)).rejects.toThrow("ENOENT");
    await move("redo");
    await move("redo");
    expect((await read(`talk/${NAME}`)).equals(two)).toBe(true);
    // Another program's version is never thrown away.
    await fs.writeFile(path.join(root, "talk", NAME), "other");
    expect((await move("undo")).status).toBe(409);
    expect((await read(`talk/${NAME}`)).toString()).toBe("other");
  });

  it("refuses a video over 64 MB, one that is not there and one that is no video", async () => {
    const { send, after, all, finish } = await setup({ [WIDE]: video("one", 64 * MB + 1) });
    const place = await after();
    const before = await all();
    const code = async (body: object) => {
      const answer = await send(body);
      return [answer.status, answer.body.error.code];
    };
    expect(await code(place)).toEqual([413, "VIDEO_TOO_LARGE_FOR_DECK"]);
    expect(await code({ ...place, file: "../../talk/assets/logo.svg" })).toEqual([404, "ASSET_NOT_FOUND"]);
    expect(await code({ ...place, file: "track.wav" })).toEqual([404, "ASSET_NOT_FOUND"]);
    expect(await code({ ...place, deckId: idOf("nothing") })).toEqual([413, "VIDEO_TOO_LARGE_FOR_DECK"]);
    expect(await all()).toEqual(before);
    await finish(WIDE, Buffer.from("no video at all"));
    expect(await code(place)).toEqual([422, "ASSET_DAMAGED"]);
    expect(await code({ ...place, deckId: idOf("nothing") })).toEqual([404, "DECK_NOT_FOUND"]);
  });

  it("does not write through a link that leaves the workspace", async () => {
    const { send, after, root } = await setup();
    const outside = await tempDir();
    await fs.rm(path.join(root, "talk/assets"), { recursive: true });
    await fs.symlink(outside, path.join(root, "talk/assets"));
    expect((await send(await after())).status).toBeGreaterThanOrEqual(400);
    expect(await fs.readdir(outside)).toEqual([]);
  });

  it("removes what undo kept when Studio closes", async () => {
    const { app, send, after, finish, root } = await setup();
    await send(await after());
    await finish(WIDE, video("two"));
    await send({ existing: "replace" });
    expect(await fs.readdir(path.join(root, ".flipbook-studio-tmp/videos"))).toHaveLength(1);
    await app.shutdown();
    expect(await fs.readdir(root)).not.toContain(".flipbook-studio-tmp");
  });
});

describe("the finished videos", () => {
  it("tells which ones are older than the project", async () => {
    const { call, root } = await setup({ [WIDE]: video("one"), "main-9x16.mp4": video("tall", 200) });
    const list = async () => (await call<FinishedVideos>("GET", `/videos/${idOf("clip")}/send`)).body;
    const at = (name: string, seconds: number) => {
      const time = new Date(Date.UTC(2026, 0, 1, 0, 0, seconds));
      return fs.utimes(path.join(root, "clip", name), time, time);
    };
    for (const name of ["project.yml", "main.scene.yml", "track.score.yml"]) await at(name, 10);
    for (const name of await fs.readdir(path.join(root, "clip/assets"))) await at(`assets/${name}`, 10);
    await at(`build/${WIDE}`, 11);
    await at("build/main-9x16.mp4", 9);
    expect(await list()).toEqual({
      videos: [
        { format: "9x16", file: "main-9x16.mp4", bytes: 200, isOld: true, name: "clip-main-9x16.mp4" },
        { format: "16x9", file: WIDE, bytes: 100, isOld: false, name: "clip-main-16x9.mp4" },
      ],
      limit: 64 * MB,
    });
    await at("track.score.yml", 12);
    expect((await list()).videos.map(({ isOld }) => isOld)).toEqual([true, true]);
    // US-66: a recording that changed counts too.
    const song = path.join(root, "clip/track.score.yml");
    const voice = "  - { id: voice, audio: { src: assets/voice.wav, at: 0 } }\n";
    await fs.writeFile(song, `${(await fs.readFile(song, "utf8")).trimEnd()}\n${voice}`);
    await fs.writeFile(path.join(root, "clip/assets/voice.wav"), "a voice");
    await at("track.score.yml", 10);
    await at("assets/voice.wav", 10);
    expect((await list()).videos.map(({ isOld }) => isOld)).toEqual([true, false]);
    await at("assets/voice.wav", 12);
    expect((await list()).videos.map(({ isOld }) => isOld)).toEqual([true, true]);
    await fs.rm(path.join(root, "clip/build"), { recursive: true });
    expect((await list()).videos).toEqual([]);
  });

  it("gives every project and format its own name in a deck", () => {
    expect(nameInDeck("My Café", WIDE)).toBe("my-cafe-main-16x9.mp4");
    const names = [
      ...["歌", "絵"].map((project) => nameInDeck(project, WIDE)),
      ...["a", "b"].map((end) => nameInDeck("x".repeat(200) + end, WIDE)),
      nameInDeck("x".repeat(200) + "a", "main-9x16.mp4"),
    ];
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9-]{1,84}\.mp4$/);
    for (const [file, is] of [
      ["clip-main-16x9.mp4", true],
      ["clip-main-16x9-2.mp4", true],
      ["clip-main-16x9-b.mp4", false],
      ["my-clip-main-16x9.mp4", false],
      ["clip-main-9x16.mp4", false],
    ] as const)
      expect(isSentVideo(`assets/${file}`, "clip-main-16x9.mp4"), file).toBe(is);
  });
});

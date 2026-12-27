import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SongDraftStore } from "../src/server/song-drafts.js";
import { tempDir } from "./helpers.js";

const DAY = 24 * 60 * 60 * 1000;
const key = { workspace: "/w", song: "a", user: "solo" };
const draft = { baseHash: "a".repeat(64), text: "seed: 1\n" };

describe("song recovery copies", () => {
  it("survives a restart, and belongs to one song and one account", async () => {
    const dir = path.join(await tempDir(), "song-drafts");
    await new SongDraftStore(dir).write(key, draft);
    const again = new SongDraftStore(dir);
    expect(await again.read(key)).toEqual({ ...draft, savedAt: expect.any(String) });
    for (const other of [{ workspace: "/v" }, { song: "b" }, { user: "ana" }])
      expect(await again.read({ ...key, ...other })).toBeNull();
    await again.remove(key);
    await again.remove(key);
    expect(await again.read(key)).toBeNull();
  });

  it.skipIf(process.platform === "win32")("can be read only by the person who runs Studio", async () => {
    const dir = path.join(await tempDir(), "song-drafts");
    await new SongDraftStore(dir).write(key, draft);
    const [name, ...rest] = await fs.readdir(dir);
    expect(rest).toEqual([]);
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(path.join(dir, name!))).mode & 0o777).toBe(0o600);
  });

  it("is forgotten after 30 days, when read or when Studio starts", async () => {
    const dir = await tempDir();
    let now = Date.parse("2026-12-01T00:00:00Z");
    const store = new SongDraftStore(dir, () => now);
    await store.write(key, draft);
    await store.write({ ...key, song: "b" }, draft);
    await fs.writeFile(path.join(dir, "notes.json"), "{}");
    now += 29 * DAY;
    await store.sweep();
    expect(await fs.readdir(dir)).toHaveLength(3);
    now += 2 * DAY;
    expect(await store.read(key)).toBeNull();
    expect(await fs.readdir(dir)).toHaveLength(2);
    await store.sweep();
    expect(await fs.readdir(dir)).toEqual(["notes.json"]);
  });

  it("treats a damaged copy as none, and says when it cannot write", async () => {
    const dir = await tempDir();
    const store = new SongDraftStore(dir);
    await store.write(key, draft);
    const [name] = await fs.readdir(dir);
    await fs.writeFile(path.join(dir, name!), '{"text":');
    expect(await store.read(key)).toBeNull();
    const blocked = new SongDraftStore(path.join(dir, name!));
    await expect(blocked.write(key, draft)).rejects.toMatchObject({ code: "WRITE_FAILED" });
  });
});

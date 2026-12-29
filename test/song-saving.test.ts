import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiError } from "../src/shared/api.js";
import { SongDocument } from "../src/ui/song/document.js";
import { Saver } from "../src/ui/song/saving.js";

const SONG = fs.readFileSync(new URL("../fixtures/songs/my-song/track.score.yml", import.meta.url), "utf8");

describe("the song document", () => {
  const seed = (doc: SongDocument) => doc.getState().score.seed;

  it("undoes and redoes every step, to the exact text", () => {
    const doc = new SongDocument(SONG);
    const texts = [SONG];
    for (const value of [8, 9, 10]) {
      expect(doc.set(["seed"], value)).toBeNull();
      texts.push(doc.getState().text);
    }
    for (const text of texts.slice(0, -1).reverse()) {
      doc.undo();
      expect(doc.getState().text).toBe(text);
    }
    expect(doc.getState()).toMatchObject({ canUndo: false, canRedo: true });
    doc.undo();
    for (const text of texts.slice(1)) {
      doc.redo();
      expect(doc.getState().text).toBe(text);
    }
    expect(doc.getState()).toMatchObject({ canUndo: true, canRedo: false });
  });

  it("forgets what was undone when something new changes", () => {
    const doc = new SongDocument(SONG);
    doc.set(["seed"], 8);
    doc.undo();
    doc.set(["seed"], 9);
    expect(doc.getState().canRedo).toBe(false);
    doc.undo();
    expect(seed(doc)).toBe(7);
  });

  it("takes a whole drag as one step, and the next drag as another", () => {
    const doc = new SongDocument(SONG);
    for (const value of [8, 9, 10]) doc.set(["seed"], value, "drag 1");
    for (const value of [11, 12]) doc.set(["seed"], value, "drag 2");
    doc.undo();
    expect(seed(doc)).toBe(10);
    doc.undo();
    expect(seed(doc)).toBe(7);
    doc.redo();
    // The step is finished: going on with the same name starts a new one.
    doc.set(["seed"], 20, "drag 1");
    doc.undo();
    expect(seed(doc)).toBe(10);
  });

  it("keeps every seed that a part had, through undo and other changes", () => {
    const doc = new SongDocument(SONG);
    const tried = () => doc.getState().tried.get("lead");
    const path = ["parts", 0, "seed"];
    expect(tried()).toEqual([7]);
    doc.set(path, 11);
    doc.set(path, 12);
    doc.undo();
    doc.undo();
    expect(tried()).toEqual([12, 11, 7]);
    doc.set(path, 11);
    doc.set(["seed"], 8);
    expect(tried()).toEqual([12, 11, 7]);
    // Without its own seed, the part follows the song again.
    expect(doc.remove(path)).toBeNull();
    expect(doc.getState().score.parts[0]).not.toHaveProperty("seed");
    expect(tried()).toEqual([8, 12, 11, 7]);
    expect(doc.remove(path)).toContain("no parts.0.seed");
  });

  it("makes no step out of a mistake or of nothing", () => {
    const doc = new SongDocument(SONG);
    expect(doc.set(["duration"], 999)).toContain("300");
    expect(doc.set(["parts", 9, "gain"], 1)).toContain("no place");
    expect(doc.set(["seed"], 7)).toBeNull();
    expect(doc.getState()).toMatchObject({ text: SONG, canUndo: false });
  });
});

describe("saving", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A server in memory. Set `fail` to make its answers fail. */
  function setup(options: { text?: string; copied?: string } = {}) {
    const server = {
      file: "one",
      copy: options.copied ?? (null as string | null),
      calls: [] as string[],
      fail: null as null | "away" | ApiError["code"],
    };
    const answer = async (call: string) => {
      server.calls.push(call);
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (server.fail) throw server.fail;
    };
    const saver = new Saver(
      {
        async save({ hash: base }, text) {
          await answer(`save ${base} ${text}`);
          if (base !== `#${server.file}`) throw "FILE_CONFLICT";
          server.file = text;
          server.copy = null;
          return { hash: `#${text}` };
        },
        async putCopy({ hash: base }, text) {
          await answer(`copy ${base} ${text}`);
          server.copy = text;
        },
        async deleteCopy() {
          await answer("delete");
          server.copy = null;
        },
        explain: (error) => (error === "away" ? null : { code: error as ApiError["code"], message: "no" }),
      },
      { text: "one", hash: "#one" },
      options,
    );
    return { server, saver, wait: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
  }

  it("waits until a text is saved, also while Studio is away, or until the save is refused", async () => {
    const { server, saver, wait } = setup();
    const never = new AbortController().signal;
    server.fail = "away";
    const saved = vi.fn();
    void saver.saveNow("two", never).then(saved);
    await wait(5000);
    expect(saved).not.toHaveBeenCalled();
    server.fail = null;
    await wait(4000);
    expect(saved.mock.calls[0]![0]).toMatchObject({ saved: { text: "two", hash: "#two" }, error: null });

    server.fail = "WRITE_FAILED";
    const refused = saver.saveNow("three", never);
    await wait(200);
    expect(await refused).toMatchObject({ saved: { text: "two" }, error: { code: "WRITE_FAILED" } });
    server.fail = null;
    server.file = "changed outside";
    const conflict = saver.saveNow("four", never);
    await wait(200);
    expect(await conflict).toMatchObject({ conflict: true });

    const stop = new AbortController();
    const stopped = saver.saveNow("five", stop.signal).catch(() => "stopped");
    stop.abort();
    expect(await stopped).toBe("stopped");
  });

  it("copies unsaved work a second after the last change", async () => {
    const { server, saver, wait } = setup();
    saver.edit("two");
    await wait(900);
    saver.edit("three");
    await wait(900);
    expect(server.calls).toEqual([]);
    await wait(300);
    expect(server.calls).toEqual(["copy #one three"]);
  });

  it("removes the copy when the work is undone, also after it was restored", async () => {
    const { server, saver, wait } = setup({ text: "two", copied: "two" });
    saver.edit("one");
    await wait(1200);
    expect(server.calls).toEqual(["delete"]);
    expect(server.copy).toBeNull();
  });

  it("never lets an old copy arrive after a save", async () => {
    const { server, saver, wait } = setup();
    saver.edit("two");
    await wait(1050); // The copy is on its way.
    saver.save();
    await wait(5000);
    expect(server.calls).toEqual(["copy #one two", "save #one two"]);
    expect(server).toMatchObject({ file: "two", copy: null });
    expect(saver.getState()).toMatchObject({ saved: { text: "two", hash: "#two" }, saving: false });
  });

  it("copies what was changed while it was saving", async () => {
    const { server, saver, wait } = setup();
    saver.edit("two");
    saver.save();
    await wait(50);
    saver.edit("three");
    await wait(5000);
    expect(server).toMatchObject({ file: "two", copy: "three" });
    expect(server.calls.at(-1)).toBe("copy #two three");
  });

  it("keeps trying while the server is away, then saves what was asked for", async () => {
    const { server, saver, wait } = setup();
    server.fail = "away";
    saver.edit("two");
    saver.save();
    await wait(200);
    expect(saver.getState()).toMatchObject({ away: true, saving: false, error: null });
    saver.edit("three");
    await wait(20_000);
    expect(server.file).toBe("one");
    server.fail = null;
    await wait(10_000);
    expect(server).toMatchObject({ file: "two", copy: "three" });
    expect(saver.getState()).toMatchObject({ away: false, saved: { text: "two" } });
  });

  it("asks about a changed file, and keeps the copy meanwhile", async () => {
    const { server, saver, wait } = setup();
    server.file = "theirs";
    saver.edit("two");
    saver.save();
    await wait(5000);
    expect(saver.getState()).toMatchObject({ conflict: true, error: null, saved: { text: "one" } });
    expect(server).toMatchObject({ file: "theirs", copy: "two" });
    saver.accept({ text: "theirs", hash: "#theirs" });
    saver.save();
    await wait(5000);
    expect(server).toMatchObject({ file: "two", copy: null });
    expect(saver.getState().conflict).toBe(false);
  });

  it("shows why a save was refused and does not repeat it", async () => {
    const { server, saver, wait } = setup();
    server.fail = "SONG_INVALID";
    saver.edit("two");
    saver.save();
    await wait(150);
    expect(saver.getState().error).toMatchObject({ code: "SONG_INVALID" });
    server.fail = null;
    await wait(10_000);
    expect(server).toMatchObject({ file: "one", copy: "two" });
  });

  it("writes the copy at once when the page closes, and nothing after that", async () => {
    const { server, saver, wait } = setup();
    server.fail = "away";
    saver.edit("two");
    saver.close();
    await wait(60_000);
    expect(server.calls).toEqual(["copy #one two"]);
  });
});

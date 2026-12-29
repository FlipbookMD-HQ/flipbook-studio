import fs from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createProject } from "@flipbook-md/motion";
import type { VideoFile } from "../src/shared/api.js";
import { setInSong } from "../src/ui/song/edit.js";
import { ProjectDocument, sameTexts } from "../src/ui/video/document.js";
import { changedFiles, changesOf, withFile } from "../src/ui/video/versions.js";
import { tempDir } from "./helpers.js";

let SCENE: string;
let SONG: string;
beforeAll(async () => {
  const dir = path.join(await tempDir(), "example");
  await createProject(dir, { title: "Example" });
  SCENE = await fs.readFile(path.join(dir, "main.scene.yml"), "utf8");
  SONG = await fs.readFile(path.join(dir, "track.score.yml"), "utf8");
});

const robot: VideoFile = {
  src: "assets/robot.glb",
  type: "character",
  version: "1",
  clips: ["Idle", "Wave", "Jump"],
  problem: null,
};
const names = { scene: "main.scene.yml", song: "track.score.yml" };
const open = (scene = SCENE, song = SONG) =>
  new ProjectDocument({ texts: { scene, song }, names, files: [robot] });
const lines = (text: string) => text.split("\n");
/** The lines that differ. */
const changed = (before: string, after: string) =>
  lines(after).filter((line, i) => line !== lines(before)[i]);

describe("the document of a video", () => {
  it("opens the scene with the song beside it", () => {
    const { scene, score, songIssues, canUndo } = open().getState();
    expect(scene.issues).toEqual([]);
    expect(scene.scene!.duration).toBe(score!.duration);
    expect(songIssues).toEqual([]);
    expect(canUndo).toBe(false);
  });

  it("undoes and redoes changes of the scene, the song and both in their order", () => {
    const doc = open();
    const seen = [doc.getState().texts];
    const did = (problem: string | null) => {
      expect(problem).toBeNull();
      seen.push(doc.getState().texts);
    };
    did(doc.setInScene(["background"], "#112233"));
    did(doc.song.set(["seed"], 99));
    did(
      doc.editBoth(({ scene, song }) => ({
        scene: scene.replace("part: lead", "part: voice"),
        song: song.replace(/\blead\b/g, "voice"),
      })),
    );
    did(doc.setInScene(["fps"], 60));
    const steps = [["scene"], ["song"], ["scene", "song"], ["scene"]];
    for (let i = steps.length - 1; i >= 0; i--) {
      expect(doc.undo().sort()).toEqual(steps[i]);
      expect(doc.getState().texts).toEqual(seen[i]);
    }
    expect(doc.getState()).toMatchObject({ canUndo: false, canRedo: true });
    expect(doc.undo()).toEqual([]);
    for (const [i, step] of steps.entries()) {
      expect(doc.redo().sort()).toEqual(step);
      expect(doc.getState().texts).toEqual(seen[i + 1]);
    }
    expect(doc.getState()).toMatchObject({ canUndo: true, canRedo: false });
  });

  it("takes a drag as one step, also after a change of the other text", () => {
    const doc = open();
    for (const color of ["#000001", "#000002", "#000003"]) doc.setInScene(["background"], color, "a");
    doc.song.set(["seed"], 5);
    doc.setInScene(["background"], "#000004", "a");
    doc.undo();
    expect(doc.getState().scene.scene!.background).toBe("#000003");
    doc.undo();
    doc.undo();
    expect(doc.getState().texts).toEqual({ scene: SCENE, song: SONG });
  });

  it("refuses a change with a mistake, and changes nothing", () => {
    const doc = open();
    expect(doc.setInScene(["duration"], -1)).toEqual(expect.any(String));
    expect(doc.setInScene(["animations", 4, "part"], "nobody")).toEqual(expect.any(String));
    expect(doc.song.set(["duration"], -1)).toEqual(expect.any(String));
    const broken = doc.editBoth(({ scene, song }) => ({ scene, song: song.replace(/\blead\b/g, "voice!") }));
    expect(broken).toEqual(expect.any(String));
    expect(doc.getState()).toMatchObject({ texts: { scene: SCENE, song: SONG }, canUndo: false });
  });

  it("lets the song lose a part that the scene follows, and says so", () => {
    const doc = open();
    expect(doc.editSong((song) => song.replace(/\blead\b/g, "voice"))).toBeNull();
    const { scene } = doc.getState();
    expect(scene.scene).toBeNull();
    expect(scene.issues[0]!.message).toContain("lead");
    expect(doc.setInScene(["fps"], 24)).toContain("mistake");
    doc.undo();
    expect(doc.getState().scene.issues).toEqual([]);
  });

  it("keeps the song usable beside a scene with a mistake, and the other way around", () => {
    const wrongScene = open(SCENE.replace("type: light", "type: lamp"));
    expect(wrongScene.getState().scene.issues[0]!.line).toBeGreaterThan(0);
    expect(wrongScene.song.set(["seed"], 3)).toBeNull();
    const wrongSong = open(SCENE, "version: 1\nduration: [");
    expect(wrongSong.getState()).toMatchObject({ score: null, scene: { issues: [] } });
    expect(wrongSong.setInScene(["background"], "#123456")).toBeNull();
    expect(wrongSong.song.set(["seed"], 3)).toContain("mistake");
    // Fixed in another program: not a step.
    wrongSong.reload({ song: SONG });
    expect(wrongSong.getState().score).not.toBeNull();
    expect(wrongSong.undo()).toEqual(["scene"]);
    expect(wrongSong.getState().texts).toEqual({ scene: SCENE, song: SONG });
  });

  it("notices when a file of the scene is fixed", () => {
    const problem = { code: "ASSET_INVALID", message: "Not a model.", hint: "Use another file." };
    const doc = new ProjectDocument({
      texts: { scene: SCENE, song: SONG },
      names,
      files: [{ src: robot.src, type: robot.type, version: "0", problem }],
    });
    const ids = () => doc.getState().scene.scene!.nodes.map((node) => node.id);
    expect(ids()).not.toContain("robot");
    doc.setFiles([robot]);
    expect(ids()).toContain("robot");
    expect(doc.getState().canUndo).toBe(false);
  });
});

describe("changing the text of a scene", () => {
  it("changes one line, and keeps every comment and style", () => {
    const text = `# My scene
version: 1   # always one
duration: 3.0
"background":   '#0B1020' # dark
nodes:
- {id: a, type: text, space: 2d, text: "It's \\"A\\"", position: [0,   0.5]} # tight
-   id: b # loose
    type: shape
    space: 2d
    shape: rect
    size: [ 1, 1 ]

# the end`;
    for (const [at, value, line] of [
      [["duration"], 4, "duration: 4"],
      [["background"], "#ffffff", `"background":   "#ffffff" # dark`],
      [
        ["nodes", 0, "position", 1],
        0.25,
        `- {id: a, type: text, space: 2d, text: "It's \\"A\\"", position: [0,   0.25]} # tight`,
      ],
      [["nodes", 1, "shape"], "circle", "    shape: circle"],
    ] as const) {
      const doc = new ProjectDocument({
        texts: { scene: text, song: null },
        names: { scene: "a.scene.yml", song: null },
        files: [],
      });
      expect(doc.getState().scene.issues).toEqual([]);
      expect(doc.setInScene(at, value)).toBeNull();
      expect(changed(text, doc.getState().texts.scene)).toEqual([line]);
      doc.undo();
      expect(doc.getState().texts.scene).toBe(text);
    }
  });

  it("puts a new field in its usual place", () => {
    const doc = open(SCENE.replace(/^background: .*\n/m, ""));
    expect(doc.setInScene(["background"], "#abcdef")).toBeNull();
    const all = lines(doc.getState().texts.scene);
    expect(all[all.indexOf('background: "#abcdef"') - 1]).toMatch(/^timing:/);
  });

  it("changes only the chosen object when a value is shared", () => {
    const text = `version: 1
duration: 2
nodes:
  - { id: a, type: shape, space: 2d, shape: rect, size: &size [1, 1] } # first
  - { id: b, type: shape, space: 2d, shape: rect, size: *size }
`;
    const first = setInSong(text, ["nodes", 0, "size", 0], 2);
    expect(first).toContain("[2, 1] } # first");
    const doc = new ProjectDocument({
      texts: { scene: first, song: null },
      names: { scene: "a.scene.yml", song: null },
      files: [],
    });
    expect(doc.getState().scene.scene!.nodes.map((node) => "size" in node && node.size)).toEqual([
      [2, 1],
      [1, 1],
    ]);
  });
});

describe("what is sent to the server", () => {
  const saved = { text: { scene: "a", song: "b" }, hash: { scene: "#a", song: "#b" } };
  it("is only what changed, with the version it started from", () => {
    expect(changesOf(saved, { scene: "a", song: "c" })).toEqual({
      scene: null,
      song: { baseHash: "#b", text: "c" },
    });
    expect(changesOf(saved, saved.text)).toEqual({ scene: null, song: null });
    expect(sameTexts(saved.text, { scene: "a", song: "b" })).toBe(true);
  });
  it("starts from the version on disk once the user has decided about that file", () => {
    const disk = { text: { scene: "x", song: "y" }, hash: { scene: "#x", song: "#y" } };
    expect(changedFiles(saved, disk)).toEqual(["scene", "song"]);
    const next = withFile(saved, disk, "scene");
    expect(changedFiles(next, disk)).toEqual(["song"]);
    expect(changesOf(next, { scene: "mine", song: "b" })).toEqual({
      scene: { baseHash: "#x", text: "mine" },
      song: null,
    });
  });
});

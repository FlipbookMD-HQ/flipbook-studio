import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  animate,
  follow,
  freeTime,
  goalsOf,
  keyAt,
  moveKey,
  nearestBeat,
  removeKey,
  setInAnimation,
  setKey,
  sourcesFor,
  takenBy,
  valueOfKeys,
  type Goal,
  type Source,
  type Way,
} from "../src/ui/video/animations.js";
import { ProjectDocument } from "../src/ui/video/document.js";

// US-68: what follows the music, and keyframes.

const SONG = readFileSync(
  fileURLToPath(new URL("../starter/track.score.yml", import.meta.resolve("@flipbook-md/motion"))),
  "utf8",
);
const NODES = `version: 1
duration: 8
nodes:
  # The square.
  - { id: a, type: shape, space: 2d, shape: rect, position: [0.1, 0.2], scale: 2 } # a
  - { id: lamp, type: light, space: 3d, kind: point }
  - { id: robot, type: character, space: 3d, src: robot.glb, idle: Idle }
`;
const CLIPS = ["Idle", "Wave", "Jump"];
const open = (scene = NODES, song: string | null = null) =>
  new ProjectDocument({
    texts: { scene, song },
    names: { scene: "main.scene.yml", song: song && "track.score.yml" },
    files: [{ src: "robot.glb", type: "character", clips: CLIPS, problem: null, version: "1" }] as never,
  });
const TRACK = { duration: 8, notes: ["lead", "kick"], energy: ["lead", "kick"] };
const START = { track: TRACK, clips: CLIPS, time: 1 };
type Edit = Parameters<ProjectDocument["editScene"]>[0];
function change(doc: ProjectDocument, edit: Edit) {
  const before = doc.getState().texts.scene;
  expect(doc.editScene(edit)).toBeNull();
  const after = doc.getState().texts.scene;
  doc.undo();
  expect(doc.getState().texts.scene).toBe(before);
  doc.redo();
  return after;
}
const add = (doc: ProjectDocument, id: string, goal: Goal, source: Source, way?: Way) =>
  change(doc, (text, scene) => animate(text, scene, id, goal, source, START, way).text);
const animationsOf = (doc: ProjectDocument) => parse(doc.getState().texts.scene).animations;
const sceneOf = (doc: ProjectDocument) => doc.getState().scene.scene!;

describe("music links", () => {
  it("adds every setting with everything that it can follow", () => {
    for (const { id, type, kind } of sceneOf(open()).nodes) {
      const goals = goalsOf({ type, ...(kind ? { kind } : {}) }, type === "character" ? CLIPS : []);
      for (const goal of goals) {
        for (const source of sourcesFor(goal, TRACK)) {
          const doc = open();
          const text = add(doc, id, goal, source);
          expect(text, `${id} ${goal} ${source}`).toContain("# The square.");
          expect(sceneOf(doc).animations[0]).toMatchObject({ node: id, source });
        }
      }
    }
  });
  it("writes them like the examples, with the timing file that the CLI needs", () => {
    const text = add(open(), "a", "scale", "beat");
    expect(text).toContain("timing: build/beats.json");
    expect(text).toContain(
      "- { target: a.scale, on: beat, every: 1, from: 2.5, to: 2, length: 0.3, ease: out }",
    );
    expect(add(open(), "robot", "clip", "note")).toContain(
      "- { target: robot, on: note, part: lead, clip: Wave }",
    );
    expect(add(open(), "a", "scale", "keys")).not.toContain("timing");
  });
  it("offers only what can work", () => {
    expect(sourcesFor("scale", null)).toEqual(["keys"]);
    expect(sourcesFor("clip", null)).toEqual([]);
    expect(sourcesFor("clip", TRACK)).toEqual(["beat", "note"]);
    // A recording has no notes.
    expect(sourcesFor("scale", { ...TRACK, notes: [] })).toEqual(["beat", "energy", "keys"]);
    expect(goalsOf({ type: "light", kind: "ambient" }, [])).toEqual(["intensity", "color"]);
  });
  it("explains a second animation, and replaces it or uses a group", () => {
    const doc = open();
    add(doc, "a", "scale", "beat");
    const taken = takenBy(doc.getState().texts.scene, sceneOf(doc), "a", "scale");
    expect(taken).toMatchObject({ instead: "replace", noGroup: null });
    expect(taken!.why).toContain("only one can change it");
    add(doc, "a", "scale", "energy", "replace");
    expect(animationsOf(doc)).toHaveLength(1);
    expect(animationsOf(doc)[0].on).toBe("energy");
    add(doc, "a", "scale", "note", "group");
    expect(animationsOf(doc).map(({ target }: { target: string }) => target)).toEqual([
      "a.scale",
      "group.scale",
    ]);
    add(doc, "a", "color", "beat");
    expect(takenBy(doc.getState().texts.scene, sceneOf(doc), "a", "color")!.noGroup).toContain("no color");
    add(doc, "robot", "clip", "beat");
    expect(takenBy(doc.getState().texts.scene, sceneOf(doc), "robot", "clip")).toBeNull();
  });
  it("keeps or shares the place of one format when the position gets an animation", () => {
    const own = `${NODES}framing: { "9x16": { nodes: { a: { position: [0.5, 0.5] } } } }\n`;
    const taken = takenBy(own, sceneOf(open(own)), "a", "position");
    expect(taken).toMatchObject({ instead: "share", noGroup: null });
    const shared = open(own);
    add(shared, "a", "position", "beat", "share");
    expect(sceneOf(shared).framing["9x16"]!.nodes.a).toBeUndefined();
    const grouped = open(own);
    add(grouped, "a", "position", "beat", "group");
    expect(sceneOf(grouped).framing["9x16"]!.nodes.group!.position).toEqual([0.5, 0.5]);
    expect(animationsOf(grouped)[0]).toMatchObject({ target: "a.position", from: [0, 0.1], to: [0, 0] });
  });
  it("follows something else with the same values", () => {
    const doc = open();
    add(doc, "a", "scale", "beat");
    change(doc, (text) => setInAnimation(text, 0, "from", 3));
    change(doc, (text, scene) => follow(text, scene, 0, "note", START));
    expect(animationsOf(doc)[0]).toMatchObject({ on: "note", part: "lead", from: 3, to: 2 });
    change(doc, (text) => setInAnimation(text, 0, "part", undefined));
    expect(sceneOf(doc).animations[0]).not.toHaveProperty("part");
    // The strongest value is for the loudest moment.
    change(doc, (text, scene) => follow(text, scene, 0, "energy", START));
    expect(animationsOf(doc)[0]).toEqual({ target: "a.scale", on: "energy", part: "mix", from: 2, to: 3 });
    change(doc, (text, scene) => follow(text, scene, 0, "keys", START));
    expect(animationsOf(doc)[0]).toEqual({ target: "a.scale", keys: [{ time: 1, value: 2 }] });
  });
});

describe("keyframes", () => {
  const KEYS = `${NODES}animations:
  - target: a.scale
    keys:
      - { time: 1, value: 1 } # first
      - { time: 3, value: 3, ease: out } # last
`;
  it("changes the keyframe at the marker, or adds one in the right place", () => {
    const doc = open(KEYS);
    expect(change(doc, (text) => setKey(text, 0, 1.01, 5, 30))).toContain("{ time: 1, value: 5 } # first");
    change(doc, (text) => setKey(text, 0, 2, 4, 30));
    change(doc, (text) => setKey(text, 0, 0.5, 6, 30));
    const text = change(doc, (now) => setKey(now, 0, 7, 7, 30));
    expect(animationsOf(doc)[0].keys.map(({ time }: { time: number }) => time)).toEqual([0.5, 1, 2, 3, 7]);
    expect(text).toContain("# last");
  });
  it("stops beside the others, and never gets the time of one", () => {
    const doc = open(KEYS);
    const scene = sceneOf(doc);
    const { keys } = scene.animations[0] as unknown as { keys: { time: number }[] };
    expect(freeTime(keys, 0, 9, scene)).toBeCloseTo(3 - 1 / 30, 3);
    expect(freeTime(keys, 1, 0, scene)).toBeCloseTo(1 + 1 / 30, 3);
    expect(freeTime(keys, 0, -5, scene)).toBe(0);
    expect(freeTime(keys, 1, 50, scene)).toBe(8);
    expect(change(doc, (text, scene) => moveKey(text, scene, 0, 0, 3))).toContain("# first");
  });
  it("removes one, and the animation with its last one", () => {
    const doc = open(KEYS);
    expect(change(doc, (text) => removeKey(text, 0, 0))).not.toContain("# first");
    change(doc, (text) => removeKey(text, 0, 0));
    expect(sceneOf(doc).animations).toEqual([]);
  });
  it("knows the value between two, also of a color", () => {
    const key = (time: number, value: number | string | number[], ease: "linear" | "in" = "linear") => ({
      ...{ time, value, ease },
    });
    expect(valueOfKeys([key(1, 1), key(3, 3)], 2)).toBe(2);
    expect(valueOfKeys([key(1, 1), key(3, 3, "in")], 2)).toBe(1.25);
    expect(valueOfKeys([key(1, 1), key(3, 3)], 0)).toBe(1);
    expect(valueOfKeys([key(1, 1), key(3, 3)], 9)).toBe(3);
    expect(valueOfKeys([key(0, "#000000"), key(1, "#ff8000")], 0.5)).toBe("#804000");
    expect(valueOfKeys([key(0, [0, 1]), key(1, [1, 0])], 0.25)).toEqual([0.25, 0.75]);
    expect(keyAt([{ time: 1 }], 1.016, 30)).toBe(0);
    expect(keyAt([{ time: 1 }], 1.02, 30)).toBe(-1);
    expect(nearestBeat([0, 0.5, 1], 0.7)).toBe(0.5);
    expect(nearestBeat([], 0.7)).toBe(0.7);
  });
  it("moves along with a new tempo in the same step, or keeps its seconds", () => {
    const doc = open(KEYS, SONG);
    const before = doc.getState().texts;
    const faster = () => doc.editSong((text) => text.replace("bpm: 120", "bpm: 240"));
    expect(faster()).toBeNull();
    expect(doc.getState().newTempo).toMatchObject({ from: [{ bpm: 120 }], to: [{ bpm: 240 }] });
    expect(doc.getState().texts.scene).toBe(KEYS);
    expect(doc.moveKeysAlong()).toBeNull();
    expect(doc.getState().newTempo).toBeNull();
    expect(doc.getState().texts.scene).toBe(
      KEYS.replace("time: 1", "time: 0.5").replace("time: 3", "time: 1.5"),
    );
    const after = doc.getState().texts;
    doc.undo();
    expect(doc.getState().texts).toEqual(before);
    expect(doc.getState().canUndo).toBe(false);
    doc.redo();
    expect(doc.getState().texts).toEqual(after);
    doc.undo();
    faster();
    doc.keepKeys();
    expect(doc.getState()).toMatchObject({ newTempo: null, texts: { scene: KEYS } });
    // Another change ends the question.
    doc.undo();
    faster();
    doc.setInScene(["duration"], 7);
    expect(doc.getState().newTempo).toBeNull();
    const without = open(NODES, SONG);
    without.editSong((text) => text.replace("bpm: 120", "bpm: 90"));
    expect(without.getState().newTempo).toBeNull();
  });
  it("moves along with a tempo line, after all of its steps", () => {
    const doc = open(KEYS, SONG);
    const line = (tempo: string) =>
      doc.editSong((text) => text.replace(/tempo: .*/, `tempo: [{ beat: 0, bpm: 120 }${tempo}]`));
    // A point that changes nothing yet, or only after the last keyframe, asks nothing.
    expect(line(", { beat: 2, bpm: 120 }")).toBeNull();
    expect(doc.getState().newTempo).toBeNull();
    line(", { beat: 7, bpm: 60 }");
    expect(doc.getState().newTempo).toBeNull();
    line(", { beat: 4, bpm: 120 }");
    line(", { beat: 4, bpm: 60 }");
    expect(doc.getState().newTempo).not.toBeNull();
    line(", { beat: 4, bpm: 240 }");
    // The last keyframe was on beat 6: two seconds, and then two beats of a quarter of a second.
    expect(doc.moveKeysAlong()).toBeNull();
    expect(doc.getState().texts.scene).toBe(KEYS.replace("time: 3", "time: 2.5"));
  });
});

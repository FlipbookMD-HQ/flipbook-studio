import fs from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createProject } from "@flipbook-md/motion";
import { parse } from "yaml";
import type { VideoFile } from "../src/shared/api.js";
import { insertInSong, moveInSong, removeItemFromSong } from "../src/ui/song/edit.js";
import { ProjectDocument } from "../src/ui/video/document.js";
import * as nodes from "../src/ui/video/nodes.js";
import { FORMATS, placeInGroup } from "../src/ui/video/placement.js";
import { tempDir } from "./helpers.js";

let SCENE: string;
beforeAll(async () => {
  const dir = path.join(await tempDir(), "example");
  await createProject(dir, { title: "Example" });
  SCENE = await fs.readFile(path.join(dir, "main.scene.yml"), "utf8");
});
const file = (src: string, type: "image" | "character", clips?: string[]): VideoFile => ({
  ...{ src, type, version: "1", problem: null },
  ...(clips ? { clips } : {}),
});
const FILES = [
  file("assets/robot.glb", "character", ["Dance", "Idle", "Wave", "Jump"]),
  file("assets/a.png", "image"),
];
const TRACK = file("build/beats.json", "image");
const open = (scene = SCENE) =>
  new ProjectDocument({
    texts: { scene, song: null },
    names: { scene: "main.scene.yml", song: null },
    files: [...FILES, { ...TRACK, type: "timing", track: { duration: 8, notes: ["lead"], energy: [] } }],
  });
const comments = (text: string) => text.match(/#.*[a-z].*$/gm)!.filter((line) => !/^#[0-9a-f]{6}/.test(line));
const ids = (text: string) => nodes.listNodes(text).map(({ id }) => id);
/** Makes a change like the page does, and checks that Undo takes it back whole. */
function change(doc: ProjectDocument, edit: (text: string, scene: never) => string): string {
  const before = doc.getState().texts;
  expect(doc.editScene(edit as never)).toBeNull();
  const after = doc.getState().texts.scene;
  doc.undo();
  expect(doc.getState().texts).toEqual(before);
  doc.redo();
  return after;
}
const small = (list: string, rest = "") => `version: 1\nduration: 2\nnodes:\n${list}${rest}`;

describe("lists in a file", () => {
  it("fills an empty or a missing list, and empties it again", () => {
    const added = insertInSong("version: 1\nnodes: [] # none yet\nframing: {}\n", ["nodes", 0], { id: "a" });
    expect(added).toBe("version: 1\nnodes:\n  - { id: a } # none yet\nframing: {}\n");
    expect(insertInSong("version: 1\nduration: 2\n", ["nodes", 0], { id: "a" })).toBe(
      "version: 1\nduration: 2\nnodes:\n  - { id: a }\n",
    );
    const list = "nodes:\n  # The first one.\n  - { id: a }\nfps: 30\n";
    const empty = removeItemFromSong(list, ["nodes", 0]);
    expect(empty).toBe("nodes: []\n  # The first one.\nfps: 30\n");
    expect(parse(insertInSong(empty, ["nodes", 0], "b"))).toEqual({ nodes: ["b"], fps: 30 });
    expect(removeItemFromSong("a: [1]", ["a", 0])).toBe("a: []");
    expect(insertInSong("a: [1]", ["a", 0], 0)).toBe("a: [0, 1]");
  });
  it("moves an item with its style and the comment on its line", () => {
    const list = "a:\n  # Note.\n  - x: 1\n    y: 2 # two\n  - { x: 3 }\n  - 5\nb: 1\n";
    const down = moveInSong(list, ["a"], 0, 2);
    expect(down).toBe("a:\n  # Note.\n  - { x: 3 }\n  - 5\n  - x: 1\n    y: 2 # two\nb: 1\n");
    expect(moveInSong(down, ["a"], 2, 0)).toBe(list);
    expect(moveInSong("a: [1, 2, 3]", ["a"], 2, 0)).toBe("a: [3, 1, 2]");
    // A name must stand before the places that use it.
    const shared = "a:\n  - &x { q: 1 }\n  - *x\n  - 3\n";
    expect(parse(moveInSong(shared, ["a"], 0, 2)).a).toEqual([{ q: 1 }, 3, { q: 1 }]);
  });
});

describe("removing and copying objects", () => {
  it("removes the animations and layouts of an object in the same step, and nothing else", () => {
    const next = change(open(), (text) => nodes.removeNode(text, "pulse"));
    const [before, after] = [parse(SCENE), parse(next)];
    expect(after.nodes).toEqual(before.nodes.filter(({ id }: { id: string }) => id !== "pulse"));
    expect(next).not.toContain("pulse");
    expect(after.animations).toHaveLength(before.animations.length - 1);
    expect(comments(next)).toEqual(comments(SCENE));
  });
  it("removes every object, and the scene can be filled again", () => {
    const doc = open();
    for (const id of ids(SCENE)) change(doc, (text) => nodes.removeNode(text, id));
    expect(doc.getState().scene.scene!.nodes).toEqual([]);
    change(doc, (text, scene) => nodes.addToScene(text, scene, "text").text);
    expect(doc.getState().scene.scene!.nodes).toMatchObject([{ id: "text", position: [0, 0] }]);
    expect(comments(doc.getState().texts.scene)).toEqual(comments(SCENE));
  });
  it("copies an object with animations and layouts of its own", () => {
    const next = change(open(), (text, scene) => nodes.copyNode(text, scene, "bar").text);
    const { nodes: list, animations, framing } = parse(next);
    expect(list.at(-1)).toMatchObject({ id: "bar-2", position: [0.08, -0.88], size: [1.2, 0.02] });
    expect(animations.filter(({ target }: { target: string }) => target.startsWith("bar"))).toHaveLength(2);
    expect(framing["16x9"].nodes["bar-2"]).toEqual({ position: [0.08, -1] });
    expect(framing["16x9"].nodes.bar).toEqual({ position: [0, -0.92] });
    // Changing the copy leaves the original alone.
    const recolored = nodes.setField(next, "bar-2", "color", "#ff0000");
    expect(parse(recolored).nodes.find(({ id }: { id: string }) => id === "bar").color).toBe("#70d49a");
  });
  it("copies and removes a group with everything in it", () => {
    const doc = open();
    change(doc, (text, scene) => nodes.groupNode(text, scene, "title").text);
    change(doc, (text, scene) => nodes.changeGroup(text, scene, "bar", "group"));
    const before = doc.getState().texts.scene;
    change(doc, (text, scene) => nodes.copyNode(text, scene, "group").text);
    const list = nodes.listNodes(doc.getState().texts.scene);
    expect(nodes.withInside(list, "group-2").map(({ id }) => id)).toEqual(["group-2", "title-2", "bar-2"]);
    expect(nodes.withInside(list, "group").map(({ id }) => id)).toEqual(["group", "title", "bar"]);
    change(doc, (text) => nodes.removeNode(text, "group-2"));
    expect(parse(doc.getState().texts.scene)).toEqual(parse(before));
  });
});

describe("names, order and visibility", () => {
  it("finds free names", () => {
    expect(nodes.freeName([], "My robot (1)")).toBe("My-robot-1");
    expect(nodes.freeName(["a", "a-2"], "a-2")).toBe("a-3");
    expect(nodes.freeName([], "123 ../")).toBe("object");
    expect(nodes.freeName(["b".repeat(40)], "b".repeat(50))).toBe(`${"b".repeat(38)}-2`);
  });
  it("renames an object everywhere, and explains a name that cannot be used", () => {
    const next = change(open(), (text) => nodes.renameNode(text, "pulse", "dot"));
    expect(next).toBe(
      SCENE.replace("id: pulse", "id: dot").replace("pulse.scale", "dot.scale").replace("pulse: {", "dot: {"),
    );
    const doc = open();
    expect(doc.editScene((text) => nodes.renameNode(text, "pulse", "bar"))).toMatch('"bar-2" is free');
    expect(doc.editScene((text) => nodes.renameNode(text, "pulse", "1 dot"))).toMatch("Start with a letter");
    expect(doc.getState().texts.scene).toBe(SCENE);
  });
  it("moves an object in front of the next one, with everything inside it", () => {
    const list = ["a", "g", "b", "c"].map((id) =>
      id === "g"
        ? "  - { id: g, type: group, space: 2d }\n"
        : `  - { id: ${id}, type: shape, space: 2d, shape: rect${id === "b" ? ", parent: g" : ""} } # ${id}\n`,
    );
    const doc = open(small(list.join("")));
    const order = (id: string, way: "front" | "back") =>
      ids(change(doc, (text) => nodes.reorderNode(text, id, way))).join("");
    expect(order("a", "front")).toBe("gbac");
    expect(order("g", "front")).toBe("agbc");
    expect(order("g", "front")).toBe("acgb");
    expect(order("g", "back")).toBe("agbc");
    expect(order("c", "back")).toBe("acgb");
    expect(doc.getState().texts.scene).toContain("shape: rect, parent: g } # b");
    expect(nodes.reorderNode(small(list.join("")), "a", "back")).toBe(small(list.join("")));
  });
  it("hides and shows an object in both formats", () => {
    const framed = small(
      "  - { id: a, type: shape, space: 2d, shape: rect, visible: false }\n",
      'framing:\n  "16x9": { nodes: { a: { visible: true } } }\n',
    );
    const doc = open(framed);
    change(doc, (text) => nodes.setVisible(text, "a", false));
    expect(doc.getState().scene.scene!.framing["16x9"]!.nodes.a).toBeUndefined();
    const shown = change(doc, (text) => nodes.setVisible(text, "a", true));
    expect(shown).not.toContain("visible");
  });
});

describe("places", () => {
  it("moves an object by the same distance in both formats", () => {
    const next = change(open(), (text, scene) =>
      nodes.moveBy(text, "title", nodes.positionsOf(scene, "title"), [0.1, -0.2]),
    );
    const { nodes: list, framing } = parse(next);
    expect(list.find(({ id }: { id: string }) => id === "title").position).toEqual([0.1, 0.5]);
    expect(framing["9x16"].nodes.title.position).toEqual([0.1, 0.54]);
    expect(framing["16x9"].nodes.title).toEqual({ position: [0.1, 0.64], scale: 0.8 });
  });
  it("moves a whole movement", () => {
    const text = small(
      "  - { id: a, type: shape, space: 2d, shape: rect }\n",
      "animations:\n  - { target: a.position, keys: [{ time: 0, value: [0, 0] }, { time: 1, value: [1, 0.5] }] }\n",
    );
    const next = change(open(text), (now) =>
      nodes.moveMovement(now, nodes.movementOf(text, "a"), [0.1, 0.1]),
    );
    expect(parse(next).animations[0].keys.map(({ value }: { value: number[] }) => value)).toEqual([
      [0.1, 0.1],
      [1.1, 0.6],
    ]);
  });
  it("adds each kind in the middle of both formats", () => {
    const doc = open();
    for (const kind of ["text", "rectangle", "circle", "box", "ball", "light", "group", "group-3d"] as const)
      change(doc, (text, scene) => nodes.addToScene(text, scene, kind).text);
    change(doc, (text, scene) => nodes.addImage(text, scene, "assets/a.png", 2).text);
    change(doc, (text, scene) => nodes.addCharacter(text, scene, "assets/robot.glb", FILES[0]!.clips!).text);
    const { nodes: list, framing } = doc.getState().scene.scene!;
    expect(list.slice(7).map(({ id }) => id)).toEqual(
      "text rectangle circle box ball light group group-2 a robot-2".split(" "),
    );
    expect(list.at(-1)).toMatchObject({ idle: "Idle" });
    expect(list.at(-2)).toMatchObject({ size: [1, 0.5] });
    for (const { space, position } of list.slice(7).filter(({ id }) => id !== "group-2"))
      if (space === "2d") expect(position).toEqual([0, 0]);
      else expect(position![0]).toBe(0);
    expect(Object.keys(framing["16x9"]!.nodes)).toEqual(["title", "pulse", "bar"]);
  });
  it("uses a place for each format when the cameras look at different points", () => {
    const text = small(
      "  - { id: a, type: shape, space: 3d, shape: box }\n",
      'framing:\n  "9x16": { camera: { position: [0, 0, 5], lookAt: [0, 0, 0] } }\n  "16x9": { camera: { position: [9, 0, 5], lookAt: [9, 0, 0] } }\n',
    );
    const next = parse(change(open(text), (now, scene) => nodes.addToScene(now, scene, "box").text));
    expect(next.nodes[1].position).toEqual([0, 0, 1.5]);
    expect(next.framing["16x9"].nodes.box.position).toEqual([9, 0, 1.5]);
  });
});

describe("groups", () => {
  it("puts an object in a new group at its place, with the layouts", () => {
    const next = parse(change(open(), (text, scene) => nodes.groupNode(text, scene, "pulse").text));
    const at = next.nodes.findIndex(({ id }: { id: string }) => id === "group");
    expect(next.nodes[at]).toEqual({ id: "group", type: "group", space: "2d", position: [0, -0.66] });
    expect(next.nodes[at + 1]).toMatchObject({ id: "pulse", parent: "group", position: [0, 0] });
    expect(next.framing["16x9"].nodes.group).toEqual({ position: [0, -0.8] });
    expect(next.framing["16x9"].nodes.pulse).toBeUndefined();
  });
  it.each([
    ["2d", "[0.5, -0.25]", "[0, 0, 30]", "[0.2, 0.4]", "[0, 0, 10]"],
    ["3d", "[1, 2, 3]", "[20, 30, 40]", "[-1, 0.5, 2]", "[10, -50, 5]"],
  ])(
    "keeps an object in %s where it is seen, into a turned group and out of it",
    (space, at, turn, own, ownTurn) => {
      const shape = space === "2d" ? "rect" : "box";
      const text = small(
        `  - { id: g, type: group, space: ${space}, position: ${at}, rotation: ${turn}, scale: 2 }\n` +
          `  - { id: a, type: shape, space: ${space}, shape: ${shape}, position: ${own}, rotation: ${ownTurn} }\n`,
        `framing:\n  "16x9": { nodes: { g: { scale: 0.5 } } }\n`,
      );
      const doc = open(text);
      const before = placeInGroup(doc.getState().scene.scene!, "a", undefined);
      change(doc, (now, scene) => nodes.changeGroup(now, scene, "a", "g"));
      const inside = doc.getState().scene.scene!;
      expect(inside.nodes[1]).toMatchObject({ parent: "g", scale: 0.5 });
      const seen = placeInGroup(inside, "a", undefined);
      change(doc, (now, scene) => nodes.changeGroup(now, scene, "a", undefined));
      const outside = placeInGroup(doc.getState().scene.scene!, "a", undefined);
      for (const place of [seen, outside]) {
        for (const format of FORMATS) {
          place.position[format].forEach((v, i) => expect(v).toBeCloseTo(before.position[format][i]!, 2));
          expect(place.scale[format]).toBeCloseTo(before.scale[format], 2);
        }
        place.rotation.forEach((v, i) => expect(v).toBeCloseTo(before.rotation[i]!, 1));
      }
    },
  );
  it("refuses a group that would change a movement", () => {
    const moving = (space: string) =>
      small(
        `  - { id: a, type: shape, space: ${space}, shape: ${space === "2d" ? "rect" : "box"} }\n  - { id: g, type: group, space: ${space}, scale: 2 }\n`,
        `animations:\n  - { target: a.position, keys: [{ time: 0, value: ${space === "2d" ? "[0, 1]" : "[0, 1, 2]"} }] }\n`,
      );
    expect(open(moving("2d")).editScene((text, scene) => nodes.groupNode(text, scene, "a").text)).toMatch(
      "movement",
    );
    expect(open(moving("3d")).editScene((text, scene) => nodes.changeGroup(text, scene, "a", "g"))).toMatch(
      "An animation decides the position",
    );
    const doc = open(moving("3d"));
    change(doc, (text, scene) => nodes.groupNode(text, scene, "a").text);
    expect(doc.getState().scene.scene!.nodes[0]).toMatchObject({ id: "group", position: [0, 0, 0] });
  });
});

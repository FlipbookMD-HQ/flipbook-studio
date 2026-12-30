import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { cameraIn, filmed, setCamera, shareCamera } from "../src/ui/video/camera.js";
import { ProjectDocument } from "../src/ui/video/document.js";
import { moveIn, scaleIn, setVisibleIn, shareLayout } from "../src/ui/video/nodes.js";

// US-91: one format changes, the other one does not.

const NODES = `version: 1
duration: 2
nodes:
  - { id: a, type: shape, space: 2d, shape: rect, position: [0.1, 0.2] }
  - { id: b, type: shape, space: 3d, shape: box }
`;
const open = (scene: string) =>
  new ProjectDocument({
    texts: { scene, song: null },
    names: { scene: "main.scene.yml", song: null },
    files: [],
  });
type Edit = Parameters<ProjectDocument["editScene"]>[0];
/** Makes a change, and checks that one Undo takes it back whole. */
function change(doc: ProjectDocument, edit: Edit): string {
  const before = doc.getState().texts.scene;
  expect(doc.editScene(edit)).toBeNull();
  const after = doc.getState().texts.scene;
  doc.undo();
  expect(doc.getState().texts.scene).toBe(before);
  doc.redo();
  return after;
}
const sceneOf = (doc: ProjectDocument) => doc.getState().scene.scene!;
const near = (a: { position: number[]; lookAt: number[]; fov: number }, b: typeof a) => {
  const flat = ({ position, lookAt, fov }: typeof a) => [...position, ...lookAt, fov];
  flat(a).forEach((value, i) => expect(value).toBeCloseTo(flat(b)[i]!, 2));
};
const OWN = "{ position: [1, 2, 6], lookAt: [0, 1, 0], fov: 30 }";
const NEW = { position: [3, 1, 4], lookAt: [0, 0.5, 0], fov: 50 };

describe("the camera of a format", () => {
  it.each([
    ["no camera at all", "", null, null],
    ["only a wide camera", `framing:\n  "16x9": { camera: ${OWN} }\n`, "16x9", "16x9"],
    ["only a tall camera", `framing:\n  "9x16": { camera: ${OWN} }\n`, "9x16", "9x16"],
  ] as const)("does not change the other format when there is %s", (_, framing, tall, wide) => {
    for (const format of ["9x16", "16x9"] as const) {
      const other = format === "9x16" ? "16x9" : "9x16";
      const doc = open(NODES + framing);
      expect([cameraIn(sceneOf(doc), "9x16").from, cameraIn(sceneOf(doc), "16x9").from]).toEqual([
        tall,
        wide,
      ]);
      const kept = cameraIn(sceneOf(doc), other).camera;
      change(doc, (text, scene) => setCamera(text, scene, format, NEW));
      expect(cameraIn(sceneOf(doc), format)).toEqual({ camera: NEW, from: format });
      near(cameraIn(sceneOf(doc), other).camera, kept);
    }
  });
  it("can use the other camera again", () => {
    const doc = open(`${NODES}framing:\n  "16x9": { camera: ${OWN} }\n`);
    const before = cameraIn(sceneOf(doc), "9x16");
    change(doc, (text, scene) => setCamera(text, scene, "9x16", NEW));
    change(doc, (text) => shareCamera(text, "9x16"));
    expect(cameraIn(sceneOf(doc), "9x16")).toEqual(before);
  });
  it("changes only the lines that differ, and keeps the comments", () => {
    const text = `${NODES}framing:
  "9x16": { camera: ${OWN} }
  "16x9":
    # The wide view.
    camera:
      position: [1, 2, 6] # from the right
      lookAt: [0, 1, 0]
      fov: 30 # narrow
`;
    const doc = open(text);
    const next = change(doc, (now, scene) =>
      setCamera(now, scene, "16x9", { ...cameraIn(scene, "16x9").camera, fov: 40 }),
    );
    expect(next).toBe(text.replace("fov: 30 # narrow", "fov: 40 # narrow"));
    expect(
      doc.editScene((now, scene) => setCamera(now, scene, "16x9", { ...NEW, lookAt: NEW.position })),
    ).toMatch("cannot look at the point");
  });
  it("turns around what it looks at, moves with the picture and zooms", () => {
    const camera = { position: [0, 0, 5], lookAt: [0, 0, 0], fov: 90 };
    near(filmed(camera, "turn", 0.5, 0), { ...camera, position: [-5, 0, 0] });
    // Never over the top, where the picture would flip.
    expect(filmed(camera, "turn", 0, 9).position[1]).toBeCloseTo(5 * Math.sin((85 * Math.PI) / 180));
    // A picture height is 10 units here. What is seen follows the pointer, so the camera goes back.
    near(filmed(camera, "move", 0.1, 0.2), { position: [-1, 2, 5], lookAt: [-1, 2, 0], fov: 90 });
    expect(filmed(camera, "zoom", 0, -0.2).fov).toBeLessThan(90);
    expect(filmed(camera, "zoom", 0, 9).fov).toBe(120);
    expect(filmed(camera, "zoom", 9, 0).fov).toBe(5);
  });
});

describe("an object in one format", () => {
  it("has a place, a size and a visibility of its own there, and can share them again", () => {
    const doc = open(NODES);
    change(doc, (text) => moveIn(text, "a", "9x16", [0.5, 0.5]));
    change(doc, (text) => scaleIn(text, "a", "9x16", 2));
    change(doc, (text) => setVisibleIn(text, "a", "9x16", false));
    expect(sceneOf(doc).framing).toEqual({
      "9x16": { nodes: { a: { position: [0.5, 0.5], scale: 2, visible: false } } },
    });
    expect(parse(doc.getState().texts.scene).nodes).toEqual(parse(NODES).nodes);
    // What is true for both formats needs no line of its own.
    change(doc, (text) => setVisibleIn(text, "a", "9x16", true));
    expect(sceneOf(doc).framing["9x16"]!.nodes.a!.visible).toBeUndefined();
    change(doc, (text) => shareLayout(text, "a", "9x16"));
    expect(sceneOf(doc).framing["9x16"]!.nodes).toEqual({});
  });
  it("keeps the comments and the other objects in the framing", () => {
    const text = `${NODES}framing:
  "16x9":
    nodes:
      # Higher here.
      a: { position: [0, 0.5] } # a
      b: { scale: 2 } # b
`;
    const moved = change(open(text), (now) => moveIn(now, "a", "16x9", [0.25, 0.75]));
    expect(moved).toBe(text.replace("[0, 0.5]", "[0.25, 0.75]"));
    const shared = change(open(text), (now) => shareLayout(now, "b", "16x9"));
    expect(shared).toContain("a: { position: [0, 0.5] } # a");
    expect(parse(shared).framing["16x9"].nodes).toEqual({ a: { position: [0, 0.5] } });
  });
  it("cannot have a place of its own while an animation moves it", () => {
    const doc = open(
      `${NODES}animations:\n  - { target: a.position, keys: [{ time: 0, value: [0, 0] }, { time: 1, value: [1, 1] }] }\n`,
    );
    const before = doc.getState().texts.scene;
    expect(doc.editScene((text) => moveIn(text, "a", "9x16", [1, 1]))).toMatch("Put the node in a group");
    expect(doc.getState().texts.scene).toBe(before);
  });
});

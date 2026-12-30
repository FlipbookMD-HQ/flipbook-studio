import { describe, expect, it } from "vitest";
import type { SceneNode, Stage } from "@flipbook-md/motion/browser";
import {
  clicked,
  dragged,
  handlesOf,
  type Point,
  resized,
  stretched,
  turned,
  turnedIn3d,
} from "../src/ui/video/handles.js";

/** A picture of 2 by 2 units, for objects in a group that is turned by a quarter and twice as large. */
const group = { at: [0.5, 0] as Point, scale: 2 };
const inGroup = ([x, y]: Point): number[] => {
  const [right, up] = [x * 2 - 1 - group.at[0], 1 - y * 2 - group.at[1]];
  return [up / group.scale, -right / group.scale];
};
const stage = (position: number[]): Pick<Stage, "boundsOf" | "drag"> => ({
  boundsOf: () => null,
  drag: (_, to, along) => {
    const free = inGroup(to);
    return along ? position.map((value, i) => ("xyz"[i] === along ? free[i]! : value)) : free;
  },
});
const node = { id: "a", type: "shape", space: "2d" } as SceneNode;

describe("where the handles are", () => {
  it("finds the origin of an object in a turned group, and drags it with the pointer", () => {
    const at: Point = [0.3, 0.8];
    const position = inGroup(at);
    const handles = handlesOf(stage(position), node, "16x9")!;
    handles.origin.forEach((value, i) => expect(value).toBeCloseTo(at[i]!));
    expect(handles.position).toEqual(position);
    const moved = dragged(stage(position), "a", handles, [0.1, -0.2], 1);
    moved.forEach((value, i) => expect(value).toBeCloseTo(inGroup([0.4, 0.6])[i]!));
  });
  it("has none for something that cannot be placed", () => {
    expect(handlesOf(stage([0, 0]), { ...node, type: "light", kind: "ambient" }, "16x9")).toBeNull();
    const behind = { ...stage([0, 0]), boundsOf: () => ({ corners: [], outside: true }) };
    expect(handlesOf(behind, node, "16x9")).toBeNull();
    // In a group with a scale of 0, every point gives the same position.
    expect(handlesOf({ ...stage([0, 0]), drag: () => [0, 0] }, node, "16x9")).toBeNull();
  });
});

describe("what a move of a handle means", () => {
  const middle: Point = [0.5, 0.5];
  it("resizes with the distance from the origin, and never to nothing", () => {
    const size = { field: "size" as const, value: [1, 0.5] };
    expect(resized(size, middle, [0.6, 0.6], [0.7, 0.7], 1).value).toEqual([2, 1]);
    expect(resized(size, middle, [0.6, 0.6], middle, 1).value).toEqual([0.001, 0.001]);
    // A corner on the origin says nothing about the size.
    expect(resized(size, middle, middle, [0.9, 0.9], 1)).toBe(size);
  });
  it("stretches one side, and only straight out", () => {
    const size = { field: "size" as const, value: [1, 0.5] };
    expect(stretched(size, "width", middle, [0.6, 0.5], [0.8, 0.9], 2).value).toEqual([3, 0.5]);
    expect(stretched(size, "height", middle, [0.5, 0.6], [0.5, 0.55], 2).value).toEqual([1, 0.25]);
  });
  it("turns with the pointer, also over half a circle", () => {
    expect(turned([0, 0, 0], middle, [0.5, 0.4], [0.6, 0.5], 1, false)).toEqual([0, 0, -90]);
    expect(turned([1, 2, 170], middle, [0.5, 0.4], [0.4, 0.5], 1, false)).toEqual([1, 2, -100]);
    expect(turned([0, 0, 4], middle, [0.5, 0.4], [0.61, 0.5], 1, true)).toEqual([0, 0, -90]);
  });
  it("turns around one axis at a time in 3D", () => {
    expect(turnedIn3d([10, 20, 30], [0.1, 0.02], 1, false)).toEqual([10, 47, 30]);
    expect(turnedIn3d([10, 20, 30], [0.01, 0.1], 1, false)).toEqual([37, 20, 30]);
  });
  it("selects the front object, then the ones behind, then the front one again", () => {
    expect(clicked(["a", "b"], null)).toBe("a");
    expect(clicked(["a", "b"], "a")).toBe("b");
    expect(clicked(["a", "b"], "b")).toBe("a");
    expect(clicked(["a"], "group")).toBe("a");
    expect(clicked([], "a")).toBeNull();
  });
});

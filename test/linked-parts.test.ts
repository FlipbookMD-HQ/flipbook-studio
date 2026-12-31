import fs from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { checkProject, createProject } from "@flipbook-md/motion";
import { loadScore, renderScore, writeTrack } from "@flipbook-md/score";
import type { OtherScene } from "../src/shared/api.js";
import { partUses } from "../src/shared/scene-parts.js";
import { ProjectDocument } from "../src/ui/video/document.js";
import { linksOf } from "../src/ui/video/linked-parts.js";
import { tempDir } from "./helpers.js";

let example: string;
let SCENE: string;
let SONG: string;
const NOTE = "  - { target: bar.opacity, on: note, part: lead, from: 1, to: 0.3, length: 0.25, ease: out }\n";
const LOUD = "  - { target: pulse.opacity, on: energy, part: lead, from: 0.2, to: 1 } # glows\n";
beforeAll(async () => {
  example = path.join(await tempDir(), "example");
  await createProject(example, { title: "Example" });
  // The scene follows the notes and the loudness of one part.
  SCENE = (await fs.readFile(path.join(example, "main.scene.yml"), "utf8")).replace(NOTE, NOTE + LOUD);
  SONG = await fs.readFile(path.join(example, "track.score.yml"), "utf8");
  expect(SCENE).toContain(NOTE + LOUD);
});

function open(others: OtherScene[] = [], scene = SCENE, song = SONG) {
  const doc = new ProjectDocument({
    texts: { scene, song },
    names: { scene: "main.scene.yml", song: "track.score.yml" },
    files: [
      {
        src: "assets/robot.glb",
        type: "character",
        version: "1",
        clips: ["Idle", "Wave", "Jump"],
        problem: null,
      },
    ],
  });
  return { doc, links: linksOf(doc, others) };
}
/** What `flipbook score export` and then `flipbook motion check` say about the project. */
async function check({ doc }: { doc: ProjectDocument }) {
  const dir = path.join(await tempDir(), "project");
  await fs.cp(example, dir, { recursive: true });
  const { scene, song } = doc.getState().texts;
  await fs.writeFile(path.join(dir, "main.scene.yml"), scene);
  await fs.writeFile(path.join(dir, "track.score.yml"), song!);
  const { score } = await loadScore(path.join(dir, "track.score.yml"));
  await writeTrack(await renderScore(score), path.join(dir, "build"));
  return checkProject(dir);
}

describe("a part that the scene follows", () => {
  it("is found by its notes and by its loudness, but the whole song is not a part", () => {
    expect(open().links.usesOf("lead")).toEqual({
      animations: ["bar: Visibility, with its notes", "pulse: Visibility, with how loud it is"],
      otherScenes: [],
      unread: [],
      canChange: true,
    });
    expect(open().links.usesOf("kick")).toBeNull();
    expect(open().links.usesOf("mix")).toBeNull();
    expect(partUses("animations: [{ target: robot, clip: Jump, on: note, part: mix }]")).toHaveLength(1);
    expect(partUses("animations: [")).toBeNull();
    for (const text of ["", "- 1", "animations: 4", "animations: [null, 3, { on: note }]"])
      expect(partUses(text)).toEqual([]);
  });

  it("gets its new name in both files, as one step", async () => {
    const project = open();
    const { doc, links } = project;
    expect(links.rename("lead", "voice")).toBeNull();
    const { texts, scene, score } = doc.getState();
    expect(texts.scene).toBe(SCENE.replaceAll("part: lead", "part: voice"));
    expect(scene.issues).toEqual([]);
    expect(score!.parts.map(({ id }) => id)).toEqual(["kick", "bass", "voice"]);
    expect(await check(project)).toMatchObject({ ok: true, errors: [] });
    expect(doc.undo().sort()).toEqual(["scene", "song"]);
    expect(doc.getState()).toMatchObject({ texts: { scene: SCENE, song: SONG }, canUndo: false });
    expect(doc.redo().sort()).toEqual(["scene", "song"]);
    expect(doc.getState().texts).toEqual(texts);
  });

  it("goes away with its animations, as one step", async () => {
    const project = open();
    const { doc, links } = project;
    expect(links.remove("lead")).toBeNull();
    expect(doc.getState().texts.scene).toBe(SCENE.replace(NOTE + LOUD, ""));
    expect(doc.getState().score!.parts.map(({ id }) => id)).toEqual(["kick", "bass"]);
    expect(await check(project)).toMatchObject({ ok: true, errors: [] });
    doc.undo();
    expect(doc.getState()).toMatchObject({ texts: { scene: SCENE, song: SONG }, canUndo: false });
  });

  it("can take the last animations with it", async () => {
    const scene = SCENE.replace(/^animations:\n(?: .*\n)+/m, `animations:\n${NOTE}${LOUD}`);
    const project = open([], scene);
    expect(project.links.remove("lead")).toBeNull();
    expect(project.doc.getState().scene.scene!.animations).toEqual([]);
    expect(await check(project)).toMatchObject({ ok: true, errors: [] });
  });

  it("explains what is wrong when only the song changes, until the name comes back", async () => {
    const project = open();
    const { doc } = project;
    expect(doc.editSong((song) => song.replace("id: lead", "id: voice"))).toBeNull();
    const { ok, errors } = await check(project);
    expect(ok).toBe(false);
    expect(errors.map(({ message }) => message)).toEqual(Array(2).fill('Unknown part "lead".'));
    expect(doc.getState().scene.issues[0]!.message).toContain("lead");
    // The scene cannot be changed now, so only the song is.
    expect(project.links.usesOf("lead")).toMatchObject({ canChange: false });
    expect(project.links.usesOf("voice")).toBeNull();
    expect(doc.editSong((song) => song.replace("id: voice", "id: lead"))).toBeNull();
    expect(await check(project)).toMatchObject({ ok: true });
  });

  it("refuses names that are taken, or that mean the whole song, and changes nothing", () => {
    const { doc, links } = open();
    expect(links.rename("lead", "bass")).toContain('"bass-2" is free');
    expect(links.rename("lead", "a b!")).toEqual(expect.any(String));
    expect(links.rename("lead", "mix")).toContain("the whole song");
    expect(links.remove("nobody")).toContain("no part");
    expect(doc.getState()).toMatchObject({ texts: { scene: SCENE, song: SONG }, canUndo: false });
  });

  it("names every other scene that uses it, and the ones that nobody could read", () => {
    const others = [
      { file: "two.scene.yml", parts: ["lead", "bass"] },
      { file: "three.scene.yml", parts: ["kick"] },
      { file: "odd.scene.yml", parts: null },
    ];
    const { links } = open(others);
    expect(links.usesOf("lead")).toMatchObject({ otherScenes: ["two.scene.yml"], unread: ["odd.scene.yml"] });
    expect(links.usesOf("bass")).toMatchObject({ animations: [], otherScenes: ["two.scene.yml"] });
    expect(open(others.slice(1)).links.usesOf("bass")).toBeNull();
  });
});

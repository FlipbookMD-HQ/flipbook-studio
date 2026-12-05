import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitRunner } from "../src/server/history/git.js";
import { SettingsStore } from "../src/server/settings.js";
import { headers, makeApp, tempDir, write } from "./helpers.js";
import { git, runner } from "./support/git.js";

const THEME_V1 = ":root {\n  --accent: #ff0055;\n}\n";
const THEME_V2 = ":root {\n  --accent: #0055ff;\n}\n";
const TEMPLATE_V1 = "column: 1\nrow: 1\nwidth: 3\nheight: 1\nalign: start\n";
const BLUEPRINT_V1 = "types:\n  point:\n    template: flow\npages:\n  - type: point\n";
const GROUP_V1 = [
  "name: social",
  "style: dusk",
  "templates:",
  "  social_hero:",
  "    column: 1",
  "    row: 1",
  "    width: 3",
  "    height: 1",
  "blueprint:",
  "  types:",
  "    hero:",
  "      template: social_hero",
  "  pages:",
  "    - type: hero",
  "",
].join("\n");
const GROUP_V2 = GROUP_V1.replace("width: 3", "width: 4");

let prevHome: string | undefined;
let library: string;
let workspace: string;

beforeEach(async () => {
  prevHome = process.env.FLIPBOOK_HOME;
  library = await tempDir("studio-kit-hist-lib-");
  workspace = await tempDir("studio-kit-hist-ws-");
  process.env.FLIPBOOK_HOME = library;
});

afterEach(() => {
  process.env.FLIPBOOK_HOME = prevHome;
});

async function studio(gitRunner: GitRunner = runner()) {
  const settings = await SettingsStore.open(await tempDir("studio-kit-hist-cfg-"), () => {});
  await settings.update({ git: { author: { name: "Kit Designer", email: "kit@example.com" } } });
  const app = await makeApp(workspace, [], { git: gitRunner, library, settings });
  const call = async (method: string, url: string, body?: unknown) => {
    const response = await app.request(url, {
      method,
      headers: headers(body === undefined ? {} : { "content-type": "application/json" }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { app, settings, call };
}

async function seedLibrary() {
  await write(library, {
    "themes/brand.css": THEME_V1,
    "templates/hero.yml": TEMPLATE_V1,
    "blueprints/pitch.yml": BLUEPRINT_V1,
    "templates/social.yml": GROUP_V1,
  });
}

describe("US-29 library kit git history", () => {
  it("starts in no-repo, initializes git in --library on opt-in, and rejects double init", async () => {
    await seedLibrary();
    const { call } = await studio();

    const before = await call("GET", "/api/kits/library/theme/brand/versions");
    expect(before.status).toBe(200);
    expect(before.body.history).toMatchObject({
      state: "no-repo",
      canInit: { library: true },
      head: null,
      dirty: false,
    });
    expect(before.body.versions).toEqual([]);

    const init = await call("POST", "/api/git/init", { at: "library" });
    expect(init.status).toBe(201);
    expect(init.body.kitHistory).toMatchObject({
      state: "ready",
      canInit: { library: false },
      head: null,
    });

    const again = await call("POST", "/api/git/init", { at: "library" });
    expect(again.status).toBe(409);
    expect((again.body.error as { code: string }).code).toBe("GIT_ALREADY_A_REPO");
  });

  it("saves versions across all 4 kit kinds without committing dirty sibling files", async () => {
    await seedLibrary();
    const { call } = await studio();
    await call("POST", "/api/git/init", { at: "library" });

    // Create an unrelated dirty file and another staged file in --library.
    await write(library, { "themes/other.css": ":root { --x: 1; }\n", "notes.txt": "keep staged\n" });
    git(library, "add", "notes.txt");

    const themeSave = await call("POST", "/api/kits/library/theme/brand/versions", { note: "Brand v1" });
    expect(themeSave.status).toBe(201);
    expect((themeSave.body.version as { note: string }).note).toBe("Brand v1");

    const committedFiles = git(library, "show", "--name-only", "--format=", "HEAD").trim().split("\n");
    expect(committedFiles).toEqual(["themes/brand.css"]);

    // Sibling dirty and staged files remain untouched.
    const status = git(library, "status", "--porcelain");
    expect(status).toContain("A  notes.txt");
    expect(status).toContain("?? themes/other.css");

    // Save template, blueprint, and group versions.
    expect((await call("POST", "/api/kits/library/template/hero/versions", {})).status).toBe(201);
    expect((await call("POST", "/api/kits/library/blueprint/pitch/versions", {})).status).toBe(201);
    expect((await call("POST", "/api/kits/library/group/social/versions", {})).status).toBe(201);

    // No changes -> 409 NO_CHANGES.
    const noChanges = await call("POST", "/api/kits/library/theme/brand/versions", {});
    expect(noChanges.status).toBe(409);
    expect((noChanges.body.error as { code: string }).code).toBe("NO_CHANGES");
  });

  it("enforces template vs group kind mismatch (404 KIT_NOT_FOUND)", async () => {
    await seedLibrary();
    const { call } = await studio();
    await call("POST", "/api/git/init", { at: "library" });

    // `hero` is a template, not a group.
    const wrongGroup = await call("GET", "/api/kits/library/group/hero/versions");
    expect(wrongGroup.status).toBe(404);
    expect((wrongGroup.body.error as { code: string }).code).toBe("KIT_NOT_FOUND");

    // `social` is a group, not a template.
    const wrongTemplate = await call("GET", "/api/kits/library/template/social/versions");
    expect(wrongTemplate.status).toBe(404);
    expect((wrongTemplate.body.error as { code: string }).code).toBe("KIT_NOT_FOUND");
  });

  it("previews, restores with KIT_DIRTY guard & forceDiscard, and supports undo/redo", async () => {
    await seedLibrary();
    const { call } = await studio();
    await call("POST", "/api/git/init", { at: "library" });

    const v1Res = await call("POST", "/api/kits/library/theme/brand/versions", { note: "v1" });
    const v1 = (v1Res.body.version as { sha: string }).sha;

    await write(library, { "themes/brand.css": THEME_V2 });
    const v2Res = await call("POST", "/api/kits/library/theme/brand/versions", { note: "v2" });
    const v2 = (v2Res.body.version as { sha: string }).sha;

    // Preview v1
    const view = await call("GET", `/api/kits/library/theme/brand/versions/${v1}`);
    expect(view.status).toBe(200);
    expect(view.body.source).toBe(THEME_V1);
    expect(typeof view.body.html).toBe("string");
    expect((view.body.html as string).length).toBeGreaterThan(0);

    // Make dirty on disk
    const dirtyCss = ":root {\n  --accent: #00ff00;\n}\n";
    await write(library, { "themes/brand.css": dirtyCss });

    // Restore without forceDiscard -> 409 KIT_DIRTY
    const dirtyRestore = await call("POST", `/api/kits/library/theme/brand/versions/${v1}/restore`, {
      expectHead: v2,
    });
    expect(dirtyRestore.status).toBe(409);
    expect((dirtyRestore.body.error as { code: string }).code).toBe("KIT_DIRTY");

    // Restore with forceDiscard -> 200
    const restored = await call("POST", `/api/kits/library/theme/brand/versions/${v1}/restore`, {
      expectHead: v2,
      forceDiscard: true,
    });
    expect(restored.status).toBe(200);
    expect(await fs.readFile(path.join(library, "themes/brand.css"), "utf8")).toBe(THEME_V1);
    expect((restored.body.undo as { undo: string | null }).undo).toContain("Restore");

    // Undo -> puts back dirtyCss
    const undone = await call("POST", "/api/kits/library/theme/brand/undo");
    expect(undone.status).toBe(200);
    expect(await fs.readFile(path.join(library, "themes/brand.css"), "utf8")).toBe(dirtyCss);

    // Redo -> puts back THEME_V1
    const redone = await call("POST", "/api/kits/library/theme/brand/redo");
    expect(redone.status).toBe(200);
    expect(await fs.readFile(path.join(library, "themes/brand.css"), "utf8")).toBe(THEME_V1);
  });

  it("rejects corrupt kit blobs on view/restore with 422 KIT_INVALID", async () => {
    await seedLibrary();
    const { call } = await studio();
    await call("POST", "/api/git/init", { at: "library" });

    // Commit an invalid group YAML, then a valid one.
    await write(library, { "templates/social.yml": "name: social\nblueprint: not_an_object\n" });
    git(library, "add", "templates/social.yml");
    git(
      library,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "corrupt",
      "--",
      "templates/social.yml",
    );
    const badSha = git(library, "rev-parse", "HEAD").trim();

    await write(library, { "templates/social.yml": GROUP_V2 });
    const goodRes = await call("POST", "/api/kits/library/group/social/versions", { note: "good" });
    const goodSha = (goodRes.body.version as { sha: string }).sha;

    const viewBad = await call("GET", `/api/kits/library/group/social/versions/${badSha}`);
    expect(viewBad.status).toBe(422);
    expect((viewBad.body.error as { code: string }).code).toBe("KIT_INVALID");

    const restoreBad = await call("POST", `/api/kits/library/group/social/versions/${badSha}/restore`, {
      expectHead: goodSha,
    });
    expect(restoreBad.status).toBe(422);
    expect((restoreBad.body.error as { code: string }).code).toBe("KIT_INVALID");
    // Disk was untouched.
    expect(await fs.readFile(path.join(library, "templates/social.yml"), "utf8")).toBe(GROUP_V2);
  });

  it("reports GIT_NOT_INSTALLED (503) / no-git when git is missing", async () => {
    await seedLibrary();
    const missingGit = new GitRunner({ env: { PATH: "" } });
    const { call } = await studio(missingGit);

    const list = await call("GET", "/api/kits/library/theme/brand/versions");
    expect(list.status).toBe(200);
    expect((list.body.history as { state: string }).state).toBe("no-git");

    const init = await call("POST", "/api/git/init", { at: "library" });
    expect(init.status).toBe(503);
    expect((init.body.error as { code: string }).code).toBe("GIT_NOT_INSTALLED");
  });

  it("rejects symlinked kit files and symlink entries in git history", async () => {
    await seedLibrary();
    const { call } = await studio();
    await call("POST", "/api/git/init", { at: "library" });

    // Symlinked kit file on disk -> unsupported
    await fs.writeFile(path.join(library, "target.css"), THEME_V1);
    await fs.symlink(path.join(library, "target.css"), path.join(library, "themes/sym.css"));
    const symList = await call("GET", "/api/kits/library/theme/sym/versions");
    expect(symList.status).toBe(200);
    expect((symList.body.history as { state: string }).state).toBe("unsupported");

    // Symlink in git tree -> 422 KIT_INVALID on view/restore
    await fs.unlink(path.join(library, "themes/sym.css"));
    await fs.symlink("target.css", path.join(library, "themes/sym2.css"));
    git(library, "add", "themes/sym2.css");
    git(
      library,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "sym",
      "--",
      "themes/sym2.css",
    );
    const symSha = git(library, "rev-parse", "HEAD").trim();

    // Replace symlink with real file at HEAD so locate() sees a regular file
    await fs.unlink(path.join(library, "themes/sym2.css"));
    await write(library, { "themes/sym2.css": THEME_V2 });
    await call("POST", "/api/kits/library/theme/sym2/versions", { note: "real" });

    const viewSym = await call("GET", `/api/kits/library/theme/sym2/versions/${symSha}`);
    expect(viewSym.status).toBe(422);
    expect((viewSym.body.error as { code: string }).code).toBe("KIT_INVALID");
  });
});

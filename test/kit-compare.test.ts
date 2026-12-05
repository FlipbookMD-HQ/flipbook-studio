import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KitComparisonSchema } from "../src/shared/api.js";
import { SettingsStore } from "../src/server/settings.js";
import { headers, makeApp, tempDir, write } from "./helpers.js";
import { git, runner } from "./support/git.js";

const THEME_V1 = `:root {
  --slide-bg: #111111;
  --slide-text: #eeeeee;
  --slide-accent: #ff0055;
  --slide-legacy: #333333;
}
`;

const THEME_V2 = `:root {
  --slide-bg: #111111;
  --slide-text: #ffffff;
  --slide-accent: #0055ff;
  --slide-mint: #00cc99;
}
`;

const TEMPLATE_V1 = "column: 1\nrow: 1\nwidth: 2\nheight: 1\nalign: start\n";
const TEMPLATE_V2 = "column: 2\nrow: 1\nwidth: 2\nheight: 2\nalign: center\nrole: quote\n";

const BLUEPRINT_V1 = [
  "types:",
  "  intro:",
  "    template: flow",
  "  point:",
  "    template: flow",
  "    max_chars: 180",
  "pages:",
  "  - type: intro",
  "  - type: point",
  "",
].join("\n");

const BLUEPRINT_V2 = [
  "types:",
  "  intro:",
  "    template: cover",
  "  point:",
  "    template: flow",
  "    max_chars: 220",
  "  outro:",
  "    template: flow",
  "pages:",
  "  - type: intro",
  "  - type: point",
  "    repeat: 2",
  "  - type: outro",
  "",
].join("\n");

const GROUP_V1 = [
  "name: social",
  "style: dusk",
  "themes:",
  "  - dusk",
  "templates:",
  "  social_hero:",
  "    column: 1",
  "    row: 1",
  "    width: 3",
  "    height: 1",
  "    align: start",
  "blueprint:",
  "  types:",
  "    hero:",
  "      template: social_hero",
  "  pages:",
  "    - type: hero",
  "",
].join("\n");

const GROUP_V2 = [
  "name: social",
  "style: midnight",
  "themes:",
  "  - midnight",
  "  - dusk",
  "templates:",
  "  social_hero:",
  "    column: 1",
  "    row: 1",
  "    width: 3",
  "    height: 2",
  "    align: start",
  "  social_quote:",
  "    column: 1",
  "    row: 3",
  "    width: 2",
  "    height: 1",
  "    align: center",
  "blueprint:",
  "  types:",
  "    hero:",
  "      template: social_hero",
  "    quote:",
  "      template: social_quote",
  "  pages:",
  "    - type: hero",
  "    - type: quote",
  "",
].join("\n");

let prevHome: string | undefined;
let library: string;
let workspace: string;

beforeEach(async () => {
  prevHome = process.env.FLIPBOOK_HOME;
  library = await tempDir("studio-kit-cmp-lib-");
  workspace = await tempDir("studio-kit-cmp-ws-");
  process.env.FLIPBOOK_HOME = library;
});

afterEach(() => {
  process.env.FLIPBOOK_HOME = prevHome;
});

async function studio() {
  const settings = await SettingsStore.open(await tempDir("studio-kit-cmp-cfg-"), () => {});
  await settings.update({ git: { author: { name: "Kit Designer", email: "kit@example.com" } } });
  const app = await makeApp(workspace, [], { git: runner(), library, settings });
  const call = async (method: string, url: string, body?: unknown) => {
    const response = await app.request(url, {
      method,
      headers: headers(body === undefined ? {} : { "content-type": "application/json" }),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { app, call };
}

async function seedLibrary() {
  await write(library, {
    "themes/brand.css": THEME_V1,
    "templates/hero.yml": TEMPLATE_V1,
    "blueprints/pitch.yml": BLUEPRINT_V1,
    "templates/social.yml": GROUP_V1,
  });
}

describe("US-35 library kit compare", () => {
  it("computes theme --slide-* token diffs and previews for v1 vs v2 and v1 vs now", async () => {
    await seedLibrary();
    const { call } = await studio();
    await call("POST", "/api/git/init", { at: "library" });

    const v1 = await call("POST", "/api/kits/library/theme/brand/versions", { note: "v1" });
    expect(v1.status).toBe(201);
    const sha1 = (v1.body.version as { sha: string }).sha;

    await write(library, { "themes/brand.css": THEME_V2 });
    const v2 = await call("POST", "/api/kits/library/theme/brand/versions", { note: "v2" });
    expect(v2.status).toBe(201);
    const sha2 = (v2.body.version as { sha: string }).sha;

    // Modify working file on disk for "now"
    const THEME_NOW = THEME_V2.replace("#0055ff", "#ffaa00");
    await write(library, { "themes/brand.css": THEME_NOW });

    const cmpV1V2 = await call("GET", `/api/kits/library/theme/brand/compare?from=${sha1}&to=${sha2}`);
    expect(cmpV1V2.status).toBe(200);
    const parsedV1V2 = KitComparisonSchema.parse(cmpV1V2.body);
    expect(parsedV1V2.kind).toBe("theme");
    expect(parsedV1V2.identical).toBe(false);
    expect(parsedV1V2.left.html).toContain("--slide-accent");
    expect(parsedV1V2.right.html).toContain("#0055ff");

    const byName = new Map(parsedV1V2.tokenDiffs.map((t) => [t.name, t]));
    expect(byName.get("--slide-bg")).toMatchObject({ status: "same", before: "#111111", after: "#111111" });
    expect(byName.get("--slide-text")).toMatchObject({
      status: "changed",
      before: "#eeeeee",
      after: "#ffffff",
    });
    expect(byName.get("--slide-accent")).toMatchObject({
      status: "changed",
      before: "#ff0055",
      after: "#0055ff",
    });
    expect(byName.get("--slide-mint")).toMatchObject({ status: "added", before: null, after: "#00cc99" });
    expect(byName.get("--slide-legacy")).toMatchObject({ status: "removed", before: "#333333", after: null });

    const cmpV1Now = await call("GET", `/api/kits/library/theme/brand/compare?from=${sha1}&to=now`);
    expect(cmpV1Now.status).toBe(200);
    const parsedV1Now = KitComparisonSchema.parse(cmpV1Now.body);
    expect(parsedV1Now.right.ref).toEqual({ kind: "now" });
    expect(parsedV1Now.right.dirty).toBe(true);
    const accentNow = parsedV1Now.tokenDiffs.find((t) => t.name === "--slide-accent");
    expect(accentNow).toMatchObject({ status: "changed", before: "#ff0055", after: "#ffaa00" });

    // Zero disk mutation: working file, git status, and undo history untouched
    expect(await fs.readFile(path.join(library, "themes/brand.css"), "utf8")).toBe(THEME_NOW);
    const undo = await call("GET", "/api/kits/library/theme/brand/history");
    expect(undo.body).toEqual({ undo: null, redo: null });
  });

  it("computes structural and YAML diffs for template, blueprint, and group kits", async () => {
    await seedLibrary();
    const { call } = await studio();
    await call("POST", "/api/git/init", { at: "library" });

    const tplV1 = await call("POST", "/api/kits/library/template/hero/versions", { note: "tpl v1" });
    const bpV1 = await call("POST", "/api/kits/library/blueprint/pitch/versions", { note: "bp v1" });
    const grpV1 = await call("POST", "/api/kits/library/group/social/versions", { note: "grp v1" });

    await write(library, {
      "templates/hero.yml": TEMPLATE_V2,
      "blueprints/pitch.yml": BLUEPRINT_V2,
      "templates/social.yml": GROUP_V2,
    });

    const tplCmp = await call(
      "GET",
      `/api/kits/library/template/hero/compare?from=${(tplV1.body.version as { sha: string }).sha}&to=now`,
    );
    expect(tplCmp.status).toBe(200);
    const parsedTpl = KitComparisonSchema.parse(tplCmp.body);
    expect(parsedTpl.left.html).toContain("<");
    expect(parsedTpl.right.html).toContain("<");
    expect(parsedTpl.structuralDiffs.find((d) => d.label === "column")).toMatchObject({
      status: "changed",
      before: "1",
      after: "2",
    });
    expect(parsedTpl.structuralDiffs.find((d) => d.label === "role")).toMatchObject({
      status: "added",
      before: null,
      after: "quote",
    });

    const bpCmp = await call(
      "GET",
      `/api/kits/library/blueprint/pitch/compare?from=${(bpV1.body.version as { sha: string }).sha}&to=now`,
    );
    expect(bpCmp.status).toBe(200);
    const parsedBp = KitComparisonSchema.parse(bpCmp.body);
    expect(parsedBp.structuralDiffs.find((d) => d.section === "types" && d.label === "outro")).toMatchObject({
      status: "added",
    });
    expect(parsedBp.structuralDiffs.find((d) => d.section === "flow" && d.label === "Step 2")).toMatchObject({
      status: "changed",
    });

    const grpCmp = await call(
      "GET",
      `/api/kits/library/group/social/compare?from=${(grpV1.body.version as { sha: string }).sha}&to=now`,
    );
    expect(grpCmp.status, JSON.stringify(grpCmp.body)).toBe(200);
    const parsedGrp = KitComparisonSchema.parse(grpCmp.body);
    expect(parsedGrp.left.html).toContain("<");
    expect(parsedGrp.right.html).toContain("<");
    expect(
      parsedGrp.structuralDiffs.find((d) => d.section === "overview" && d.label === "style"),
    ).toMatchObject({
      status: "changed",
      before: "dusk",
      after: "midnight",
    });
    expect(
      parsedGrp.structuralDiffs.find((d) => d.section === "templates" && d.label === "social_quote"),
    ).toMatchObject({ status: "added" });
  });

  it("rejects malformed SHAs, identical refs, unknown SHAs, kind mismatches, and corrupt blobs", async () => {
    await seedLibrary();
    const { call } = await studio();
    await call("POST", "/api/git/init", { at: "library" });

    const v1 = await call("POST", "/api/kits/library/template/hero/versions", { note: "v1" });
    const sha1 = (v1.body.version as { sha: string }).sha;

    const badSha = await call("GET", "/api/kits/library/template/hero/compare?from=not-a-sha&to=now");
    expect(badSha.status).toBe(422);
    expect((badSha.body.error as { code: string }).code).toBe("VALIDATION_FAILED");

    const same = await call("GET", `/api/kits/library/template/hero/compare?from=${sha1}&to=${sha1}`);
    expect(same.status).toBe(422);
    expect((same.body.error as { code: string }).code).toBe("VALIDATION_FAILED");

    const unknown = await call(
      "GET",
      "/api/kits/library/template/hero/compare?from=0000000000000000000000000000000000000000&to=now",
    );
    expect(unknown.status).toBe(404);
    expect((unknown.body.error as { code: string }).code).toBe("VERSION_NOT_FOUND");

    const mismatch = await call("GET", `/api/kits/library/group/hero/compare?from=${sha1}&to=now`);
    expect(mismatch.status).toBe(404);
    expect((mismatch.body.error as { code: string }).code).toBe("KIT_NOT_FOUND");

    // Commit a corrupt YAML blob directly in git history
    await write(library, { "templates/hero.yml": "column: [\nbroken yaml" });
    await git(library, "add", "templates/hero.yml");
    await git(
      library,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-m",
      "corrupt",
    );
    const corruptSha = (await git(library, "rev-parse", "HEAD")).trim();
    await write(library, { "templates/hero.yml": TEMPLATE_V1 });

    const corrupt = await call("GET", `/api/kits/library/template/hero/compare?from=${corruptSha}&to=now`);
    expect(corrupt.status).toBe(422);
    expect((corrupt.body.error as { code: string }).code).toBe("KIT_INVALID");
  });
});

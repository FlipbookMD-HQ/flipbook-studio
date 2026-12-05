import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DeckComparisonSchema } from "../src/shared/api.js";
import { encodeDeckId } from "../src/server/paths.js";
import { SettingsStore } from "../src/server/settings.js";
import { FOLDER_DECK, headers, makeApp, tempDir, write } from "./helpers.js";
import { git, gitAs, initRepo, runner } from "./support/git.js";

// US-28 · 1.1.1: GET /api/decks/:id/compare and GET /api/decks/:id/slides/:slideId/preview.

const TALK = encodeDeckId("talk");
const SOLO = encodeDeckId("solo.slide.md");

async function studio(workspace: string) {
  const settings = await SettingsStore.open(await tempDir("studio-compare-settings-"), () => {});
  const app = await makeApp(workspace, [], { git: runner(), settings });
  const get = async (url: string) => {
    const response = await app.request(url, { method: "GET", headers: headers() });
    const text = await response.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // HTML response
    }
    return { status: response.status, headers: response.headers, body, text };
  };
  return {
    get,
    compare: (from: string, to?: string, id = TALK) =>
      get(
        `/api/decks/${id}/compare?from=${encodeURIComponent(from)}${to !== undefined ? `&to=${encodeURIComponent(to)}` : ""}`,
      ),
    livePreview: (slideId: string, id = TALK) =>
      get(`/api/decks/${id}/slides/${encodeURIComponent(slideId)}/preview`),
  };
}

const commit = (repo: string, note: string) => {
  gitAs(repo, "add", "-A");
  gitAs(repo, "commit", "-q", "-m", note);
  return git(repo, "rev-parse", "HEAD").trim();
};

const gitState = async (repo: string) => ({
  head: git(repo, "rev-parse", "HEAD").trim(),
  refs: git(repo, "for-each-ref", "--format=%(refname) %(objectname)"),
  index: (await fs.readFile(path.join(repo, ".git/index"))).toString("base64"),
});

describe("US-28 deck version compare API", () => {
  it("compares sha vs now and shaA vs shaB on a folder deck with added, removed, reordered, and field-changed slides", async () => {
    const workspace = await tempDir("studio-compare-folder-");
    const deckDir = path.join(workspace, "talk");
    await write(deckDir, FOLDER_DECK);
    await write(deckDir, {
      "slides/03.slide.md": ["---", "title: Extra", "---", "", "Extra slide body.", ""].join("\n"),
      "presentation.yml": [
        "title: Talk",
        "slides:",
        "  - slides/01.slide.md",
        "  - slides/02.slide.md",
        "  - slides/03.slide.md",
        "",
      ].join("\n"),
    });
    initRepo(workspace);
    const v1 = commit(workspace, "v1");

    // v2: remove 02.slide.md, add 04_closing, keep 01 & 03, edit 03's markdown/template/type/notes/directives
    await fs.rm(path.join(deckDir, "slides/02.slide.md"));
    await write(deckDir, {
      "slides/03.slide.md": [
        "---",
        "title: Extra v2",
        "template: cover",
        "---",
        "",
        "<!-- type: statement -->",
        "<!-- align: center -->",
        "Updated body.",
        "",
        "<!-- notes: Speaker note v2 -->",
        "",
      ].join("\n"),
      "slides/04_closing.slide.md": ["---", "title: Closing", "---", "", "Goodbye.", ""].join("\n"),
      "presentation.yml": [
        "title: Talk",
        "slides:",
        "  - slides/04_closing.slide.md",
        "  - slides/01.slide.md",
        "  - slides/03.slide.md",
        "",
      ].join("\n"),
    });
    const v2 = commit(workspace, "v2");

    // Uncommitted edit in Now on 01.slide.md
    await write(deckDir, {
      "slides/01.slide.md": ["---", "title: Intro Now", "template: cover", "---", "", "# Intro Now", ""].join(
        "\n",
      ),
    });

    const beforeGit = await gitState(workspace);
    const api = await studio(workspace);

    // 1. v1 vs now (default `to`)
    const resNow = await api.compare(v1);
    expect(resNow.status).toBe(200);
    const cmpNow = DeckComparisonSchema.parse(resNow.body);
    expect(cmpNow.left.ref).toEqual({ kind: "version", sha: v1 });
    expect(cmpNow.right.ref).toEqual({ kind: "now" });
    expect(cmpNow.right.dirty).toBe(true);
    expect(cmpNow.summary).toEqual({ same: 0, changed: 2, added: 1, removed: 1 });
    // Ordered by `to` (04_closing, 01, 03) with removed 02 interleaved at its `from` index (1)
    expect(cmpNow.slides.map((s) => [s.key, s.status])).toEqual([
      ["slides/04_closing.slide.md", "added"],
      ["slides/02.slide.md", "removed"],
      ["slides/01.slide.md", "changed"],
      ["slides/03.slide.md", "changed"],
    ]);

    const extra = cmpNow.slides.find((s) => s.key === "slides/03.slide.md")!;
    expect(extra.changedFields).toEqual(
      expect.arrayContaining(["markdown", "title", "template", "type", "notes", "directives"]),
    );
    expect(extra.left!.previewUrl).toBe(
      `/api/decks/${TALK}/versions/${v1}/slides/${encodeURIComponent("slides/03.slide.md")}/preview`,
    );
    expect(extra.right!.previewUrl).toBe(
      `/api/decks/${TALK}/slides/${encodeURIComponent("slides/03.slide.md")}/preview`,
    );

    // Preview URLs both return 200 HTML with CSP
    const leftHtml = await api.get(extra.left!.previewUrl);
    expect(leftHtml.status).toBe(200);
    expect(leftHtml.text).toContain("Extra slide body.");
    expect(leftHtml.headers.get("content-security-policy")).toContain("sandbox");

    const rightHtml = await api.get(extra.right!.previewUrl);
    expect(rightHtml.status).toBe(200);
    expect(rightHtml.text).toContain("Updated body.");
    expect(rightHtml.headers.get("content-security-policy")).toContain("sandbox");

    // 2. v1 vs v2
    const resV1V2 = await api.compare(v1, v2);
    expect(resV1V2.status).toBe(200);
    const cmpV1V2 = DeckComparisonSchema.parse(resV1V2.body);
    expect(cmpV1V2.right.ref).toEqual({ kind: "version", sha: v2 });
    expect(cmpV1V2.right.dirty).toBe(false);
    expect(cmpV1V2.summary).toEqual({ same: 1, changed: 1, added: 1, removed: 1 });
    expect(cmpV1V2.slides.find((s) => s.key === "slides/01.slide.md")?.status).toBe("same");

    // Read-only invariant: git state unchanged
    expect(await gitState(workspace)).toEqual(beforeGit);
  });

  it("matches single-file deck slides by 0-based index", async () => {
    const workspace = await tempDir("studio-compare-single-");
    await write(workspace, {
      "solo.slide.md": [
        "---",
        "title: Solo",
        "---",
        "",
        "<!-- template: cover -->",
        "# Slide 1",
        "",
        "---",
        "",
        "# Slide 2",
        "",
      ].join("\n"),
    });
    initRepo(workspace);
    const v1 = commit(workspace, "v1");

    await write(workspace, {
      "solo.slide.md": [
        "---",
        "title: Solo",
        "---",
        "",
        "<!-- template: cover -->",
        "# Slide 1",
        "",
        "---",
        "",
        "# Slide 2 edited",
        "",
        "---",
        "",
        "# Slide 3 added",
        "",
      ].join("\n"),
    });

    const api = await studio(workspace);
    const res = await api.compare(v1, "now", SOLO);
    expect(res.status).toBe(200);
    const cmp = DeckComparisonSchema.parse(res.body);
    expect(cmp.summary).toEqual({ same: 1, changed: 1, added: 1, removed: 0 });
    expect(cmp.slides.map((s) => [s.key, s.status])).toEqual([
      ["#0", "same"],
      ["#1", "changed"],
      ["#2", "added"],
    ]);
  });

  it("reports identical versions with 0 changes", async () => {
    const workspace = await tempDir("studio-compare-same-");
    await write(path.join(workspace, "talk"), FOLDER_DECK);
    initRepo(workspace);
    const v1 = commit(workspace, "v1");

    const api = await studio(workspace);
    const res = await api.compare(v1, "now");
    expect(res.status).toBe(200);
    const cmp = DeckComparisonSchema.parse(res.body);
    expect(cmp.summary).toEqual({ same: 2, changed: 0, added: 0, removed: 0 });
    expect(cmp.right.dirty).toBe(false);
  });

  it("rejects malformed SHAs, identical from/to, and unknown SHAs, and handles missing live slide preview", async () => {
    const workspace = await tempDir("studio-compare-errors-");
    await write(path.join(workspace, "talk"), FOLDER_DECK);
    initRepo(workspace);
    const v1 = commit(workspace, "v1");

    const api = await studio(workspace);

    // Malformed / option-like SHA -> 422 VALIDATION_FAILED
    const badFrom = await api.compare("--upload-pack=evil");
    expect(badFrom.status).toBe(422);
    expect((badFrom.body as { error: { code: string } }).error.code).toBe("VALIDATION_FAILED");

    const badTo = await api.compare(v1, "../etc/passwd");
    expect(badTo.status).toBe(422);
    expect((badTo.body as { error: { code: string } }).error.code).toBe("VALIDATION_FAILED");

    // Identical from and to -> 422 VALIDATION_FAILED
    const same = await api.compare(v1, v1);
    expect(same.status).toBe(422);
    expect((same.body as { error: { code: string } }).error.code).toBe("VALIDATION_FAILED");

    const bothNow = await api.compare("now", "now");
    expect(bothNow.status).toBe(422);
    expect((bothNow.body as { error: { code: string } }).error.code).toBe("VALIDATION_FAILED");

    // Unknown SHA -> 404 VERSION_NOT_FOUND
    const unknown = await api.compare("0".repeat(40), "now");
    expect(unknown.status).toBe(404);
    expect((unknown.body as { error: { code: string } }).error.code).toBe("VERSION_NOT_FOUND");

    // Unknown live slide preview -> 404 SLIDE_NOT_FOUND
    const missingSlide = await api.livePreview("slides/nope.slide.md");
    expect(missingSlide.status).toBe(404);
    expect((missingSlide.body as { error: { code: string } }).error.code).toBe("SLIDE_NOT_FOUND");
  });
});

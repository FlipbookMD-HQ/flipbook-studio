import { describe, expect, it } from "vitest";
import { CoverPreviewCache } from "../src/server/cover-preview.js";
import { encodeDeckId } from "../src/server/paths.js";
import { FOLDER_DECK, PORT, SINGLE_DECK, headers, makeApp, tempDir, write } from "./helpers.js";

function prefixed(files: Record<string, string>, prefix: string) {
  return Object.fromEntries(Object.entries(files).map(([name, body]) => [`${prefix}/${name}`, body]));
}

describe("CoverPreviewCache", () => {
  it("evicts the least recently used entry when capacity is exceeded", () => {
    const cache = new CoverPreviewCache(2);
    cache.set("d1", "h1", "<p>1</p>");
    cache.set("d2", "h2", "<p>2</p>");
    // Touch d1 so d2 becomes the least recently used.
    expect(cache.get("d1", "h1")).toBe("<p>1</p>");
    cache.set("d3", "h3", "<p>3</p>");

    expect(cache.size).toBe(2);
    expect(cache.has("d1")).toBe(true);
    expect(cache.has("d2")).toBe(false);
    expect(cache.has("d3")).toBe(true);
  });

  it("misses when slide0Hash changes for the same deckId", () => {
    const cache = new CoverPreviewCache(10);
    cache.set("d1", "h1", "<p>old</p>");
    expect(cache.get("d1", "h2")).toBeNull();
  });
});

describe("Workspace coverPreviewUrl & GET /api/decks/:id/cover-preview", () => {
  it("returns coverPreviewUrl for valid decks and null for broken decks", async () => {
    const root = await tempDir();
    await write(root, {
      ...prefixed(FOLDER_DECK, "talk"),
      "broken/presentation.yml": "title: Broken\nslides:\n  - slides/missing.slide.md\n",
    });
    const app = await makeApp(root);
    const res = await app.request("/api/workspace", { headers: headers() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { decks: Array<{ path: string; coverPreviewUrl: string | null }> };
    const talk = body.decks.find((d) => d.path === "talk")!;
    const broken = body.decks.find((d) => d.path === "broken")!;
    expect(talk.coverPreviewUrl).toBe(`/api/decks/${encodeDeckId("talk")}/cover-preview`);
    expect(broken.coverPreviewUrl).toBeNull();
  });

  it("renders sandboxed slide-1 HTML with script-src 'none' CSP and hits cache until slide 1 changes", async () => {
    const root = await tempDir();
    await write(root, {
      ...prefixed(FOLDER_DECK, "talk"),
    });
    const app = await makeApp(root);
    const id = encodeDeckId("talk");
    const hostHeaders = { host: `127.0.0.1:${PORT}` };

    const first = await app.request(`/api/decks/${id}/cover-preview`, { headers: hostHeaders });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("text/html");
    const csp = first.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'none'");
    expect(csp).toContain("sandbox");
    expect(first.headers.get("x-cover-cache")).toBe("MISS");
    const firstHtml = await first.text();
    expect(firstHtml).toContain("First");

    // Second request with unchanged slide 1 hits the cache.
    const second = await app.request(`/api/decks/${id}/cover-preview`, { headers: hostHeaders });
    expect(second.status).toBe(200);
    expect(second.headers.get("x-cover-cache")).toBe("HIT");
    expect(await second.text()).toBe(firstHtml);

    // Edit slide 1 -> cache invalidates and re-renders.
    await write(root, { "talk/slides/01.slide.md": "# Updated Cover\n\nNew body.\n" });
    const third = await app.request(`/api/decks/${id}/cover-preview`, { headers: hostHeaders });
    expect(third.status).toBe(200);
    expect(third.headers.get("x-cover-cache")).toBe("MISS");
    expect(await third.text()).toContain("Updated Cover");
  });

  it("works for single-file decks too", async () => {
    const root = await tempDir();
    await write(root, { "solo.slide.md": SINGLE_DECK });
    const app = await makeApp(root);
    const id = encodeDeckId("solo.slide.md");
    const res = await app.request(`/api/decks/${id}/cover-preview`, {
      headers: { host: `127.0.0.1:${PORT}` },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("One");
  });

  it("returns 404 DECK_NOT_FOUND for an unknown deck and 422 DECK_LOAD_FAILED for a broken deck", async () => {
    const root = await tempDir();
    await write(root, {
      "broken/presentation.yml": "title: Broken\nslides:\n  - slides/missing.slide.md\n",
    });
    const app = await makeApp(root);
    const hostHeaders = { host: `127.0.0.1:${PORT}` };

    const missing = await app.request(`/api/decks/${encodeDeckId("nope")}/cover-preview`, {
      headers: hostHeaders,
    });
    expect(missing.status).toBe(404);
    expect((await missing.json()).error.code).toBe("DECK_NOT_FOUND");

    const broken = await app.request(`/api/decks/${encodeDeckId("broken")}/cover-preview`, {
      headers: hostHeaders,
    });
    expect(broken.status).toBe(422);
    const brokenBody = (await broken.json()) as { error: { code: string; path?: string } };
    expect(brokenBody.error.code).toBe("DECK_LOAD_FAILED");
    expect(brokenBody.error.path).toBe("broken");
  });

  it("rejects non-GET requests to cover-preview with 403 FORBIDDEN_ORIGIN", async () => {
    const root = await tempDir();
    await write(root, { "solo.slide.md": SINGLE_DECK });
    const app = await makeApp(root);
    const id = encodeDeckId("solo.slide.md");
    const res = await app.request(`/api/decks/${id}/cover-preview`, {
      method: "POST",
      headers: { host: `127.0.0.1:${PORT}` },
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("FORBIDDEN_ORIGIN");
  });
});

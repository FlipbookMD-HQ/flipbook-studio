import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkExportDependencies } from "@flipbook-md/core";
import { AuthStore } from "../src/server/auth/store.js";
import { LoginRateLimiter } from "../src/server/auth/rate-limit.js";
import type { ExportServices } from "../src/server/exports.js";
import { encodeDeckId } from "../src/server/paths.js";
import { SettingsStore } from "../src/server/settings.js";
import { CSRF_HEADER, SESSION_COOKIE } from "../src/shared/api.js";
import { PORT, headers, makeApp, tempDir } from "./helpers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const talkFixture = path.resolve(here, "../fixtures/ws/blueprint-talk");
const talk = encodeDeckId("talk");
const LONG = `# Ask\n\n${"Name the owner, the option, and the date. ".repeat(8)}\n`;

let home: string | undefined;
const apps: { shutdown: () => Promise<void> }[] = [];
beforeEach(async () => {
  home = process.env.FLIPBOOK_HOME;
  process.env.FLIPBOOK_HOME = await tempDir("studio-home-");
});
afterEach(async () => {
  process.env.FLIPBOOK_HOME = home;
  await Promise.all(apps.splice(0).map((app) => app.shutdown()));
});

/** A fake exporter: one progress event per slide, `delay` ms apart; honours the abort signal. */
function fakeServices(overrides: Partial<ExportServices> = {}, delay = 5): ExportServices {
  const run = async (
    presentation: { slides: unknown[] },
    { onProgress, signal }: { onProgress: (p: { done: number; total: number }) => void; signal: AbortSignal },
  ) => {
    const files: string[] = [];
    for (let index = 0; index < presentation.slides.length; index += 1) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (signal.aborted) return { cancelled: true, files };
      files.push(`${index + 1}.png`);
      onProgress({ done: index + 1, total: presentation.slides.length });
    }
    return { files: [...files, "README.txt"] };
  };
  return {
    checkDependencies: async () => ({ ok: true, missing: [], installCommand: null }),
    carousel: run as ExportServices["carousel"],
    video: run as ExportServices["video"],
    ...overrides,
  };
}

async function setup(services?: ExportServices, files: Record<string, string> = {}) {
  const root = await tempDir();
  await fs.cp(talkFixture, path.join(root, "talk"), { recursive: true });
  for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(root, "talk", name), text);
  const app = await makeApp(root, [], services ? { exportServices: services } : {});
  apps.push(app);
  return { root, app };
}

type App = Awaited<ReturnType<typeof setup>>["app"];

const post = (app: App, url: string, body: unknown) =>
  app.request(url, {
    method: "POST",
    headers: headers({ "content-type": "application/json" }),
    body: JSON.stringify(body),
  });

/** Reads a job's SSE stream to its end and returns the events. */
async function events(app: App, jobId: string) {
  const response = await app.request(`/api/jobs/${jobId}/events`, { headers: headers() });
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const text = await response.text();
  return text
    .split("\n\n")
    .filter((block) => block.includes("data:"))
    .map((block) =>
      JSON.parse(
        block
          .split("\n")
          .find((line) => line.startsWith("data:"))!
          .slice(5),
      ),
    );
}

describe("POST /api/decks/:id/present", () => {
  it("starts one player server per deck, reuses it, and serves saved edits", async () => {
    const { root, app } = await setup();
    const first = await (await post(app, `/api/decks/${talk}/present`, { slideIndex: 2 })).json();
    expect(first.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?slide=3$/);
    expect(first.announcerUrl).toBe(`${new URL(first.url).origin}/announcer`);
    const second = await (await post(app, `/api/decks/${talk}/present`, {})).json();
    expect(new URL(second.url).origin).toBe(new URL(first.url).origin);
    expect(second.url.endsWith("?slide=1")).toBe(true);
    expect(app.players.size).toBe(1);

    const origin = new URL(first.url).origin;
    expect((await (await fetch(`${origin}/api/presentation`)).json()).slides[1].title).toBe(
      "Name the decision",
    );
    await fs.writeFile(path.join(root, "talk/slides/02_point.slide.md"), "# Renamed point\n\nText.\n");
    expect((await (await fetch(`${origin}/api/presentation`)).json()).slides[1].title).toBe("Renamed point");
    expect((await fetch(`${origin}/announcer`)).status).toBe(200);
  });

  it("refuses a deck that breaks its blueprint with BLUEPRINT_FAILED", async () => {
    const { app } = await setup(undefined, { "slides/05_conclusion.slide.md": LONG });
    const response = await post(app, `/api/decks/${talk}/present`, {});
    expect(response.status).toBe(422);
    const { error } = await response.json();
    expect(error.code).toBe("BLUEPRINT_FAILED");
    expect(error.details.violations[0]).toMatchObject({
      code: "MAX_CHARS",
      source: "slides/05_conclusion.slide.md",
    });
    expect(app.players.size).toBe(0);
  });

  it("closes player servers when Studio stops", async () => {
    const { app } = await setup();
    const { url } = await (await post(app, `/api/decks/${talk}/present`, {})).json();
    await app.shutdown();
    expect(app.players.size).toBe(0);
    await expect(fetch(url)).rejects.toThrow();
  });

  it("serves same-origin /present/:deckId/* player and presenter assets", async () => {
    const { app } = await setup();
    const hostHeaders = { host: `127.0.0.1:${PORT}` };

    const index = await app.request(`/present/${talk}/`, { headers: hostHeaders });
    expect(index.status).toBe(200);
    const indexHtml = await index.text();
    expect(indexHtml).toContain(`/present/${talk}/styles.css`);
    expect(indexHtml).toContain(`/present/${talk}/app.js`);
    expect(indexHtml).toContain(`/present/${talk}/announcer`);

    const announcer = await app.request(`/present/${talk}/announcer`, { headers: hostHeaders });
    expect(announcer.status).toBe(200);
    const announcerHtml = await announcer.text();
    expect(announcerHtml).toContain(`href="/present/${talk}/"`);
    expect(announcerHtml).toContain('id="up-next-slide"');
    expect(announcerHtml).toContain('id="speaker-timer"');

    const appJs = await (await app.request(`/present/${talk}/app.js`, { headers: hostHeaders })).text();
    expect(appJs).toContain(`/present/${talk}/api/presentation`);
    expect(appJs).toContain(`/present/${talk}/templates.css`);
    expect(appJs).toContain(`/present/${talk}/events`);
    expect(appJs).toContain(`/present/${talk}/qa`);
    expect(appJs).not.toContain('"/api/present-events"');
    expect(appJs).not.toContain('"/api/qa"');

    const dataRes = await app.request(`/present/${talk}/api/presentation`, { headers: hostHeaders });
    expect(dataRes.status).toBe(200);
    const data = await dataRes.json();
    expect(data.slides[1].title).toBe("Name the decision");
    expect(data.eventsUrl).toBe(`/present/${talk}/events`);
    expect(data.qaUrl).toBe(`/present/${talk}/qa`);
    expect(data.capabilities).toEqual({ events: true, qa: true, remote: true });

    const templatesCss = await app.request(`/present/${talk}/templates.css`, { headers: hostHeaders });
    expect(templatesCss.status).toBe(200);

    const presentationCss = await app.request(`/present/${talk}/presentation.css`, { headers: hostHeaders });
    expect(presentationCss.status).toBe(200);

    const traversal = await app.request(`/present/${talk}/presentation-file/..%2F..%2Fsecret.txt`, {
      headers: hostHeaders,
    });
    expect(traversal.status).toBe(403);

    const postDenied = await app.request(`/present/${talk}/`, { method: "POST", headers: hostHeaders });
    expect(postDenied.status).toBe(403);
  });

  it("returns same-origin URLs in team mode and requires a valid session cookie", async () => {
    const root = await tempDir();
    await fs.cp(talkFixture, path.join(root, "talk"), { recursive: true });
    const cfgDir = await tempDir("team-present-cfg-");
    const authStore = await AuthStore.open(cfgDir);
    const settings = await SettingsStore.open(cfgDir, () => {});
    const app = await makeApp(root, [], {
      mode: "team",
      host: "127.0.0.1",
      authStore,
      settings,
      rateLimiter: new LoginRateLimiter(),
    });
    apps.push(app);

    const unauthPresent = await app.request(`/present/${talk}/`, {
      headers: { host: `127.0.0.1:${PORT}` },
    });
    expect(unauthPresent.status).toBe(409);

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: {
        host: `127.0.0.1:${PORT}`,
        origin: `http://127.0.0.1:${PORT}`,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        username: "admin",
        displayName: "Admin",
        email: "admin@team.local",
        password: "admin-password-123",
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = setupRes.headers.get("set-cookie")!.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`))![1]!;
    const { csrfToken } = await setupRes.json();

    const unauthAfterSetup = await app.request(`/present/${talk}/`, {
      headers: { host: `127.0.0.1:${PORT}` },
    });
    expect(unauthAfterSetup.status).toBe(401);

    const presentRes = await app.request(`/api/decks/${talk}/present`, {
      method: "POST",
      headers: {
        host: `127.0.0.1:${PORT}`,
        origin: `http://127.0.0.1:${PORT}`,
        "sec-fetch-site": "same-origin",
        cookie: `${SESSION_COOKIE}=${cookie}`,
        [CSRF_HEADER]: csrfToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ slideIndex: 2 }),
    });
    expect(presentRes.status).toBe(200);
    expect(await presentRes.json()).toEqual({
      url: `/present/${talk}/?slide=3`,
      announcerUrl: `/present/${talk}/announcer`,
    });
    expect(app.players.size).toBe(0);

    const authedPlayer = await app.request(`/present/${talk}/`, {
      headers: {
        host: `127.0.0.1:${PORT}`,
        cookie: `${SESSION_COOKIE}=${cookie}`,
      },
    });
    expect(authedPlayer.status).toBe(200);

    const authedJs = await (
      await app.request(`/present/${talk}/app.js`, {
        headers: { host: `127.0.0.1:${PORT}`, cookie: `${SESSION_COOKIE}=${cookie}` },
      })
    ).text();
    expect(authedJs).toContain(CSRF_HEADER);
    expect(authedJs).toContain(csrfToken);
  });

  it("relays laser SSE events and enforces sanitization, bounds, CSRF, and ACLs on /present/:deckId/events & /qa", async () => {
    const root = await tempDir();
    await fs.cp(talkFixture, path.join(root, "talk"), { recursive: true });
    const cfgDir = await tempDir("team-laser-qa-cfg-");
    const authStore = await AuthStore.open(cfgDir);
    const settings = await SettingsStore.open(cfgDir, () => {});
    const app = await makeApp(root, [], {
      mode: "team",
      host: "127.0.0.1",
      authStore,
      settings,
      rateLimiter: new LoginRateLimiter(),
    });
    apps.push(app);

    const baseHeaders = {
      host: `127.0.0.1:${PORT}`,
      origin: `http://127.0.0.1:${PORT}`,
      "sec-fetch-site": "same-origin",
    };

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: { ...baseHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        username: "admin",
        displayName: "Admin",
        email: "admin@team.local",
        password: "admin-password-123",
      }),
    });
    expect(setupRes.status).toBe(201);
    const adminCookie = setupRes.headers
      .get("set-cookie")!
      .match(new RegExp(`${SESSION_COOKIE}=([^;]+)`))![1]!;
    const { csrfToken: adminCsrf } = await setupRes.json();
    const adminAuthed = {
      ...baseHeaders,
      cookie: `${SESSION_COOKIE}=${adminCookie}`,
      [CSRF_HEADER]: adminCsrf,
      "content-type": "application/json",
    };

    // Create a viewer and restrict `talk` via per-deck ACL so viewer1 has no access.
    const createUserRes = await app.request("/api/team/users", {
      method: "POST",
      headers: adminAuthed,
      body: JSON.stringify({
        username: "viewer1",
        displayName: "Viewer One",
        email: "viewer1@team.local",
        role: "viewer",
        password: "viewer-password-123",
      }),
    });
    expect(createUserRes.status).toBe(201);

    const aclRes = await app.request(`/api/auth/decks/${talk}/access`, {
      method: "PUT",
      headers: adminAuthed,
      body: JSON.stringify({ mode: "allowlist", userIds: [] }),
    });
    expect(aclRes.status).toBe(200);

    const loginRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: { ...baseHeaders, "content-type": "application/json" },
      body: JSON.stringify({ username: "viewer1", password: "viewer-password-123" }),
    });
    expect(loginRes.status).toBe(200);
    const viewerCookie = loginRes.headers
      .get("set-cookie")!
      .match(new RegExp(`${SESSION_COOKIE}=([^;]+)`))![1]!;
    const { csrfToken: viewerCsrf } = await loginRes.json();

    // Unauthenticated & unauthorized checks.
    expect((await app.request(`/present/${talk}/qa`, { headers: baseHeaders })).status).toBe(401);
    expect(
      (
        await app.request(`/present/${talk}/qa`, {
          headers: { ...baseHeaders, cookie: `${SESSION_COOKIE}=${viewerCookie}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/present/${talk}/events`, {
          method: "POST",
          headers: {
            ...baseHeaders,
            cookie: `${SESSION_COOKIE}=${viewerCookie}`,
            [CSRF_HEADER]: viewerCsrf,
            "content-type": "application/json",
          },
          body: JSON.stringify({ type: "laser", active: true, x: 0.5, y: 0.5 }),
        })
      ).status,
    ).toBe(403);

    // Missing CSRF token is rejected on POST and PATCH.
    const missingCsrfEvent = await app.request(`/present/${talk}/events`, {
      method: "POST",
      headers: {
        ...baseHeaders,
        cookie: `${SESSION_COOKIE}=${adminCookie}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ type: "laser", active: true, x: 0.5, y: 0.5 }),
    });
    expect(missingCsrfEvent.status).toBe(403);
    expect((await missingCsrfEvent.json()).error.code).toBe("CSRF_INVALID");

    const missingCsrfQa = await app.request(`/present/${talk}/qa`, {
      method: "POST",
      headers: {
        ...baseHeaders,
        cookie: `${SESSION_COOKIE}=${adminCookie}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: "Hello?" }),
    });
    expect(missingCsrfQa.status).toBe(403);
    expect((await missingCsrfQa.json()).error.code).toBe("CSRF_INVALID");

    // Subscribe to SSE stream and verify laser + Q&A events arrive.
    const sseController = new AbortController();
    const sseRes = await app.request(`/present/${talk}/events`, {
      headers: { ...baseHeaders, cookie: `${SESSION_COOKIE}=${adminCookie}` },
      signal: sseController.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const readNextEvent = async () => {
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const line = buf.split("\n").find((l) => l.startsWith("data:"));
        if (line) return JSON.parse(line.slice(5));
      }
      throw new Error("SSE stream closed before receiving event");
    };

    // Laser event with out-of-range coordinates is clamped to [0, 1].
    const laserRes = await app.request(`/present/${talk}/events`, {
      method: "POST",
      headers: adminAuthed,
      body: JSON.stringify({ tab: "presenter-1", type: "laser", active: true, x: 1.5, y: -0.2 }),
    });
    expect(laserRes.status).toBe(200);
    expect(await readNextEvent()).toEqual({
      tab: "presenter-1",
      type: "laser",
      active: true,
      x: 1,
      y: 0,
    });

    // Q&A submit sanitizes HTML/control chars and bounds length.
    const emptyQa = await app.request(`/present/${talk}/qa`, {
      method: "POST",
      headers: adminAuthed,
      body: JSON.stringify({ text: "  <>\u0007  " }),
    });
    expect(emptyQa.status).toBe(400);

    const longText = `<script>alert(1)</script>${"x".repeat(320)}`;
    const submitRes = await app.request(`/present/${talk}/qa`, {
      method: "POST",
      headers: adminAuthed,
      body: JSON.stringify({
        action: "qa-submit",
        item: { author: "<b>Ada</b>\u0000", text: longText },
      }),
    });
    expect(submitRes.status).toBe(201);
    const { item: created } = await submitRes.json();
    expect(created.author).toBe("b Ada /b");
    expect(created.text).not.toContain("<");
    expect(created.text).not.toContain(">");
    expect(created.text.length).toBeLessThanOrEqual(280);
    expect(created.status).toBe("open");

    const qaEvent = await readNextEvent();
    expect(qaEvent.type).toBe("qa-submit");
    expect(qaEvent.item.id).toBe(created.id);

    // PATCH without CSRF fails; PATCH with CSRF highlights and broadcasts qa-update.
    const patchNoCsrf = await app.request(`/present/${talk}/qa/${created.id}`, {
      method: "PATCH",
      headers: {
        ...baseHeaders,
        cookie: `${SESSION_COOKIE}=${adminCookie}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: "highlighted" }),
    });
    expect(patchNoCsrf.status).toBe(403);

    const patchRes = await app.request(`/present/${talk}/qa/${created.id}`, {
      method: "PATCH",
      headers: adminAuthed,
      body: JSON.stringify({ status: "highlighted" }),
    });
    expect(patchRes.status).toBe(200);
    const patched = await patchRes.json();
    expect(patched.item.status).toBe("highlighted");
    expect((await readNextEvent()).type).toBe("qa-update");

    // Second question highlighted demotes the first one to open.
    const secondRes = await app.request(`/present/${talk}/qa`, {
      method: "POST",
      headers: adminAuthed,
      body: JSON.stringify({ text: "Second question?" }),
    });
    expect(secondRes.status).toBe(201);
    const { item: second } = await secondRes.json();
    await readNextEvent(); // consume qa-submit

    const highlightSecond = await app.request(`/present/${talk}/qa/${second.id}`, {
      method: "PATCH",
      headers: adminAuthed,
      body: JSON.stringify({ status: "highlighted" }),
    });
    expect(highlightSecond.status).toBe(200);
    const listAfter = await (
      await app.request(`/present/${talk}/qa`, {
        headers: { ...baseHeaders, cookie: `${SESSION_COOKIE}=${adminCookie}` },
      })
    ).json();
    expect(listAfter.items.find((i: { id: string }) => i.id === created.id).status).toBe("open");
    expect(listAfter.items.find((i: { id: string }) => i.id === second.id).status).toBe("highlighted");

    sseController.abort();
    await reader.cancel().catch(() => {});
  });
});

describe("export jobs", () => {
  it("starts a job (202) and streams progress then done, in order", async () => {
    const { app } = await setup(fakeServices());
    const response = await post(app, `/api/decks/${talk}/exports`, { preset: "instagram", format: "png" });
    expect(response.status).toBe(202);
    const { jobId } = await response.json();
    const stream = await events(app, jobId);
    expect(stream.map((event) => event.type)).toEqual([
      "progress",
      "progress",
      "progress",
      "progress",
      "progress",
      "progress",
      "done",
    ]);
    expect(stream.filter((event) => event.type === "progress").map((event) => event.done)).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    expect(stream.at(-1)).toEqual({
      type: "done",
      outputDir: "exports/talk/instagram-png",
      files: ["1.png", "2.png", "3.png", "4.png", "5.png", "README.txt"],
    });
    // Reconnecting after the end replays the final state.
    expect(await events(app, jobId)).toEqual([{ type: "progress", done: 5, total: 5 }, stream.at(-1)]);
    const info = await (await app.request(`/api/decks/${talk}/exports`, { headers: headers() })).json();
    expect(info.job).toMatchObject({ id: jobId, state: "done", progress: { done: 5, total: 5 } });
  });

  it("returns 422 BLUEPRINT_FAILED with the violations before checking anything else", async () => {
    let checked = false;
    const services = fakeServices({
      checkDependencies: async () => ((checked = true), { ok: true, missing: [], installCommand: null }),
    });
    const { app } = await setup(services, { "slides/05_conclusion.slide.md": LONG });
    const response = await post(app, `/api/decks/${talk}/exports`, { preset: "instagram", format: "png" });
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatchObject({
      code: "BLUEPRINT_FAILED",
      details: { violations: [{ code: "MAX_CHARS" }] },
    });
    expect(checked).toBe(false);
  });

  it("returns 424 DEPENDENCY_MISSING with the install command", async () => {
    const services = fakeServices({
      checkDependencies: async (format) => ({
        ok: false,
        missing: format === "video" ? ["ffmpeg"] : ["chromium"],
        installCommand: format === "video" ? "brew install ffmpeg" : "npx playwright install chromium",
      }),
    });
    const { app } = await setup(services);
    const response = await post(app, `/api/decks/${talk}/exports`, {
      preset: "x",
      format: "video",
      duration: 10,
    });
    expect(response.status).toBe(424);
    expect((await response.json()).error).toMatchObject({
      code: "DEPENDENCY_MISSING",
      details: { missing: ["ffmpeg"], installCommand: "brew install ffmpeg" },
    });
  });

  it("returns 409 JOB_RUNNING while an export runs, and DELETE cancels it", async () => {
    const { root, app } = await setup(fakeServices({}, 60));
    const { jobId } = await (
      await post(app, `/api/decks/${talk}/exports`, { preset: "instagram", format: "png" })
    ).json();
    const again = await post(app, `/api/decks/${talk}/exports`, { preset: "x", format: "png" });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toMatchObject({ code: "JOB_RUNNING", details: { jobId } });

    await new Promise((resolve) => setTimeout(resolve, 100));
    const cancelled = await app.request(`/api/jobs/${jobId}`, { method: "DELETE", headers: headers() });
    expect(cancelled.status).toBe(200);
    const stream = await events(app, jobId);
    expect(stream.at(-1)).toMatchObject({ type: "cancelled", outputDir: "exports/talk/instagram-png" });
    expect(stream.at(-1).files.length).toBeLessThan(5);
    expect((await app.request(`/api/jobs/${jobId}`, { method: "DELETE", headers: headers() })).status).toBe(
      200,
    );
    expect((await app.request(`/api/jobs/nope`, { method: "DELETE", headers: headers() })).status).toBe(404);
    // A new export may start once the old one has stopped.
    expect((await post(app, `/api/decks/${talk}/exports`, { preset: "x", format: "png" })).status).toBe(202);
    void root;
  });

  it("closing the event stream doesn't stop the job", async () => {
    const { app } = await setup(fakeServices({}, 20));
    const { jobId } = await (
      await post(app, `/api/decks/${talk}/exports`, { preset: "instagram", format: "png" })
    ).json();
    const controller = new AbortController();
    const response = await app.request(`/api/jobs/${jobId}/events`, {
      headers: headers(),
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    await reader.read();
    controller.abort();
    await reader.cancel().catch(() => {});
    const stream = await events(app, jobId);
    expect(stream.at(-1).type).toBe("done");
  });

  it("guards the output folder and uses configuration.yml's defaults", async () => {
    const { root, app } = await setup(fakeServices(), {
      "configuration.yml": "export:\n  output: out/carousel\n  preset: x\n",
    });
    const info = await (await app.request(`/api/decks/${talk}/exports`, { headers: headers() })).json();
    expect(info.defaults).toMatchObject({ preset: "x", format: "png", outputDir: "talk/out/carousel" });
    expect(info.presets.map((preset: { name: string }) => preset.name)).toEqual(
      expect.arrayContaining(["instagram", "x", "linkedin", "linkedin-square", "youtube", "tiktok"]),
    );
    const unknown = await post(app, `/api/decks/${talk}/exports`, { preset: "myspace", format: "png" });
    expect(unknown.status).toBe(422);
    const { jobId } = await (
      await post(app, `/api/decks/${talk}/exports`, { preset: "x", format: "png" })
    ).json();
    expect((await events(app, jobId)).at(-1).outputDir).toBe("talk/out/carousel");

    expect(
      (await post(app, `/api/decks/${talk}/exports`, { preset: "x", format: "png", outputDir: "../outside" }))
        .status,
    ).toBe(403);
    const elsewhere = await tempDir();
    await fs.symlink(elsewhere, path.join(root, "link"));
    const linked = await post(app, `/api/decks/${talk}/exports`, {
      preset: "x",
      format: "png",
      outputDir: "link/new/folder",
    });
    expect(linked.status).toBe(403);
    expect((await linked.json()).error.code).toBe("PATH_OUTSIDE_ROOT");
  });

  it("a video without a duration is refused with the CLI's message", async () => {
    const { app } = await setup(fakeServices());
    const response = await post(app, `/api/decks/${talk}/exports`, { preset: "x", format: "video" });
    expect(response.status).toBe(422);
    expect((await response.json()).error.message).toMatch(/Video export needs a duration/);
  });

  it("a failing export ends with EXPORT_FAILED naming the output folder", async () => {
    const services = fakeServices({ carousel: async () => Promise.reject(new Error("Chromium crashed.")) });
    const { app } = await setup(services);
    const { jobId } = await (
      await post(app, `/api/decks/${talk}/exports`, { preset: "instagram", format: "png" })
    ).json();
    expect((await events(app, jobId)).at(-1)).toEqual({
      type: "failed",
      error: {
        code: "EXPORT_FAILED",
        message: "Chromium crashed. Files written so far stay in exports/talk/instagram-png.",
        path: "exports/talk/instagram-png",
      },
    });
  });
});

const sibling = path.resolve(here, "../../flipbook-md/bin/flipbook.js");
const cli = process.env.FLIPBOOK_CLI ?? (existsSync(sibling) ? sibling : null);
const chromium = (await checkExportDependencies("png")).ok;

describe.skipIf(!cli || !chromium)("a real PNG export", () => {
  it("matches a CLI export of the same deck byte for byte", { timeout: 60_000 }, async () => {
    const { root, app } = await setup();
    const { jobId } = await (
      await post(app, `/api/decks/${talk}/exports`, {
        preset: "instagram",
        format: "png",
        outputDir: "studio-out",
      })
    ).json();
    const done = (await events(app, jobId)).at(-1);
    expect(done.type).toBe("done");
    await promisify(execFile)(process.execPath, [
      cli!,
      "export",
      path.join(root, "talk"),
      "--preset",
      "instagram",
      "--output",
      path.join(root, "cli-out"),
    ]);
    const studio = (await fs.readdir(path.join(root, "studio-out"))).sort();
    expect(studio).toEqual((await fs.readdir(path.join(root, "cli-out"))).sort());
    expect(studio.filter((name) => name.endsWith(".png"))).toHaveLength(5);
    for (const name of studio) {
      const [a, b] = await Promise.all([
        fs.readFile(path.join(root, "studio-out", name)),
        fs.readFile(path.join(root, "cli-out", name)),
      ]);
      expect(a.equals(b), name).toBe(true);
    }
  });
});

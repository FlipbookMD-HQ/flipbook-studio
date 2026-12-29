import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { LoginRateLimiter } from "../src/server/auth/rate-limit.js";
import { AuthStore } from "../src/server/auth/store.js";
import { GitRunner } from "../src/server/history/git.js";
import { SettingsStore } from "../src/server/settings.js";
import { CSRF_HEADER, SESSION_COOKIE } from "../src/shared/api.js";
import { FOLDER_DECK, PORT, makeApp, tempDir, write } from "./helpers.js";

const execFileAsync = promisify(execFile);

function extractCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  if (!match) throw new Error(`Missing ${SESSION_COOKIE} in ${setCookie}`);
  return match[1]!;
}

function teamHeaders(
  cookie: string | null,
  csrf: string | null,
  extra: Record<string, string | null> = {},
): Headers {
  const h = new Headers({ host: `127.0.0.1:${PORT}` });
  if (cookie) h.set("cookie", `${SESSION_COOKIE}=${cookie}`);
  if (csrf) h.set(CSRF_HEADER, csrf);
  for (const [k, v] of Object.entries(extra)) {
    if (v == null) h.delete(k);
    else h.set(k, v);
  }
  return h;
}

async function gitCmd(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout.trim();
}

async function setupTeamWorkspace() {
  const workspace = await tempDir("team-collab-ws-");
  await write(workspace, Object.fromEntries(Object.entries(FOLDER_DECK).map(([k, v]) => [`talk-a/${k}`, v])));
  await write(workspace, Object.fromEntries(Object.entries(FOLDER_DECK).map(([k, v]) => [`talk-b/${k}`, v])));
  const deckA = Buffer.from("talk-a").toString("base64url");
  const deckB = Buffer.from("talk-b").toString("base64url");

  // Initialize a workspace git repo with a *different* host git config to prove team override wins.
  await gitCmd(workspace, ["init"]);
  await gitCmd(workspace, ["config", "user.name", "Host Machine"]);
  await gitCmd(workspace, ["config", "user.email", "host@machine.local"]);
  await gitCmd(workspace, ["add", "-A"]);
  await gitCmd(workspace, ["commit", "-m", "Initial workspace"]);

  const cfgDir = await tempDir("team-collab-cfg-");
  const emptyHome = await tempDir("team-collab-home-");
  const authStore = await AuthStore.open(cfgDir);
  const settings = await SettingsStore.open(cfgDir, () => {});
  const git = new GitRunner({
    env: { ...process.env, HOME: emptyHome, GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  const app = await makeApp(workspace, [], {
    mode: "team",
    host: "127.0.0.1",
    authStore,
    settings,
    rateLimiter: new LoginRateLimiter(),
    git,
  });

  // Bootstrap Admin (Ada) and Member (Grace).
  const setupRes = await app.request("/api/auth/setup", {
    method: "POST",
    headers: teamHeaders(null, null, { "content-type": "application/json" }),
    body: JSON.stringify({
      username: "ada",
      displayName: "Ada Lovelace",
      email: "ada@team.local",
      password: "ada-password-123",
    }),
  });
  expect(setupRes.status).toBe(201);
  const adaCookie = extractCookie(setupRes);
  const { csrfToken: adaCsrf } = await setupRes.json();

  const createMember = await app.request("/api/team/users", {
    method: "POST",
    headers: teamHeaders(adaCookie, adaCsrf, { "content-type": "application/json" }),
    body: JSON.stringify({
      username: "grace",
      displayName: "Grace Hopper",
      email: "grace@team.local",
      role: "member",
      password: "grace-password-123",
    }),
  });
  expect(createMember.status).toBe(201);

  const loginMember = await app.request("/api/auth/login", {
    method: "POST",
    headers: teamHeaders(null, null, { "content-type": "application/json" }),
    body: JSON.stringify({ username: "grace", password: "grace-password-123" }),
  });
  expect(loginMember.status).toBe(200);
  const graceCookie = extractCookie(loginMember);
  const { csrfToken: graceCsrf } = await loginMember.json();

  return {
    app,
    workspace,
    deckA,
    deckB,
    ada: { cookie: adaCookie, csrf: adaCsrf },
    grace: { cookie: graceCookie, csrf: graceCsrf },
  };
}

describe("US-34: Team git author attribution & actor-scoped undo journal", () => {
  it("records each signed-in user's git author on concurrent saves, overriding host git config", async () => {
    const { app, workspace, deckA, deckB, ada, grace } = await setupTeamWorkspace();

    const detailA = await (
      await app.request(`/api/decks/${deckA}`, { headers: teamHeaders(ada.cookie, null) })
    ).json();
    const detailB = await (
      await app.request(`/api/decks/${deckB}`, { headers: teamHeaders(grace.cookie, null) })
    ).json();

    const slideA = detailA.slides[0];
    const slideB = detailB.slides[0];

    await app.request(`/api/decks/${deckA}/slides/${encodeURIComponent(slideA.id)}`, {
      method: "PUT",
      headers: teamHeaders(ada.cookie, ada.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        baseHash: detailA.hashes[slideA.id],
        draft: { ...slideA.draft, markdown: "# Ada's deck\n\nUpdated by Ada." },
      }),
    });
    await app.request(`/api/decks/${deckB}/slides/${encodeURIComponent(slideB.id)}`, {
      method: "PUT",
      headers: teamHeaders(grace.cookie, grace.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        baseHash: detailB.hashes[slideB.id],
        draft: { ...slideB.draft, markdown: "# Grace's deck\n\nUpdated by Grace." },
      }),
    });

    // Simultaneous saveVersion calls in the same workspace repo queue cleanly with distinct authors.
    const [saveAda, saveGrace] = await Promise.all([
      app.request(`/api/decks/${deckA}/versions`, {
        method: "POST",
        headers: teamHeaders(ada.cookie, ada.csrf, { "content-type": "application/json" }),
        body: JSON.stringify({ note: "Ada save" }),
      }),
      app.request(`/api/decks/${deckB}/versions`, {
        method: "POST",
        headers: teamHeaders(grace.cookie, grace.csrf, { "content-type": "application/json" }),
        body: JSON.stringify({ note: "Grace save" }),
      }),
    ]);
    expect(saveAda.status).toBe(201);
    expect(saveGrace.status).toBe(201);

    const logOutput = await gitCmd(workspace, ["log", "-n", "2", "--format=%an <%ae> | %s"]);
    const lines = logOutput.split("\n");
    expect(lines).toContain("Ada Lovelace <ada@team.local> | Ada save");
    expect(lines).toContain("Grace Hopper <grace@team.local> | Grace save");
    expect(logOutput).not.toContain("Host Machine");

    // Updating self profile via PATCH /api/auth/me updates subsequent commit author.
    const meRes = await app.request("/api/auth/me", {
      method: "PATCH",
      headers: teamHeaders(grace.cookie, grace.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({ displayName: "Rear Adm. Grace", email: "adm.grace@team.local" }),
    });
    expect(meRes.status).toBe(200);

    const detailB2 = await (
      await app.request(`/api/decks/${deckB}`, { headers: teamHeaders(grace.cookie, null) })
    ).json();
    await app.request(`/api/decks/${deckB}/slides/${encodeURIComponent(slideB.id)}`, {
      method: "PUT",
      headers: teamHeaders(grace.cookie, grace.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        baseHash: detailB2.hashes[slideB.id],
        draft: { ...slideB.draft, markdown: "# Grace's deck\n\nUpdated again." },
      }),
    });
    const saveGrace2 = await app.request(`/api/decks/${deckB}/versions`, {
      method: "POST",
      headers: teamHeaders(grace.cookie, grace.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({ note: "Grace updated author" }),
    });
    expect(saveGrace2.status).toBe(201);
    const headAuthor = await gitCmd(workspace, ["log", "-n", "1", "--format=%an <%ae>"]);
    expect(headAuthor).toBe("Rear Adm. Grace <adm.grace@team.local>");
  });

  it("isolates undo stacks per actor, blocks same-slide undo with UNDO_CONFLICT, and allows independent different-slide undo", async () => {
    const { app, deckA, ada, grace } = await setupTeamWorkspace();

    const detail = await (
      await app.request(`/api/decks/${deckA}`, { headers: teamHeaders(ada.cookie, null) })
    ).json();
    const slide1 = detail.slides[0];
    const slide2 = detail.slides[1];

    // Ada edits slide 1.
    const editAda = await app.request(`/api/decks/${deckA}/slides/${encodeURIComponent(slide1.id)}`, {
      method: "PUT",
      headers: teamHeaders(ada.cookie, ada.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        baseHash: detail.hashes[slide1.id],
        draft: { ...slide1.draft, markdown: "# Slide 1 by Ada" },
      }),
    });
    expect(editAda.status).toBe(200);

    // Grace sees an empty undo stack (cannot see Ada's step).
    const graceHistBefore = await (
      await app.request(`/api/decks/${deckA}/history`, { headers: teamHeaders(grace.cookie, null) })
    ).json();
    expect(graceHistBefore).toEqual({ undo: null, redo: null });

    // Ada sees her own undo step.
    const adaHist = await (
      await app.request(`/api/decks/${deckA}/history`, { headers: teamHeaders(ada.cookie, null) })
    ).json();
    expect(adaHist.undo).toBe("Edit slide 1");

    // Grace edits slide 2 (a different file in the folder deck).
    const editGraceSlide2 = await app.request(`/api/decks/${deckA}/slides/${encodeURIComponent(slide2.id)}`, {
      method: "PUT",
      headers: teamHeaders(grace.cookie, grace.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        baseHash: detail.hashes[slide2.id],
        draft: { ...slide2.draft, markdown: "# Slide 2 by Grace" },
      }),
    });
    expect(editGraceSlide2.status).toBe(200);

    // Both Ada and Grace can independently undo their separate-slide edits.
    const undoAda = await app.request(`/api/decks/${deckA}/undo`, {
      method: "POST",
      headers: teamHeaders(ada.cookie, ada.csrf),
    });
    expect(undoAda.status).toBe(200);
    const undoGrace = await app.request(`/api/decks/${deckA}/undo`, {
      method: "POST",
      headers: teamHeaders(grace.cookie, grace.csrf),
    });
    expect(undoGrace.status).toBe(200);

    // Now test same-slide UNDO_CONFLICT:
    // Refresh hashes, Ada edits slide 1, then Grace edits slide 1 (with new hash), then Ada tries to undo.
    const d1 = await (
      await app.request(`/api/decks/${deckA}`, { headers: teamHeaders(ada.cookie, null) })
    ).json();
    const adaEdit1 = await app.request(`/api/decks/${deckA}/slides/${encodeURIComponent(slide1.id)}`, {
      method: "PUT",
      headers: teamHeaders(ada.cookie, ada.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        baseHash: d1.hashes[slide1.id],
        draft: { ...slide1.draft, markdown: "# Slide 1 Ada v2" },
      }),
    });
    expect(adaEdit1.status).toBe(200);
    const adaEdit1Body = await adaEdit1.json();

    // Stale baseHash from before Ada's edit returns 409 FILE_CONFLICT.
    const staleGrace = await app.request(`/api/decks/${deckA}/slides/${encodeURIComponent(slide1.id)}`, {
      method: "PUT",
      headers: teamHeaders(grace.cookie, grace.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        baseHash: d1.hashes[slide1.id],
        draft: { ...slide1.draft, markdown: "# Slide 1 Grace stale" },
      }),
    });
    expect(staleGrace.status).toBe(409);
    expect((await staleGrace.json()).error.code).toBe("FILE_CONFLICT");

    // Grace saves with the current hash.
    const graceEdit1 = await app.request(`/api/decks/${deckA}/slides/${encodeURIComponent(slide1.id)}`, {
      method: "PUT",
      headers: teamHeaders(grace.cookie, grace.csrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        baseHash: adaEdit1Body.hashes[slide1.id],
        draft: { ...slide1.draft, markdown: "# Slide 1 Grace v2" },
      }),
    });
    expect(graceEdit1.status).toBe(200);

    // Ada clicks Undo -> 409 UNDO_CONFLICT, Grace's content is preserved.
    const conflictUndo = await app.request(`/api/decks/${deckA}/undo`, {
      method: "POST",
      headers: teamHeaders(ada.cookie, ada.csrf),
    });
    expect(conflictUndo.status).toBe(409);
    const conflictBody = await conflictUndo.json();
    expect(conflictBody.error.code).toBe("UNDO_CONFLICT");

    const finalDetail = await (
      await app.request(`/api/decks/${deckA}`, { headers: teamHeaders(grace.cookie, null) })
    ).json();
    expect(finalDetail.slides[0].draft.markdown).toBe("# Slide 1 Grace v2");
  });
});

describe("access to jobs", () => {
  it("lets only who may see a deck or song follow or cancel its export", async () => {
    const { app, deckA, deckB, ada, grace } = await setupTeamWorkspace();
    const request = (who: { cookie: string; csrf: string }, method: string, at: string, body?: unknown) =>
      app.request(`/api${at}`, {
        method,
        headers: teamHeaders(who.cookie, who.csrf, { "content-type": "application/json" }),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    expect(
      (await request(ada, "PUT", `/auth/decks/${deckA}/access`, { mode: "allowlist", userIds: [] })).status,
    ).toBe(200);
    const start = (deckId: string, format: "png" | "song") =>
      app.jobs.start(
        { deckId, preset: "x", format, outputDir: "out" },
        1,
        ({ signal }) =>
          new Promise((resolve) =>
            signal.addEventListener("abort", () => resolve({ outputDir: "out", files: [], cancelled: true })),
          ),
        () => ({ code: "INTERNAL", message: "" }),
      ).id;
    for (const format of ["png", "song"] as const) {
      const [hidden, open] = [start(deckA, format), start(deckB, format)];
      for (const [method, at] of [
        ["GET", `/jobs/${hidden}/events`],
        ["DELETE", `/jobs/${hidden}`],
        ["GET", `/songs/${deckA}/export`],
      ] as const) {
        const refused = await request(grace, method, at);
        expect([method, at, refused.status]).toEqual([method, at, 403]);
        expect(await refused.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
      }
      expect(app.jobs.get(hidden)!.state).toBe("running");
      // Without an account, not even the ID can be checked.
      expect(
        (await app.request(`/api/jobs/${open}/events`, { headers: teamHeaders(null, null) })).status,
      ).toBe(401);
      expect((await request(grace, "DELETE", `/jobs/${open}`)).status).toBe(200);
      expect(await (await request(grace, "GET", `/jobs/${open}/events`)).text()).toContain("cancelled");
      expect((await request(ada, "DELETE", `/jobs/${hidden}`)).status).toBe(200);
    }
  });
});

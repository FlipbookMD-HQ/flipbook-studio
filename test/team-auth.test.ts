import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LoginRateLimiter } from "../src/server/auth/rate-limit.js";
import { AuthStore } from "../src/server/auth/store.js";
import { SettingsStore } from "../src/server/settings.js";
import { CSRF_HEADER, SESSION_COOKIE, TOKEN_PLACEHOLDER } from "../src/shared/api.js";
import { FOLDER_DECK, PORT, headers, makeApp, tempDir, write } from "./helpers.js";

function extractCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  if (!match) throw new Error(`Missing ${SESSION_COOKIE} in ${setCookie}`);
  return match[1]!;
}

async function makeTeamEnv(nowFn?: () => number) {
  const workspace = await tempDir("team-ws-");
  await write(workspace, Object.fromEntries(Object.entries(FOLDER_DECK).map(([k, v]) => [`talk/${k}`, v])));
  const deckId = Buffer.from("talk").toString("base64url");
  const cfgDir = await tempDir("team-cfg-");
  const authStore = await AuthStore.open(cfgDir, nowFn ? { now: nowFn } : {});
  const settings = await SettingsStore.open(cfgDir, () => {});
  const rateLimiter = new LoginRateLimiter(nowFn);
  const app = await makeApp(workspace, [], {
    mode: "team",
    host: "127.0.0.1",
    authStore,
    settings,
    rateLimiter,
  });
  return { app, workspace, deckId, cfgDir, authStore, settings };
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

describe("team auth, CSRF, rate limiter & RBAC", () => {
  it("enforces setup bootstrap, login, logout, and self-update", async () => {
    const { app } = await makeTeamEnv();

    // Before setup: /api/auth/session reports setupRequired: true; protected routes return 409 AUTH_SETUP_REQUIRED.
    const preSession = await app.request("/api/auth/session", { headers: teamHeaders(null, null) });
    expect(preSession.status).toBe(200);
    expect(await preSession.json()).toEqual({
      mode: "team",
      setupRequired: true,
      user: null,
      csrfToken: null,
    });
    const preWs = await app.request("/api/workspace", { headers: teamHeaders(null, null) });
    expect(preWs.status).toBe(409);
    expect((await preWs.json()).error.code).toBe("AUTH_SETUP_REQUIRED");

    // Login before setup returns 409 AUTH_SETUP_REQUIRED.
    const preLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({ username: "alice", password: "password-1234" }),
    });
    expect(preLogin.status).toBe(409);
    expect((await preLogin.json()).error.code).toBe("AUTH_SETUP_REQUIRED");

    // Setup Admin succeeds once and sets HttpOnly cookie.
    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "alice",
        displayName: "Alice Admin",
        email: "alice@example.com",
        password: "password-1234",
      }),
    });
    expect(setupRes.status).toBe(201);
    expect(setupRes.headers.get("set-cookie")).toContain("HttpOnly");
    expect(setupRes.headers.get("set-cookie")).toContain("SameSite=Lax");
    const adminCookie = extractCookie(setupRes);
    const { user: adminUser, csrfToken } = await setupRes.json();
    expect(adminUser.role).toBe("admin");

    // Second setup attempt returns 409 AUTH_ALREADY_SETUP.
    const secondSetup = await app.request("/api/auth/setup", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "bob",
        displayName: "Bob",
        email: "bob@example.com",
        password: "password-5678",
      }),
    });
    expect(secondSetup.status).toBe(409);
    expect((await secondSetup.json()).error.code).toBe("AUTH_ALREADY_SETUP");

    // index.html in team mode never embeds the solo launch token.
    const html = await (await app.request("/", { headers: teamHeaders(null, null) })).text();
    expect(html).not.toContain(TOKEN_PLACEHOLDER);
    expect(html).toContain('content=""');

    // PATCH /api/auth/me updates profile and revokes other sessions on password change.
    const secondLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({ username: "alice", password: "password-1234" }),
    });
    expect(secondLogin.status).toBe(200);
    const otherCookie = extractCookie(secondLogin);

    const meRes = await app.request("/api/auth/me", {
      method: "PATCH",
      headers: teamHeaders(adminCookie, csrfToken, { "content-type": "application/json" }),
      body: JSON.stringify({
        displayName: "Alice Updated",
        currentPassword: "password-1234",
        newPassword: "new-password-1234",
      }),
    });
    expect(meRes.status).toBe(200);
    expect((await meRes.json()).user.displayName).toBe("Alice Updated");
    // Other session was revoked; current session stays valid.
    expect((await app.request("/api/workspace", { headers: teamHeaders(otherCookie, null) })).status).toBe(
      401,
    );
    expect((await app.request("/api/workspace", { headers: teamHeaders(adminCookie, null) })).status).toBe(
      200,
    );

    // Logout clears session.
    const logoutRes = await app.request("/api/auth/logout", {
      method: "POST",
      headers: teamHeaders(adminCookie, csrfToken),
    });
    expect(logoutRes.status).toBe(204);
    expect((await app.request("/api/workspace", { headers: teamHeaders(adminCookie, null) })).status).toBe(
      401,
    );
  });

  it("enforces CSRF and Origin checks on mutating team requests", async () => {
    const { app, deckId } = await makeTeamEnv();
    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "admin",
        displayName: "Admin",
        email: "admin@example.com",
        password: "password-1234",
      }),
    });
    const cookie = extractCookie(setupRes);
    const { csrfToken } = await setupRes.json();

    // Missing CSRF header -> 403 CSRF_INVALID.
    const noCsrf = await app.request(`/api/decks/${deckId}/preview`, {
      method: "POST",
      headers: teamHeaders(cookie, null, { "content-type": "application/json" }),
      body: JSON.stringify({ slideId: null, draft: null }),
    });
    expect(noCsrf.status).toBe(403);
    expect((await noCsrf.json()).error.code).toBe("CSRF_INVALID");

    // Wrong CSRF header -> 403 CSRF_INVALID.
    const wrongCsrf = await app.request(`/api/decks/${deckId}/preview`, {
      method: "POST",
      headers: teamHeaders(cookie, "wrong-csrf", { "content-type": "application/json" }),
      body: JSON.stringify({ slideId: null, draft: null }),
    });
    expect(wrongCsrf.status).toBe(403);
    expect((await wrongCsrf.json()).error.code).toBe("CSRF_INVALID");

    // Cross-site Origin -> 403 FORBIDDEN_ORIGIN.
    const badOrigin = await app.request(`/api/decks/${deckId}/preview`, {
      method: "POST",
      headers: teamHeaders(cookie, csrfToken, {
        "content-type": "application/json",
        origin: "https://evil.example",
      }),
      body: JSON.stringify({ slideId: null, draft: null }),
    });
    expect(badOrigin.status).toBe(403);
    expect((await badOrigin.json()).error.code).toBe("FORBIDDEN_ORIGIN");

    // Valid CSRF + Origin -> 200.
    const ok = await app.request(`/api/decks/${deckId}/preview`, {
      method: "POST",
      headers: teamHeaders(cookie, csrfToken, {
        "content-type": "application/json",
        origin: `http://127.0.0.1:${PORT}`,
      }),
      body: JSON.stringify({ slideId: null, draft: null }),
    });
    expect(ok.status).toBe(200);
  });

  it("rate-limits repeated failed logins (5/5m per ip+username, 15/5m per ip) with retryAfterSeconds", async () => {
    let now = 1_700_000_000_000;
    const { app } = await makeTeamEnv(() => now);
    await app.request("/api/auth/setup", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "admin",
        displayName: "Admin",
        email: "admin@example.com",
        password: "password-1234",
      }),
    });

    for (let i = 0; i < 5; i += 1) {
      const fail = await app.request("/api/auth/login", {
        method: "POST",
        headers: teamHeaders(null, null, {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.0.2",
        }),
        body: JSON.stringify({ username: "admin", password: "wrong-password" }),
      });
      expect(fail.status).toBe(401);
      expect((await fail.json()).error.code).toBe("AUTH_INVALID_CREDENTIALS");
    }

    const blocked = await app.request("/api/auth/login", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json", "x-forwarded-for": "10.0.0.2" }),
      body: JSON.stringify({ username: "admin", password: "password-1234" }),
    });
    expect(blocked.status).toBe(429);
    const body = await blocked.json();
    expect(body.error.code).toBe("AUTH_RATE_LIMITED");
    expect(body.error.details.retryAfterSeconds).toBe(300);

    // Different username from same IP hits the 15/5m IP cap.
    for (let i = 0; i < 10; i += 1) {
      const fail = await app.request("/api/auth/login", {
        method: "POST",
        headers: teamHeaders(null, null, {
          "content-type": "application/json",
          "x-forwarded-for": "10.0.0.2",
        }),
        body: JSON.stringify({ username: `user${i}`, password: "wrong-password" }),
      });
      expect(fail.status).toBe(401);
    }
    const ipBlocked = await app.request("/api/auth/login", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json", "x-forwarded-for": "10.0.0.2" }),
      body: JSON.stringify({ username: "freshuser", password: "wrong-password" }),
    });
    expect(ipBlocked.status).toBe(429);

    // After 5 minutes, window expires and login succeeds.
    now += 5 * 60 * 1000 + 1;
    const recovered = await app.request("/api/auth/login", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json", "x-forwarded-for": "10.0.0.2" }),
      body: JSON.stringify({ username: "admin", password: "password-1234" }),
    });
    expect(recovered.status).toBe(200);
  });

  it("enforces the full Security permissions matrix across solo, admin, member, and anonymous, and revokes disabled members immediately", async () => {
    const team = await makeTeamEnv();
    const soloWs = await tempDir("solo-ws-");
    await write(soloWs, Object.fromEntries(Object.entries(FOLDER_DECK).map(([k, v]) => [`talk/${k}`, v])));
    const soloApp = await makeApp(soloWs, []);

    // Setup team admin & member + configure LLM & provider as admin.
    const adminSetup = await team.app.request("/api/auth/setup", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "admin",
        displayName: "Admin",
        email: "admin@example.com",
        password: "password-1234",
      }),
    });
    const adminCookie = extractCookie(adminSetup);
    const adminCsrf = (await adminSetup.json()).csrfToken as string;

    const createMember = await team.app.request("/api/team/users", {
      method: "POST",
      headers: teamHeaders(adminCookie, adminCsrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "member",
        displayName: "Member",
        email: "member@example.com",
        role: "member",
        password: "member-password",
      }),
    });
    expect(createMember.status).toBe(201);
    const memberId = (await createMember.json()).user.id as string;

    await team.app.request("/api/providers", {
      method: "POST",
      headers: teamHeaders(adminCookie, adminCsrf, { "content-type": "application/json" }),
      body: JSON.stringify({ kind: "anthropic", label: "Claude", apiKey: "sk-ant-secret-key" }),
    });
    await team.app.request("/api/settings", {
      method: "PUT",
      headers: teamHeaders(adminCookie, adminCsrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        llm: {
          baseUrl: "http://127.0.0.1:11434/v1",
          model: "qwen3:8b",
          apiKey: "local-secret",
          taskModels: { generate: { provider: "claude", model: "claude-sonnet-4-5" } },
        },
      }),
    });

    const memberLogin = await team.app.request("/api/auth/login", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({ username: "member", password: "member-password" }),
    });
    expect(memberLogin.status).toBe(200);
    const memberCookie = extractCookie(memberLogin);
    const memberCsrf = (await memberLogin.json()).csrfToken as string;

    // Member GET /api/settings is redacted (no baseUrls or apiKeyHints).
    const memberSettingsRes = await team.app.request("/api/settings", {
      headers: teamHeaders(memberCookie, null),
    });
    expect(memberSettingsRes.status).toBe(200);
    const memberSettings = await memberSettingsRes.json();
    expect(memberSettings).toEqual({
      mode: "team",
      aiAvailable: true,
      tasks: {
        rewrite: { configured: true, label: "Local", model: "qwen3:8b", paid: false },
        generate: { configured: true, label: "Claude", model: "claude-sonnet-4-5", paid: true },
        draft: { configured: true, label: "Local", model: "qwen3:8b", paid: false },
        chat: { configured: true, label: "Local", model: "qwen3:8b", paid: false },
      },
    });
    expect(JSON.stringify(memberSettings)).not.toContain("11434");
    expect(JSON.stringify(memberSettings)).not.toContain("sk-ant");

    // Table-driven permissions matrix check.
    type Role = "solo" | "admin" | "member" | "anonymous";
    const matrix: Array<{
      name: string;
      method: string;
      path: string;
      body?: unknown;
      expected: Record<Role, number>;
    }> = [
      {
        name: "GET /api/auth/session",
        method: "GET",
        path: "/api/auth/session",
        expected: { solo: 200, admin: 200, member: 200, anonymous: 200 },
      },
      {
        name: "GET /api/team/users",
        method: "GET",
        path: "/api/team/users",
        expected: { solo: 404, admin: 200, member: 403, anonymous: 401 },
      },
      {
        name: "POST /api/team/users",
        method: "POST",
        path: "/api/team/users",
        body: {},
        expected: { solo: 404, admin: 422, member: 403, anonymous: 401 },
      },
      {
        name: "PUT /api/settings",
        method: "PUT",
        path: "/api/settings",
        body: { lastWorkspace: null },
        expected: { solo: 200, admin: 200, member: 403, anonymous: 401 },
      },
      {
        name: "POST /api/providers",
        method: "POST",
        path: "/api/providers",
        body: {},
        expected: { solo: 422, admin: 422, member: 403, anonymous: 401 },
      },
      {
        name: "POST /api/llm/models",
        method: "POST",
        path: "/api/llm/models",
        body: {},
        expected: { solo: 422, admin: 422, member: 403, anonymous: 401 },
      },
      {
        name: "GET /api/settings",
        method: "GET",
        path: "/api/settings",
        expected: { solo: 200, admin: 200, member: 200, anonymous: 401 },
      },
      {
        name: "GET /api/usage",
        method: "GET",
        path: "/api/usage",
        expected: { solo: 200, admin: 200, member: 200, anonymous: 401 },
      },
      {
        name: "GET /api/workspace",
        method: "GET",
        path: "/api/workspace",
        expected: { solo: 200, admin: 200, member: 200, anonymous: 401 },
      },
      {
        name: "GET /api/decks/:id/files/*",
        method: "GET",
        path: `/api/decks/${team.deckId}/files/assets/logo.svg`,
        expected: { solo: 200, admin: 200, member: 200, anonymous: 401 },
      },
      {
        name: "GET /api/decks/:id/cover-preview",
        method: "GET",
        path: `/api/decks/${team.deckId}/cover-preview`,
        expected: { solo: 200, admin: 200, member: 200, anonymous: 401 },
      },
      {
        name: "POST /api/decks/:id/preview",
        method: "POST",
        path: `/api/decks/${team.deckId}/preview`,
        body: { slideId: null, draft: null },
        expected: { solo: 200, admin: 200, member: 200, anonymous: 401 },
      },
      {
        name: "GET /api/decks/:id/versions",
        method: "GET",
        path: `/api/decks/${team.deckId}/versions`,
        expected: { solo: 200, admin: 200, member: 200, anonymous: 401 },
      },
    ];

    for (const row of matrix) {
      const jsonHeader: Record<string, string> =
        row.body !== undefined ? { "content-type": "application/json" } : {};
      const bodyInit = row.body !== undefined ? { body: JSON.stringify(row.body) } : {};

      const soloRes = await soloApp.request(row.path, {
        method: row.method,
        headers: headers(jsonHeader),
        ...bodyInit,
      });
      expect(soloRes.status, `solo ${row.name}`).toBe(row.expected.solo);

      const adminRes = await team.app.request(row.path, {
        method: row.method,
        headers: teamHeaders(adminCookie, adminCsrf, jsonHeader),
        ...bodyInit,
      });
      expect(adminRes.status, `admin ${row.name}`).toBe(row.expected.admin);

      const memberRes = await team.app.request(row.path, {
        method: row.method,
        headers: teamHeaders(memberCookie, memberCsrf, jsonHeader),
        ...bodyInit,
      });
      expect(memberRes.status, `member ${row.name}`).toBe(row.expected.member);

      const anonRes = await team.app.request(row.path, {
        method: row.method,
        headers: teamHeaders(null, null, jsonHeader),
        ...bodyInit,
      });
      expect(anonRes.status, `anon ${row.name}`).toBe(row.expected.anonymous);
    }

    // Admin disables Member -> Member's very next API call returns 401 AUTH_REQUIRED immediately.
    const disableRes = await team.app.request(`/api/team/users/${memberId}`, {
      method: "PATCH",
      headers: teamHeaders(adminCookie, adminCsrf, { "content-type": "application/json" }),
      body: JSON.stringify({ disabled: true }),
    });
    expect(disableRes.status).toBe(200);

    const revoked = await team.app.request("/api/workspace", {
      headers: teamHeaders(memberCookie, null),
    });
    expect(revoked.status).toBe(401);
    expect((await revoked.json()).error.code).toBe("AUTH_REQUIRED");

    // Solo mode never creates auth.json.
    await expect(fs.stat(path.join(soloWs, "auth.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

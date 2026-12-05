import { describe, expect, it } from "vitest";
import { LoginRateLimiter } from "../src/server/auth/rate-limit.js";
import { AuthStore } from "../src/server/auth/store.js";
import { SettingsStore } from "../src/server/settings.js";
import { CSRF_HEADER, SESSION_COOKIE } from "../src/shared/api.js";
import { FOLDER_DECK, PORT, headers, makeApp, tempDir, write } from "./helpers.js";

function extractCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  if (!match) throw new Error(`Missing ${SESSION_COOKIE} in ${setCookie}`);
  return match[1]!;
}

async function makeTeamEnv() {
  const workspace = await tempDir("viewer-ws-");
  await write(workspace, Object.fromEntries(Object.entries(FOLDER_DECK).map(([k, v]) => [`deck-a/${k}`, v])));
  await write(workspace, Object.fromEntries(Object.entries(FOLDER_DECK).map(([k, v]) => [`deck-b/${k}`, v])));
  const deckAId = Buffer.from("deck-a").toString("base64url");
  const deckBId = Buffer.from("deck-b").toString("base64url");
  const cfgDir = await tempDir("viewer-cfg-");
  const authStore = await AuthStore.open(cfgDir);
  const settings = await SettingsStore.open(cfgDir, () => {});
  const rateLimiter = new LoginRateLimiter();
  const app = await makeApp(workspace, [], {
    mode: "team",
    host: "127.0.0.1",
    authStore,
    settings,
    rateLimiter,
  });
  return { app, workspace, deckAId, deckBId, cfgDir, authStore };
}

function teamHeaders(
  cookie: string | null,
  csrf: string | null,
  extra: Record<string, string | null> = {},
): Headers {
  const h = new Headers({
    host: `127.0.0.1:${PORT}`,
    origin: `http://127.0.0.1:${PORT}`,
  });
  if (cookie) h.set("cookie", `${SESSION_COOKIE}=${cookie}`);
  if (csrf) h.set(CSRF_HEADER, csrf);
  for (const [k, v] of Object.entries(extra)) {
    if (v == null) h.delete(k);
    else h.set(k, v);
  }
  return h;
}

describe("US-36: viewer role and per-deck ACLs", () => {
  it("persists viewer role and deckAccess rules in AuthStore across reloads", async () => {
    const cfgDir = await tempDir("viewer-store-");
    const store1 = await AuthStore.open(cfgDir);
    const admin = await store1.setupAdmin({
      username: "admin",
      displayName: "Admin",
      email: "admin@team.local",
      password: "password-1234",
    });
    const viewer = await store1.createUser({
      username: "viewer",
      displayName: "Viewer",
      email: "viewer@team.local",
      role: "viewer",
      password: "password-1234",
    });
    const member = await store1.createUser({
      username: "member",
      displayName: "Member",
      email: "member@team.local",
      role: "member",
      password: "password-1234",
    });

    await store1.setDeckAccess("deck-1", { mode: "allowlist", userIds: [viewer.id, viewer.id] });

    const store2 = await AuthStore.open(cfgDir);
    expect(store2.getDeckAccess("deck-1")).toEqual({ mode: "allowlist", userIds: [viewer.id] });
    expect(store2.getDeckAccess("deck-2")).toEqual({ mode: "all" });
    expect(store2.canAccessDeck(admin.user, "deck-1")).toBe(true);
    expect(store2.canAccessDeck(viewer, "deck-1")).toBe(true);
    expect(store2.canAccessDeck(member, "deck-1")).toBe(false);
    expect(store2.canAccessDeck(member, "deck-2")).toBe(true);

    await store2.setDeckAccess("deck-1", { mode: "all" });
    expect(store2.canAccessDeck(member, "deck-1")).toBe(true);
  });

  it("allows viewer read/present/export on permitted decks and blocks all mutating/AI/git/settings/kit-write routes with 403", async () => {
    const { app, deckAId } = await makeTeamEnv();

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "admin",
        displayName: "Ada Admin",
        email: "ada@team.local",
        password: "password-1234",
      }),
    });
    const adminCookie = extractCookie(setupRes);
    const { csrfToken: adminCsrf } = (await setupRes.json()) as { csrfToken: string };

    const createViewerRes = await app.request("/api/team/users", {
      method: "POST",
      headers: teamHeaders(adminCookie, adminCsrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "stakeholder",
        displayName: "Sam Stakeholder",
        email: "sam@team.local",
        role: "viewer",
        password: "viewer-pass-123",
      }),
    });
    expect(createViewerRes.status).toBe(201);

    const loginRes = await app.request("/api/auth/login", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({ username: "stakeholder", password: "viewer-pass-123" }),
    });
    expect(loginRes.status).toBe(200);
    const viewerCookie = extractCookie(loginRes);
    const { csrfToken: viewerCsrf } = (await loginRes.json()) as { csrfToken: string };

    // Allowed read, present, and export routes.
    expect((await app.request("/api/workspace", { headers: teamHeaders(viewerCookie, null) })).status).toBe(
      200,
    );
    const deckRes = await app.request(`/api/decks/${deckAId}`, { headers: teamHeaders(viewerCookie, null) });
    expect(deckRes.status).toBe(200);
    const deckDetail = (await deckRes.json()) as {
      slides: { id: string; file: string; draft: unknown }[];
      hashes: Record<string, string>;
    };
    const slide = deckDetail.slides[0]!;
    const slideHash = deckDetail.hashes[slide.file]!;

    expect(
      (await app.request(`/api/decks/${deckAId}/cover-preview`, { headers: teamHeaders(viewerCookie, null) }))
        .status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/decks/${deckAId}/files/presentation.yml`, {
          headers: teamHeaders(viewerCookie, null),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/decks/${deckAId}/slides/${encodeURIComponent(slide.id)}/preview`, {
          headers: teamHeaders(viewerCookie, null),
        })
      ).status,
    ).toBe(200);
    expect(
      (await app.request(`/present/${deckAId}/`, { headers: teamHeaders(viewerCookie, null) })).status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/decks/${deckAId}/present`, {
          method: "POST",
          headers: teamHeaders(viewerCookie, viewerCsrf, { "content-type": "application/json" }),
          body: JSON.stringify({ slideIndex: 0 }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await app.request(`/api/decks/${deckAId}/exports`, { headers: teamHeaders(viewerCookie, null) }))
        .status,
    ).toBe(200);

    // Blocked mutating, AI, git, settings, and kit-write routes -> 403 FORBIDDEN.
    const blocked: Array<[string, string, unknown?]> = [
      [
        "PATCH",
        `/api/decks/${deckAId}`,
        { baseHash: deckDetail.hashes["presentation.yml"], title: "Hacked" },
      ],
      [
        "POST",
        `/api/decks/${deckAId}/slides`,
        { baseHash: deckDetail.hashes["presentation.yml"], afterSlideId: null },
      ],
      ["DELETE", `/api/decks/${deckAId}/slides/${encodeURIComponent(slide.id)}?baseHash=${slideHash}`],
      [
        "PUT",
        `/api/decks/${deckAId}/slides/${encodeURIComponent(slide.id)}`,
        { baseHash: slideHash, draft: slide.draft },
      ],
      [
        "PUT",
        `/api/decks/${deckAId}/order`,
        { baseHash: deckDetail.hashes["presentation.yml"], slideIds: [slide.id] },
      ],
      ["POST", "/api/decks", { name: "new-deck", title: "New" }],
      ["POST", `/api/decks/${deckAId}/duplicate`, { name: "copy-deck", title: "Copy" }],
      ["GET", `/api/decks/${deckAId}/history`],
      ["POST", `/api/decks/${deckAId}/undo`],
      ["POST", `/api/decks/${deckAId}/redo`],
      ["GET", `/api/decks/${deckAId}/versions`],
      ["POST", `/api/decks/${deckAId}/versions`, { note: "save" }],
      ["POST", "/api/git/init", { deckId: deckAId, at: "deck" }],
      ["POST", `/api/decks/${deckAId}/discard`, { expectHead: "HEAD" }],
      ["GET", `/api/decks/${deckAId}/compare?from=HEAD&to=now`],
      ["DELETE", `/api/decks/${deckAId}/assets/img.png`],
      [
        "POST",
        "/api/ai/rewrite",
        { deckId: deckAId, slideId: slide.id, baseHash: slideHash, instruction: "shorter" },
      ],
      ["POST", "/api/ai/generate-deck", { name: "gen", title: "Gen", prompt: "hi" }],
      ["POST", "/api/ai/draft-kit", { kind: "theme", name: "t", prompt: "hi" }],
      ["POST", "/api/ai/chat", { deckId: deckAId, message: "hi" }],
      ["POST", "/api/proposals/fake/apply", { opIds: [] }],
      ["DELETE", "/api/proposals/fake"],
      ["GET", "/api/settings"],
      ["PUT", "/api/settings", { llm: null }],
      ["GET", "/api/usage"],
      ["POST", "/api/kits/themes", { name: "t", content: "" }],
      ["PUT", "/api/kits/themes/custom", { content: "" }],
      ["POST", "/api/kits/themes/custom/copy", { toName: "t2" }],
      ["POST", "/api/kits/group/g/copy", { toName: "g2" }],
      ["POST", "/api/kits/group/g/rename", { toName: "g2" }],
      ["GET", "/api/kits/library/themes/t/versions"],
      ["POST", "/api/kits/library/themes/t/versions", { note: "v1" }],
      ["POST", "/api/kits/library/themes/t/undo"],
      ["GET", "/api/auth/decks/access"],
      ["PUT", `/api/auth/decks/${deckAId}/access`, { mode: "all" }],
    ];

    for (const [method, url, body] of blocked) {
      const res = await app.request(url, {
        method,
        headers: teamHeaders(
          viewerCookie,
          method === "GET" ? null : viewerCsrf,
          body !== undefined ? { "content-type": "application/json" } : {},
        ),
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      expect(res.status, `${method} ${url}`).toBe(403);
      const json = (await res.json()) as { error: { code: string } };
      expect(json.error.code, `${method} ${url}`).toBe("FORBIDDEN");
    }
  });

  it("filters workspace and blocks non-listed members/viewers with 403 on restricted decks", async () => {
    const { app, deckAId, deckBId } = await makeTeamEnv();

    const setupRes = await app.request("/api/auth/setup", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "admin",
        displayName: "Ada Admin",
        email: "ada@team.local",
        password: "password-1234",
      }),
    });
    const adminCookie = extractCookie(setupRes);
    const { csrfToken: adminCsrf } = (await setupRes.json()) as { csrfToken: string };

    const memberRes = await app.request("/api/team/users", {
      method: "POST",
      headers: teamHeaders(adminCookie, adminCsrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "grace",
        displayName: "Grace Member",
        email: "grace@team.local",
        role: "member",
        password: "member-pass-123",
      }),
    });
    const { user: memberUser } = (await memberRes.json()) as { user: { id: string } };

    const viewerRes = await app.request("/api/team/users", {
      method: "POST",
      headers: teamHeaders(adminCookie, adminCsrf, { "content-type": "application/json" }),
      body: JSON.stringify({
        username: "sam",
        displayName: "Sam Viewer",
        email: "sam@team.local",
        role: "viewer",
        password: "viewer-pass-123",
      }),
    });
    const { user: viewerUser } = (await viewerRes.json()) as { user: { id: string } };

    // Restrict deck-a to viewerUser only.
    const aclRes = await app.request(`/api/auth/decks/${deckAId}/access`, {
      method: "PUT",
      headers: teamHeaders(adminCookie, adminCsrf, { "content-type": "application/json" }),
      body: JSON.stringify({ mode: "allowlist", userIds: [viewerUser.id] }),
    });
    expect(aclRes.status).toBe(200);
    expect(await aclRes.json()).toEqual({
      deckId: deckAId,
      rule: { mode: "allowlist", userIds: [viewerUser.id] },
    });

    // Sign in as non-listed member.
    const memberLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({ username: "grace", password: "member-pass-123" }),
    });
    const memberCookie = extractCookie(memberLogin);
    const { csrfToken: memberCsrf } = (await memberLogin.json()) as { csrfToken: string };

    // Member cannot update ACLs.
    expect(
      (
        await app.request(`/api/auth/decks/${deckAId}/access`, {
          method: "PUT",
          headers: teamHeaders(memberCookie, memberCsrf, { "content-type": "application/json" }),
          body: JSON.stringify({ mode: "all" }),
        })
      ).status,
    ).toBe(403);

    // Workspace hides deck-a from non-listed member, keeps deck-b.
    const memberWs = (await (
      await app.request("/api/workspace", { headers: teamHeaders(memberCookie, null) })
    ).json()) as { decks: { id: string }[] };
    expect(memberWs.decks.map((d) => d.id)).toEqual([deckBId]);

    // Direct access to deck-a returns 403 FORBIDDEN for non-listed member.
    for (const url of [
      `/api/decks/${deckAId}`,
      `/api/decks/${deckAId}/cover-preview`,
      `/api/decks/${deckAId}/files/presentation.yml`,
      `/present/${deckAId}/`,
      `/api/decks/${deckAId}/exports`,
    ]) {
      const res = await app.request(url, { headers: teamHeaders(memberCookie, null) });
      expect(res.status, `GET ${url}`).toBe(403);
    }

    // Listed viewer sees both deck-a and deck-b and can open /present/:deckAId/.
    const viewerLogin = await app.request("/api/auth/login", {
      method: "POST",
      headers: teamHeaders(null, null, { "content-type": "application/json" }),
      body: JSON.stringify({ username: "sam", password: "viewer-pass-123" }),
    });
    const viewerCookie = extractCookie(viewerLogin);
    const viewerWs = (await (
      await app.request("/api/workspace", { headers: teamHeaders(viewerCookie, null) })
    ).json()) as { decks: { id: string }[] };
    expect(viewerWs.decks.map((d) => d.id).sort()).toEqual([deckAId, deckBId].sort());
    expect(
      (await app.request(`/present/${deckAId}/`, { headers: teamHeaders(viewerCookie, null) })).status,
    ).toBe(200);

    // Admin still sees both decks even though not in allowlist.
    const adminWs = (await (
      await app.request("/api/workspace", { headers: teamHeaders(adminCookie, null) })
    ).json()) as { decks: { id: string }[] };
    expect(adminWs.decks.map((d) => d.id).sort()).toEqual([deckAId, deckBId].sort());
    expect(memberUser.id).toBeTruthy();
  });

  it("keeps solo mode completely free of ACL checks and returns 404 on team ACL routes", async () => {
    const workspace = await tempDir("solo-ws-");
    await write(workspace, Object.fromEntries(Object.entries(FOLDER_DECK).map(([k, v]) => [`talk/${k}`, v])));
    const deckId = Buffer.from("talk").toString("base64url");
    const app = await makeApp(workspace);

    expect((await app.request("/api/workspace", { headers: headers() })).status).toBe(200);
    expect((await app.request(`/api/decks/${deckId}`, { headers: headers() })).status).toBe(200);
    expect((await app.request("/api/settings", { headers: headers() })).status).toBe(200);
    expect((await app.request(`/present/${deckId}/`, { headers: headers() })).status).toBe(200);
    expect((await app.request("/api/auth/decks/access", { headers: headers() })).status).toBe(404);
  });
});

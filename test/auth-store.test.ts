import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyDummyPassword, verifyPassword } from "../src/server/auth/password.js";
import {
  AuthStore,
  AuthStoreCorruptError,
  MAX_SESSIONS_PER_USER,
  SESSION_SLIDE_INTERVAL_MS,
  SESSION_TTL_MS,
} from "../src/server/auth/store.js";
import { StudioError } from "../src/server/errors.js";
import { tempDir } from "./helpers.js";

const posix = process.platform !== "win32";

describe("scrypt password hashing", () => {
  it("hashes with scrypt-v1 and verifies in constant time", async () => {
    const hashed = await hashPassword("correct-horse-battery");
    expect(hashed).toMatchObject({ alg: "scrypt-v1", N: 16384, r: 8, p: 1 });
    expect(Buffer.from(hashed.salt, "base64")).toHaveLength(16);
    expect(Buffer.from(hashed.hash, "base64")).toHaveLength(64);
    expect(await verifyPassword("correct-horse-battery", hashed)).toBe(true);
    expect(await verifyPassword("wrong-password", hashed)).toBe(false);
    await expect(verifyDummyPassword("any-password")).resolves.toBeUndefined();
  });
});

describe("AuthStore", () => {
  it("does not create auth.json on open, writes atomically with 0600 on setup, and stores only SHA-256 session tokens", async () => {
    const dir = path.join(await tempDir(), "cfg");
    const store = await AuthStore.open(dir);
    expect(store.isSetupRequired()).toBe(true);
    await expect(fs.stat(store.file)).rejects.toMatchObject({ code: "ENOENT" });

    const { user, sessionToken, csrfToken } = await store.setupAdmin({
      username: "Alice",
      displayName: "Alice Admin",
      email: "alice@example.com",
      password: "password-1234",
    });
    expect(user.username).toBe("alice");
    expect(user.role).toBe("admin");
    expect(csrfToken).toBeTruthy();

    if (posix) {
      expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
      expect((await fs.stat(store.file)).mode & 0o777).toBe(0o600);
    }

    const rawDisk = await fs.readFile(store.file, "utf8");
    expect(rawDisk).not.toContain("password-1234");
    expect(rawDisk).not.toContain(sessionToken);
    const parsed = JSON.parse(rawDisk) as { sessions: Array<{ tokenSha256: string }> };
    expect(parsed.sessions[0]!.tokenSha256).toBe(
      crypto.createHash("sha256").update(sessionToken, "utf8").digest("hex"),
    );
  });

  it("handles concurrent first-run setup race so only one succeeds and the second gets AUTH_ALREADY_SETUP", async () => {
    const dir = await tempDir();
    const store = await AuthStore.open(dir);
    const [first, second] = await Promise.allSettled([
      store.setupAdmin({
        username: "admin1",
        displayName: "Admin 1",
        email: "a1@example.com",
        password: "password-1234",
      }),
      store.setupAdmin({
        username: "admin2",
        displayName: "Admin 2",
        email: "a2@example.com",
        password: "password-5678",
      }),
    ]);
    const fulfilled = [first, second].filter((r) => r.status === "fulfilled");
    const rejected = [first, second].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: "AUTH_ALREADY_SETUP",
    });
  });

  it("refuses corrupt or unsupported auth.json", async () => {
    const dir = await tempDir();
    await fs.writeFile(path.join(dir, "auth.json"), "{broken");
    await expect(AuthStore.open(dir)).rejects.toBeInstanceOf(AuthStoreCorruptError);

    await fs.writeFile(path.join(dir, "auth.json"), JSON.stringify({ version: 2, users: [], sessions: [] }));
    await expect(AuthStore.open(dir)).rejects.toBeInstanceOf(AuthStoreCorruptError);
  });

  it("prunes expired sessions, slides TTL after 1h, and caps at 20 sessions per user", async () => {
    let now = 1_700_000_000_000;
    const dir = await tempDir();
    const store = await AuthStore.open(dir, { now: () => now });
    await store.setupAdmin({
      username: "admin",
      displayName: "Admin",
      email: "admin@example.com",
      password: "password-1234",
    });

    const tokens: string[] = [];
    for (let i = 0; i < MAX_SESSIONS_PER_USER + 2; i += 1) {
      now += 1000;
      const res = await store.login("admin", "password-1234");
      tokens.push(res.sessionToken);
    }

    // Oldest sessions were evicted.
    expect(await store.authenticate(tokens[0])).toBeNull();
    expect(await store.authenticate(tokens[1])).toBeNull();
    const latest = tokens[tokens.length - 1]!;
    const active = await store.authenticate(latest);
    expect(active).not.toBeNull();
    const initialExpiry = Date.parse(active!.session.expiresAt);

    // Before 1h, sliding TTL does not extend.
    now += SESSION_SLIDE_INTERVAL_MS - 10_000;
    const same = await store.authenticate(latest);
    expect(Date.parse(same!.session.expiresAt)).toBe(initialExpiry);

    // After >= 1h, sliding TTL extends by 7 days.
    now += 20_000;
    const slid = await store.authenticate(latest);
    expect(Date.parse(slid!.session.expiresAt)).toBe(now + SESSION_TTL_MS);

    // Past 7 days, session is expired and pruned on open.
    now += SESSION_TTL_MS + 1000;
    expect(await store.authenticate(latest)).toBeNull();
    const reopened = await AuthStore.open(dir, { now: () => now });
    const raw = JSON.parse(await fs.readFile(reopened.file, "utf8")) as { sessions: unknown[] };
    expect(raw.sessions).toHaveLength(0);
  });

  it("revokes all sessions when disabling a user or resetting their password, and enforces LAST_ADMIN", async () => {
    const dir = await tempDir();
    const store = await AuthStore.open(dir);
    const adminSetup = await store.setupAdmin({
      username: "admin",
      displayName: "Admin",
      email: "admin@example.com",
      password: "password-1234",
    });

    // Cannot disable or demote the last active Admin.
    await expect(store.updateUser(adminSetup.user.id, { disabled: true })).rejects.toMatchObject({
      status: 409,
      code: "LAST_ADMIN",
    });
    await expect(store.updateUser(adminSetup.user.id, { role: "member" })).rejects.toMatchObject({
      status: 409,
      code: "LAST_ADMIN",
    });

    const member = await store.createUser({
      username: "member",
      displayName: "Member",
      email: "member@example.com",
      role: "member",
      password: "member-password",
    });
    const memberLogin = await store.login("member", "member-password");
    expect(await store.authenticate(memberLogin.sessionToken)).not.toBeNull();

    // Disabling immediately deletes active sessions.
    await store.updateUser(member.id, { disabled: true });
    expect(await store.authenticate(memberLogin.sessionToken)).toBeNull();
    await expect(store.login("member", "member-password")).rejects.toBeInstanceOf(StudioError);

    // Re-enable and reset password revokes sessions.
    await store.updateUser(member.id, { disabled: false });
    const secondLogin = await store.login("member", "member-password");
    expect(await store.authenticate(secondLogin.sessionToken)).not.toBeNull();
    await store.updateUser(member.id, { newPassword: "new-password-123" });
    expect(await store.authenticate(secondLogin.sessionToken)).toBeNull();
  });
});

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  DeckAccessRuleSchema,
  DisplayNameSchema,
  TeamEmailSchema,
  UserRoleSchema,
  UsernameSchema,
  type DeckAccessRule,
  type TeamUserView,
  type UserRole,
} from "../../shared/api.js";
import { StudioError } from "../errors.js";
import { hashPassword, verifyDummyPassword, verifyPassword, type PasswordHash } from "./password.js";

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_SLIDE_INTERVAL_MS = 60 * 60 * 1000;
export const MAX_SESSIONS_PER_USER = 20;

const PasswordHashSchema = z.object({
  alg: z.literal("scrypt-v1"),
  N: z.literal(16384),
  r: z.literal(8),
  p: z.literal(1),
  salt: z.string().min(1),
  hash: z.string().min(1),
});

const TeamUserSchema = z.object({
  id: z.string().min(1),
  username: UsernameSchema,
  displayName: DisplayNameSchema,
  email: TeamEmailSchema,
  role: UserRoleSchema,
  disabled: z.boolean(),
  password: PasswordHashSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const AuthSessionSchema = z.object({
  id: z.string().min(1),
  userId: z.string().min(1),
  tokenSha256: z.string().regex(/^[0-9a-f]{64}$/),
  csrfToken: z.string().min(1),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  expiresAt: z.string(),
});

const AuthDataSchema = z.object({
  version: z.literal(1),
  users: z.array(TeamUserSchema),
  sessions: z.array(AuthSessionSchema),
  deckAccess: z.record(z.string(), DeckAccessRuleSchema).optional().default({}),
});

export interface TeamUser {
  id: string;
  username: string;
  displayName: string;
  email: string;
  role: UserRole;
  disabled: boolean;
  password: PasswordHash;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSession {
  id: string;
  userId: string;
  tokenSha256: string;
  csrfToken: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
}

interface AuthData {
  version: 1;
  users: TeamUser[];
  sessions: AuthSession[];
  deckAccess: Record<string, DeckAccessRule>;
}

export class AuthStoreCorruptError extends Error {
  constructor(
    readonly file: string,
    reason: string,
  ) {
    super(`Auth store ${file} is corrupt or unsupported (${reason}). Refusing to start.`);
  }
}

export function toUserView(user: TeamUser): TeamUserView {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    email: user.email,
    role: user.role,
    disabled: user.disabled,
    createdAt: user.createdAt,
  };
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function randomHex16(): string {
  return crypto.randomBytes(8).toString("hex");
}

function randomToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export interface AuthStoreOptions {
  now?: () => number;
}

/**
 * Persists team users and SHA-256-hashed sessions in `<configDir>/auth.json` (`0600`).
 * Never created or read in solo mode.
 */
export class AuthStore {
  private data: AuthData = { version: 1, users: [], sessions: [], deckAccess: {} };
  private queue: Promise<void> = Promise.resolve();
  private readonly now: () => number;
  readonly file: string;

  private constructor(
    readonly dir: string,
    opts: AuthStoreOptions = {},
  ) {
    this.file = path.join(dir, "auth.json");
    this.now = opts.now ?? (() => Date.now());
  }

  static async open(dir: string, opts: AuthStoreOptions = {}): Promise<AuthStore> {
    const store = new AuthStore(dir, opts);
    await store.load();
    return store;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private async load(): Promise<void> {
    let text: string;
    try {
      text = await fs.readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new AuthStoreCorruptError(this.file, "invalid JSON");
    }
    const result = AuthDataSchema.safeParse(parsed);
    if (!result.success) {
      throw new AuthStoreCorruptError(this.file, "invalid schema or version");
    }
    this.data = result.data;
    if (this.pruneExpired(this.now())) {
      await this.writeFile();
    }
  }

  private pruneExpired(nowMs: number): boolean {
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => Date.parse(s.expiresAt) > nowMs);
    return this.data.sessions.length !== before;
  }

  private async writeFile(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await fs.chmod(this.dir, 0o700).catch(() => {});
    const temp = path.join(this.dir, `auth.json.tmp-${crypto.randomBytes(4).toString("hex")}`);
    const handle = await fs.open(temp, "w", 0o600);
    try {
      await handle.writeFile(JSON.stringify(this.data, null, 2) + "\n", "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.chmod(temp, 0o600).catch(() => {});
    await fs.rename(temp, this.file);
  }

  private createSessionFor(userId: string, nowMs: number): { sessionToken: string; csrfToken: string } {
    this.pruneExpired(nowMs);
    const userSessions = this.data.sessions
      .filter((s) => s.userId === userId)
      .sort((a, b) => Date.parse(a.lastSeenAt) - Date.parse(b.lastSeenAt));
    if (userSessions.length >= MAX_SESSIONS_PER_USER) {
      const toDrop = new Set(
        userSessions.slice(0, userSessions.length - MAX_SESSIONS_PER_USER + 1).map((s) => s.id),
      );
      this.data.sessions = this.data.sessions.filter((s) => !toDrop.has(s.id));
    }

    const sessionToken = randomToken();
    const csrfToken = randomToken();
    const isoNow = new Date(nowMs).toISOString();
    const session: AuthSession = {
      id: randomHex16(),
      userId,
      tokenSha256: sha256Hex(sessionToken),
      csrfToken,
      createdAt: isoNow,
      lastSeenAt: isoNow,
      expiresAt: new Date(nowMs + SESSION_TTL_MS).toISOString(),
    };
    this.data.sessions.push(session);
    return { sessionToken, csrfToken };
  }

  isSetupRequired(): boolean {
    return this.data.users.length === 0;
  }

  listUsers(): TeamUserView[] {
    return this.data.users.map(toUserView);
  }

  getDeckAccess(deckId: string): DeckAccessRule {
    return this.data.deckAccess[deckId] ?? { mode: "all" };
  }

  listDeckAccess(): Record<string, DeckAccessRule> {
    const out: Record<string, DeckAccessRule> = {};
    for (const [deckId, rule] of Object.entries(this.data.deckAccess)) {
      out[deckId] =
        rule.mode === "allowlist" ? { mode: "allowlist", userIds: [...rule.userIds] } : { mode: "all" };
    }
    return out;
  }

  canAccessDeck(user: Pick<TeamUserView, "id" | "role">, deckId: string): boolean {
    if (user.role === "admin") return true;
    const rule = this.data.deckAccess[deckId];
    if (!rule || rule.mode === "all") return true;
    return rule.userIds.includes(user.id);
  }

  async setDeckAccess(deckId: string, rule: DeckAccessRule): Promise<DeckAccessRule> {
    return this.enqueue(async () => {
      if (rule.mode === "all") {
        delete this.data.deckAccess[deckId];
      } else {
        this.data.deckAccess[deckId] = {
          mode: "allowlist",
          userIds: [...new Set(rule.userIds)],
        };
      }
      await this.writeFile();
      return this.getDeckAccess(deckId);
    });
  }

  async setupAdmin(input: {
    username: string;
    displayName: string;
    email: string;
    password: string;
  }): Promise<{ user: TeamUserView; sessionToken: string; csrfToken: string }> {
    return this.enqueue(async () => {
      if (this.data.users.length > 0) {
        throw new StudioError(409, "AUTH_ALREADY_SETUP", "Admin account is already set up.");
      }
      const nowMs = this.now();
      const isoNow = new Date(nowMs).toISOString();
      const user: TeamUser = {
        id: randomHex16(),
        username: input.username.trim().toLowerCase(),
        displayName: input.displayName.trim(),
        email: input.email.trim(),
        role: "admin",
        disabled: false,
        password: await hashPassword(input.password),
        createdAt: isoNow,
        updatedAt: isoNow,
      };
      this.data.users.push(user);
      const tokens = this.createSessionFor(user.id, nowMs);
      await this.writeFile();
      return { user: toUserView(user), ...tokens };
    });
  }

  async login(
    username: string,
    password: string,
  ): Promise<{ user: TeamUserView; sessionToken: string; csrfToken: string }> {
    return this.enqueue(async () => {
      if (this.data.users.length === 0) {
        throw new StudioError(409, "AUTH_SETUP_REQUIRED", "Create an Admin account first.");
      }
      const norm = username.trim().toLowerCase();
      const user = this.data.users.find((u) => u.username === norm);
      if (!user) {
        await verifyDummyPassword(password);
        throw new StudioError(401, "AUTH_INVALID_CREDENTIALS", "Incorrect username or password.");
      }
      const ok = await verifyPassword(password, user.password);
      if (!ok) {
        throw new StudioError(401, "AUTH_INVALID_CREDENTIALS", "Incorrect username or password.");
      }
      if (user.disabled) {
        throw new StudioError(403, "AUTH_USER_DISABLED", "This account has been disabled — ask an Admin.");
      }
      const nowMs = this.now();
      const tokens = this.createSessionFor(user.id, nowMs);
      await this.writeFile();
      return { user: toUserView(user), ...tokens };
    });
  }

  async authenticate(
    rawToken: string | undefined | null,
  ): Promise<{ user: TeamUserView; session: AuthSession } | null> {
    if (!rawToken) return null;
    return this.enqueue(async () => {
      const digest = sha256Hex(rawToken);
      const idx = this.data.sessions.findIndex((s) => s.tokenSha256 === digest);
      if (idx === -1) return null;
      const session = this.data.sessions[idx]!;
      const nowMs = this.now();
      if (Date.parse(session.expiresAt) <= nowMs) {
        this.data.sessions.splice(idx, 1);
        await this.writeFile();
        return null;
      }
      const user = this.data.users.find((u) => u.id === session.userId);
      if (!user || user.disabled) {
        this.data.sessions = this.data.sessions.filter((s) => s.userId !== session.userId);
        await this.writeFile();
        return null;
      }
      if (nowMs - Date.parse(session.lastSeenAt) >= SESSION_SLIDE_INTERVAL_MS) {
        session.lastSeenAt = new Date(nowMs).toISOString();
        session.expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();
        await this.writeFile();
      }
      return { user: toUserView(user), session: { ...session } };
    });
  }

  async logout(rawToken: string | undefined | null): Promise<void> {
    if (!rawToken) return;
    await this.enqueue(async () => {
      const digest = sha256Hex(rawToken);
      const nowMs = this.now();
      const before = this.data.sessions.length;
      this.data.sessions = this.data.sessions.filter((s) => s.tokenSha256 !== digest);
      const pruned = this.pruneExpired(nowMs);
      if (this.data.sessions.length !== before || pruned) {
        await this.writeFile();
      }
    });
  }

  async createUser(input: {
    username: string;
    displayName: string;
    email: string;
    role: UserRole;
    password: string;
  }): Promise<TeamUserView> {
    return this.enqueue(async () => {
      const norm = input.username.trim().toLowerCase();
      if (this.data.users.some((u) => u.username === norm)) {
        throw new StudioError(409, "USER_EXISTS", "A user with that username already exists.");
      }
      const isoNow = new Date(this.now()).toISOString();
      const user: TeamUser = {
        id: randomHex16(),
        username: norm,
        displayName: input.displayName.trim(),
        email: input.email.trim(),
        role: input.role,
        disabled: false,
        password: await hashPassword(input.password),
        createdAt: isoNow,
        updatedAt: isoNow,
      };
      this.data.users.push(user);
      await this.writeFile();
      return toUserView(user);
    });
  }

  async updateUser(
    userId: string,
    patch: {
      displayName?: string;
      email?: string;
      role?: UserRole;
      disabled?: boolean;
      newPassword?: string;
    },
  ): Promise<TeamUserView> {
    return this.enqueue(async () => {
      const user = this.data.users.find((u) => u.id === userId);
      if (!user) {
        throw new StudioError(404, "USER_NOT_FOUND", "User not found.");
      }
      const nextRole = patch.role ?? user.role;
      const nextDisabled = patch.disabled ?? user.disabled;
      if (user.role === "admin" && !user.disabled && (nextRole !== "admin" || nextDisabled)) {
        const otherActiveAdmins = this.data.users.filter(
          (u) => u.id !== userId && u.role === "admin" && !u.disabled,
        ).length;
        if (otherActiveAdmins === 0) {
          throw new StudioError(409, "LAST_ADMIN", "Studio needs at least one active Admin.");
        }
      }
      if (patch.displayName !== undefined) user.displayName = patch.displayName.trim();
      if (patch.email !== undefined) user.email = patch.email.trim();
      user.role = nextRole;
      user.disabled = nextDisabled;
      if (patch.newPassword !== undefined) {
        user.password = await hashPassword(patch.newPassword);
      }
      if (patch.disabled === true || patch.newPassword !== undefined) {
        this.data.sessions = this.data.sessions.filter((s) => s.userId !== userId);
      }
      user.updatedAt = new Date(this.now()).toISOString();
      await this.writeFile();
      return toUserView(user);
    });
  }

  async updateSelf(
    userId: string,
    patch: {
      displayName?: string;
      email?: string;
      currentPassword?: string;
      newPassword?: string;
    },
    currentSessionId: string,
  ): Promise<TeamUserView> {
    return this.enqueue(async () => {
      const user = this.data.users.find((u) => u.id === userId);
      if (!user) {
        throw new StudioError(404, "USER_NOT_FOUND", "User not found.");
      }
      if (patch.newPassword !== undefined) {
        if (!patch.currentPassword || !(await verifyPassword(patch.currentPassword, user.password))) {
          throw new StudioError(401, "AUTH_INVALID_CREDENTIALS", "Incorrect username or password.");
        }
        user.password = await hashPassword(patch.newPassword);
        this.data.sessions = this.data.sessions.filter(
          (s) => s.userId !== userId || s.id === currentSessionId,
        );
      }
      if (patch.displayName !== undefined) user.displayName = patch.displayName.trim();
      if (patch.email !== undefined) user.email = patch.email.trim();
      user.updatedAt = new Date(this.now()).toISOString();
      await this.writeFile();
      return toUserView(user);
    });
  }
}

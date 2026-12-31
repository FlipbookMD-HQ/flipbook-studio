import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { streamSSE } from "hono/streaming";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { ZodError } from "zod";
import { assetMime } from "@flipbook-md/core";
import {
  type AiTask,
  AddSlideRequestSchema,
  AuthLoginRequestSchema,
  AuthMePatchRequestSchema,
  AuthSetupRequestSchema,
  CreateDeckRequestSchema,
  CreateSongRequestSchema,
  CreateVideoRequestSchema,
  ExportSongRequestSchema,
  ExportVideoRequestSchema,
  SaveSongRequestSchema,
  SaveVideoRequestSchema,
  SendVideoRequestSchema,
  CreateTeamUserRequestSchema,
  CSRF_HEADER,
  DeckAccessRuleSchema,
  PatchDeckRequestSchema,
  ExportRequestSchema,
  CreateKitRequestSchema,
  KitPreviewRequestSchema,
  CopyGroupRequestSchema,
  CopyKitRequestSchema,
  DuplicateDeckRequestSchema,
  LlmModelsRequestSchema,
  LlmTestRequestSchema,
  SESSION_COOKIE,
  SettingsPatchSchema,
  CreateProviderRequestSchema,
  UpdateProviderRequestSchema,
  UpdateTeamUserRequestSchema,
  RewriteRequestSchema,
  GenerateDeckRequestSchema,
  ImportDeckRequestSchema,
  SOURCE_MAX_BYTES,
  DraftKitRequestSchema,
  ChatRequestSchema,
  SaveAsRequestSchema,
  ApplyProposalRequestSchema,
  RenameGroupRequestSchema,
  RestoreKitRequestSchema,
  KitQuerySchema,
  UpdateKitRequestSchema,
  PresentRequestSchema,
  type JobEvent,
  ASSET_MAX_BYTES,
  DeleteAssetQuerySchema,
  DeleteSlideQuerySchema,
  OrderRequestSchema,
  PreviewRequestSchema,
  SaveSlideRequestSchema,
  TOKEN_PLACEHOLDER,
  GitInitRequestSchema,
  SaveVersionRequestSchema,
  VersionsQuerySchema,
  type ApiError,
  type TeamUserView,
} from "../shared/api.js";
import { deckAssets, deleteAsset, uploadAsset } from "./assets.js";
import { StudioError } from "./errors.js";
import { DeckJournal, KitJournal } from "./journal.js";
import { LibraryKitHistoryService, compareLibraryKitVersions } from "./history/kits.js";
import {
  checkApiRequest,
  checkHost,
  checkOriginAndFetchSite,
  isHttpsRequest,
  readCookie,
  tokenMatches,
} from "./guard.js";
import { LoginRateLimiter } from "./auth/rate-limit.js";
import { AuthStore, SESSION_TTL_MS, type AuthSession } from "./auth/store.js";
import { coreExports, exportsInfo, startExport, type ExportServices } from "./exports.js";
import { JobRegistry } from "./jobs.js";
import { SettingsStore, configDir, maskSettings, redactSettingsForMember } from "./settings.js";
import { defaultProviderFactory, listModels, testConnection, type ProviderFactory } from "./llm/routes.js";
import { scrubKeys } from "./llm/keys.js";
import { addProvider, removeProvider, updateProvider } from "./providers.js";
import {
  copyGroup,
  copyKit,
  createKit,
  getKit,
  parseKind,
  previewKit,
  renameGroup,
  updateKit,
} from "./kits.js";
import {
  PlayerRegistry,
  PresentEventBus,
  QaPatchSchema,
  QaPostSchema,
  parsePresentEvent,
  servePresentAsset,
  type PresentEvent,
} from "./present.js";
import {
  addSlide,
  createWorkspaceDeck,
  deckDetail,
  deckFile,
  deleteSlide,
  duplicateWorkspaceDeck,
  findDeck,
  orderSlides,
  patchDeck,
  previewSlide,
  saveSlide,
  slideLabel,
  structureResult,
} from "./decks.js";
import { resolveInside } from "./paths.js";
import { CoverPreviewCache, renderCoverPreview } from "./cover-preview.js";
import { scanWorkspace } from "./workspace.js";
import { SongDraftStore } from "./song-drafts.js";
import { VideoDraftStore } from "./video-drafts.js";
import { MB, VIDEO_FILES } from "../shared/video.js";
import {
  addVideoFile,
  checkTexts,
  createVideo,
  findVideo,
  saveVideo,
  videoDetail,
  videoDraftKey,
  videoFile,
} from "./videos.js";
import { clearKept, keepFolder, sendVideo, videosToSend } from "./send-video.js";
import { SongExports } from "./song-exports.js";
import { VideoExports } from "./video-exports.js";
import { addRecording, allowRecordings, recordingFile } from "./recordings.js";
import { isRecording } from "../shared/recording.js";
import { checkSize, createWorkspaceSong, draftKey, findSong, saveSong, songDetail } from "./songs.js";
import { importSource } from "./import.js";
import { SourceStore } from "./sources.js";
import { ProposalStore, applyProposal } from "./ai/proposals.js";
import { prepareRewrite, runRewrite } from "./ai/rewrite.js";
import { GenerationRuns, prepareGenerate, runGenerate } from "./ai/generate.js";
import { sseTask } from "./ai/sse.js";
import { prepareDraftKit, runDraftKit } from "./ai/draft-kit.js";
import { ChatSessionStore, runChat } from "./ai/chat.js";
import { resolveTaskLlm } from "./ai/resolve.js";
import { UsageMeter } from "./ai/usage.js";
import { GitRunner } from "./history/git.js";
import { DeckHistoryService, gitFailure } from "./history/versions.js";
// US-26: restore a whole deck from a version.
import { DeckRestorer } from "./history/restore.js";
import { CompareQuerySchema, RestoreParamsSchema, RestoreRequestSchema } from "../shared/api.js";
import type { DeckEntry } from "./workspace.js";
// US-27: a past version's slides, their previews and files, and restoring one slide.
import { VersionCopies } from "./history/copies.js";
import { VersionSlides } from "./history/slides.js";
// US-28: compare two deck versions side by side.
import { compareDeckVersions } from "./history/compare.js";

export const MAX_BODY_BYTES = 2 * 1024 * 1024;
const VIDEO_BODY_BYTES = 6 * 1024 * 1024;
/** Room for multipart boundaries and headers around an 8 MB image. */
export const UPLOAD_OVERHEAD_BYTES = 64 * 1024;
/** How often expired uploaded sources are deleted (D24). */
const SOURCE_SWEEP_MS = 5 * 60 * 1000;

const pageRules = (blob: "" | " blob:") =>
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:${blob} https: http:; ` +
  `font-src 'self' data: https: http:; connect-src 'self'${blob}; ${blob ? "media-src blob:; " : ""}` +
  "frame-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
/** US-89 (D92): the pictures inside a character reach the preview of a scene as `blob:`. US-66: the page
 * also looks at the length of a recording before it is stored. */
export const UI_CSP = pageRules(" blob:");
/** US-80 (D83): only the sound worker may run WebAssembly, and it can load nothing from other sites. */
export const SOUND_WORKER_CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'";
const SOUND_WORKER = /^\/assets\/sound\.worker-[\w-]+\.js$/;
export const FILE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox";
export const COVER_PREVIEW_CSP =
  "default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https: http:; font-src 'self' data: https: http:; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox";

/** US-27: a version preview opened on its own gets the UI's CSP plus the preview iframe's sandbox. */
export const VERSION_PREVIEW_CSP = `${pageRules("")}; sandbox`;

const STATIC_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

/** Files the browser needs to install Studio. Every other path stays a client route. */
function installAsset(pathname: string): boolean {
  return (
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js" ||
    /^\/icons\/[a-z0-9-]+\.png$/.test(pathname)
  );
}

export interface AppOptions {
  workspace: string;
  library: string;
  token: string;
  /** The port the server listens on. A getter, because it is known only after binding. */
  port: () => number;
  uiDir: string;
  log?: (line: string) => void;
  /** Test seams for export (core's dependency check and exporters by default). */
  exportServices?: ExportServices;
  /** Settings (default: settings.json in the OS config folder). */
  settings?: SettingsStore;
  /** Test seam: how an LLM connection is made (default: OpenAI-compatible HTTP). */
  llmProvider?: ProviderFactory;
  /** US-23: how git runs (default: the git on PATH, with Studio's environment). */
  git?: GitRunner;
  /** US-22: authentication mode ("solo" by default; "team" when launched with --team). */
  mode?: "solo" | "team";
  /** US-22: bound host address when in team mode. */
  host?: string;
  /** US-22: team auth store (required in team mode). */
  authStore?: AuthStore;
  /** US-22: test seam for login rate limiting. */
  rateLimiter?: LoginRateLimiter;
  /** US-62: recovery copies of songs (default: in the OS config folder). */
  songDrafts?: SongDraftStore;
  videoDrafts?: VideoDraftStore;
  /** US-73: test seam for exporting songs. */
  songExports?: SongExports;
  /** US-88: test seam for exporting videos. */
  videoExports?: VideoExports;
}

export type Env = {
  Variables: {
    requestId: string;
    authUser?: TeamUserView;
    authSession?: AuthSession;
  };
};

function sendError(c: Context<Env>, error: StudioError, scrub?: (text: string) => string) {
  // US-21: a stored key never leaves in an error; the scrubber replaces it with its hint.
  const body = { error: error.toJSON() };
  return c.json(scrub ? (JSON.parse(scrub(JSON.stringify(body))) as typeof body) : body, error.status);
}

/** Maps typed errors to the envelope; anything else becomes 500 INTERNAL with the stack only in the log. */
export function errorHandler(log: (line: string) => void, scrub?: (text: string) => string) {
  return (error: Error, c: Context<Env>) => {
    if (error instanceof StudioError) return sendError(c, error, scrub);
    if (error instanceof ZodError) {
      return sendError(
        c,
        new StudioError(422, "VALIDATION_FAILED", "The request is not valid.", {
          details: {
            fields: error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
          },
        }),
        scrub,
      );
    }
    const requestId = c.get("requestId") ?? "-";
    log(`${requestId} INTERNAL ${error.stack ?? error.message}`);
    return sendError(c, new StudioError(500, "INTERNAL", `Something went wrong. Request ID: ${requestId}.`));
  };
}

async function jsonBody(c: Context<Env>): Promise<unknown> {
  return c.req.json().catch(() => {
    throw new StudioError(422, "VALIDATION_FAILED", "The request body is not JSON.");
  });
}

export function createApp(options: AppOptions) {
  const rawLog = options.log ?? ((line: string) => console.log(line));
  // US-21: every log line and error passes through the key scrubber (security § Data protection).
  let storedKeys = (): string[] => [];
  const scrub = (text: string) => scrubKeys(text, storedKeys());
  const log = (line: string) => rawLog(scrub(line));
  const app = new Hono<Env>();
  const players = new PlayerRegistry();
  const presentEvents = new PresentEventBus();
  const jobs = new JobRegistry();
  const services = options.exportServices ?? coreExports;
  const settingsStore = options.settings
    ? Promise.resolve(options.settings)
    : SettingsStore.open(configDir(), log);
  settingsStore.then(
    (store) => (storedKeys = () => store.apiKeys()),
    () => {},
  );
  const llmProvider = options.llmProvider ?? defaultProviderFactory;
  // US-25: tokens used by paid AI runs this session, in memory only.
  const usageMeter = new UsageMeter();
  const proposals = new ProposalStore();
  const generations = new GenerationRuns();
  const sources = new SourceStore();
  const sweep = setInterval(() => void sources.sweep(options.workspace).catch(() => {}), SOURCE_SWEEP_MS);
  sweep.unref();
  const chats = new ChatSessionStore();
  const songDrafts = options.songDrafts ?? new SongDraftStore(path.join(configDir(), "song-drafts"));
  const songExports = options.songExports ?? new SongExports(log);
  const videoExports = options.videoExports ?? new VideoExports(log, songExports);
  void songDrafts.sweep().catch(() => {});
  const videoDrafts = options.videoDrafts ?? new VideoDraftStore(path.join(configDir(), "video-drafts"));
  void videoDrafts.sweep().catch(() => {});
  const journal = new DeckJournal(keepFolder(options.workspace));
  const kitJournal = new KitJournal();
  // US-23: version history. Git is checked once, at startup.
  const git = options.git ?? new GitRunner();
  void git.check();
  const versions = new DeckHistoryService({
    git,
    workspace: options.workspace,
    author: async () => (await settingsStore).current().git?.author,
  });
  const kitVersions = new LibraryKitHistoryService({
    git,
    workspace: options.workspace,
    library: options.library,
    journal: kitJournal,
    author: async () => (await settingsStore).current().git?.author,
  });
  const withGit = <T>(run: () => Promise<T>): Promise<T> =>
    run().catch((error: unknown) => {
      throw gitFailure(error, "GIT_COMMIT_FAILED");
    });
  /**
   * The model for an AI task (its own, else the default; US-19, D30) and its provider, local or
   * paid (US-24, no fallback), or 409 LLM_NOT_CONFIGURED / LLM_PROVIDER_MISSING before streaming.
   */
  const configuredLlm = async (task: AiTask) =>
    resolveTaskLlm((await settingsStore).current(), task, llmProvider, usageMeter);

  const mode = options.mode ?? "solo";
  const actorKey = (c: Context<Env>): string => (mode === "team" ? c.get("authUser")!.id : "solo");
  const rateLimiter = options.rateLimiter ?? new LoginRateLimiter();
  const authStorePromise =
    mode === "team"
      ? options.authStore
        ? Promise.resolve(options.authStore)
        : AuthStore.open(configDir())
      : null;

  const setSessionCookie = (
    c: Context<Env>,
    token: string,
    maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000),
  ) => {
    const secure = isHttpsRequest(c.req.url, c.req.raw.headers) ? "; Secure" : "";
    c.header(
      "Set-Cookie",
      `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`,
    );
  };

  const authenticateTeamRequest = async (c: Context<Env>, requireSession: boolean) => {
    const store = await authStorePromise!;
    const rawToken = readCookie(c.req.raw.headers, SESSION_COOKIE);
    const auth = await store.authenticate(rawToken);
    if (!auth) {
      if (!requireSession) return null;
      if (store.isSetupRequired()) {
        throw new StudioError(409, "AUTH_SETUP_REQUIRED", "Create an Admin account first.");
      }
      throw new StudioError(401, "AUTH_REQUIRED", "Sign in to continue.");
    }
    c.set("authUser", auth.user);
    c.set("authSession", auth.session);
    return auth;
  };

  const requireAdmin = async (c: Context<Env>, next: () => Promise<void>) => {
    if (mode === "team" && c.get("authUser")?.role !== "admin") {
      throw new StudioError(403, "FORBIDDEN", "Only an Admin can change team users or AI providers.");
    }
    await next();
  };

  const requireEditor = async (c: Context<Env>, next: () => Promise<void>) => {
    if (mode === "team" && c.get("authUser")?.role === "viewer") {
      throw new StudioError(403, "FORBIDDEN", "Viewers have read-only access.");
    }
    await next();
  };

  const requireDeckAccess = async (c: Context<Env>, deckId: string) => {
    if (mode !== "team") return;
    const user = c.get("authUser");
    if (!user) throw new StudioError(401, "AUTH_REQUIRED", "Sign in to continue.");
    const store = await authStorePromise!;
    if (!store.canAccessDeck(user, deckId)) {
      throw new StudioError(403, "FORBIDDEN", "You do not have access to this deck.");
    }
  };

  app.use("*", async (c, next) => {
    const requestId = crypto.randomBytes(4).toString("hex");
    c.set("requestId", requestId);
    c.header("X-Request-Id", requestId);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    const started = Date.now();
    await next();
    log(
      `${requestId} ${c.req.method} ${new URL(c.req.url).pathname} ${c.res.status} ${Date.now() - started}ms`,
    );
  });

  // Every route checks Host (DNS rebinding). /api also needs Origin, Sec-Fetch-Site and auth.
  app.use("*", async (c, next) => {
    checkHost(c.req.raw.headers, options.port(), options.host, mode);
    await next();
  });

  // Deck files for preview iframes: Host-checked, GET only, no token in solo (cookie-checked in team).
  app.get("/api/decks/:id/files/*", async (c) => {
    if (mode === "team") {
      await authenticateTeamRequest(c, true);
      await requireDeckAccess(c, c.req.param("id"));
    }
    const prefix = `/api/decks/${c.req.param("id")}/files/`;
    const raw = new URL(c.req.url).pathname.slice(prefix.length);
    let relative: string;
    try {
      relative = decodeURIComponent(raw);
    } catch {
      throw new StudioError(403, "PATH_OUTSIDE_ROOT", "File is outside the workspace.", { path: raw });
    }
    const file = await deckFile(options.workspace, c.req.param("id"), relative);
    const type = assetMime(file) ?? "application/octet-stream";
    return new Response(await fs.readFile(file), {
      headers: {
        "Content-Type": type,
        "Content-Security-Policy": FILE_CSP,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
  app.on(["POST", "PUT", "PATCH", "DELETE"], "/api/decks/:id/files/*", () => {
    throw new StudioError(403, "FORBIDDEN_ORIGIN", "Preview files are read-only.");
  });

  /** Without a song, a scene can still use the WAV file beside its timing file. */
  const isRecordingOfSong = async (id: string, src: string) =>
    isRecording(src) && (await findSong(options.workspace, id).then(Boolean, () => false));
  // US-66: also the recordings of a song.
  // US-87: pictures and characters of a video, and its exported track (US-89). The same rules as for deck files, but only for files
  // that the scene uses.
  app.on("GET", ["/api/videos/:id/files/*", "/api/songs/:id/files/*"], async (c) => {
    const id = c.req.param("id")!;
    if (mode === "team") {
      await authenticateTeamRequest(c, true);
      await requireDeckAccess(c, id);
    }
    const raw = new URL(c.req.url).pathname.replace(/^\/api\/(?:videos|songs)\/[^/]+\/files\//, "");
    let src: string;
    try {
      src = decodeURIComponent(raw);
    } catch {
      throw new StudioError(404, "ASSET_NOT_FOUND", "This video uses no such file.");
    }
    const isSong = c.req.path.startsWith("/api/songs/");
    const { absolute, type } =
      isSong || (await isRecordingOfSong(id, src))
        ? { absolute: await recordingFile(options.workspace, id, src), type: "audio/wav" }
        : await videoFile(options.workspace, id, src);
    return new Response(await fs.readFile(absolute), {
      headers: {
        "Content-Type": type,
        "Content-Security-Policy": FILE_CSP,
        "Cache-Control": "no-store",
        "Cross-Origin-Resource-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  // US-30 (1.1.1): sandboxed slide-1 cover preview for workspace cards, Host-checked and LRU-cached.
  const coverPreviews = new CoverPreviewCache(100);
  app.get("/api/decks/:id/cover-preview", async (c) => {
    if (mode === "team") {
      await authenticateTeamRequest(c, true);
      await requireDeckAccess(c, c.req.param("id"));
    }
    const { html, hit } = await renderCoverPreview(options.workspace, c.req.param("id"), coverPreviews);
    return c.body(html, 200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": COVER_PREVIEW_CSP,
      "Cache-Control": "no-store",
      "X-Cover-Cache": hit ? "HIT" : "MISS",
    });
  });
  app.on(["POST", "PUT", "PATCH", "DELETE"], "/api/decks/:id/cover-preview", () => {
    throw new StudioError(403, "FORBIDDEN_ORIGIN", "Cover previews are read-only.");
  });

  // US-27: a past version's files, for version previews (D39). Like deck files: Host-checked,
  // GET only, no token in solo (cookie-checked in team); path-guarded inside the version copy.
  const versionCopies = new VersionCopies(options.workspace, git);
  app.get("/api/decks/:id/versions/:sha/files/*", async (c) => {
    if (mode === "team") {
      const auth = await authenticateTeamRequest(c, true);
      if (auth?.user.role === "viewer") {
        throw new StudioError(403, "FORBIDDEN", "Viewers have read-only access.");
      }
      await requireDeckAccess(c, c.req.param("id"));
    }
    const { sha } = RestoreParamsSchema.parse({ sha: c.req.param("sha") });
    const prefix = `/api/decks/${c.req.param("id")}/versions/${c.req.param("sha")}/files/`;
    const raw = new URL(c.req.url).pathname.slice(prefix.length);
    let relative: string;
    try {
      relative = decodeURIComponent(raw);
    } catch {
      throw new StudioError(403, "PATH_OUTSIDE_ROOT", "File is outside the version.", { path: raw });
    }
    const deck = await findDeck(options.workspace, c.req.param("id"));
    const file = await withGit(() => versionCopies.file(deck, sha, relative));
    return new Response(await fs.readFile(file), {
      headers: {
        "Content-Type": assetMime(file) ?? "application/octet-stream",
        "Content-Security-Policy": FILE_CSP,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
  app.on(["POST", "PUT", "PATCH", "DELETE"], "/api/decks/:id/versions/:sha/files/*", () => {
    throw new StudioError(403, "FORBIDDEN_ORIGIN", "Version files are read-only.");
  });

  const smallBodies = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw new StudioError(413, "PAYLOAD_TOO_LARGE", "Request body is larger than 2 MB.");
    },
  });

  // US-33 (D52): same-origin player & presenter routes (`/present/:deckId/*`), Host-checked,
  // GET only except for US-37 (D55) `/events` and `/qa` relay, no token in solo (cookie-checked in team).
  const requirePresentAuth = async (c: Context<Env>, deckId: string, mutating: boolean) => {
    if (mutating) checkOriginAndFetchSite(c.req.raw.headers, mode === "team");
    if (mode === "team") {
      const auth = await authenticateTeamRequest(c, true);
      await requireDeckAccess(c, deckId);
      if (mutating && !tokenMatches(auth!.session.csrfToken, c.req.header(CSRF_HEADER))) {
        throw new StudioError(403, "CSRF_INVALID", "Missing or invalid CSRF token.");
      }
      return auth;
    }
    return null;
  };

  app.get("/present/:deckId/events", async (c) => {
    const id = c.req.param("deckId") ?? "";
    await requirePresentAuth(c, id, false);
    await findDeck(options.workspace, id);
    c.header("Cache-Control", "no-store");
    return streamSSE(c, async (stream) => {
      const queue: PresentEvent[] = [];
      let wake: (() => void) | null = null;
      let closed = false;
      const existingQa = presentEvents.listQa(id);
      if (existingQa.length > 0) {
        queue.push({ tab: "server", type: "qa-sync", items: existingQa });
      }
      const unsubscribe = presentEvents.subscribe(
        id,
        (event) => {
          queue.push(event);
          wake?.();
        },
        () => {
          closed = true;
          wake?.();
        },
      );
      stream.onAbort(() => {
        closed = true;
        unsubscribe();
        wake?.();
      });
      try {
        await stream.write(": connected\n\n");
        for (;;) {
          while (queue.length) {
            const event = queue.shift()!;
            await stream.writeSSE({ data: JSON.stringify(event) });
          }
          if (closed || stream.aborted) return;
          await new Promise<void>((resolve) => (wake = resolve));
          wake = null;
        }
      } finally {
        unsubscribe();
      }
    });
  });

  app.post("/present/:deckId/events", smallBodies, async (c) => {
    const id = c.req.param("deckId") ?? "";
    await requirePresentAuth(c, id, true);
    await findDeck(options.workspace, id);
    const event = parsePresentEvent(await jsonBody(c));
    presentEvents.publish(id, event);
    return c.json({ ok: true });
  });

  app.get("/present/:deckId/qa", async (c) => {
    const id = c.req.param("deckId") ?? "";
    await requirePresentAuth(c, id, false);
    await findDeck(options.workspace, id);
    c.header("Cache-Control", "no-store");
    return c.json({ items: presentEvents.listQa(id) });
  });

  app.post("/present/:deckId/qa", smallBodies, async (c) => {
    const id = c.req.param("deckId") ?? "";
    await requirePresentAuth(c, id, true);
    await findDeck(options.workspace, id);
    const parsed = QaPostSchema.parse(await jsonBody(c));
    if (parsed.action === "qa-update") {
      const updated = presentEvents.updateQaStatus(id, parsed.item.id, parsed.item.status);
      presentEvents.publish(id, { tab: parsed.tab ?? "server", type: "qa-update", item: updated });
      return c.json({ item: updated, items: presentEvents.listQa(id) });
    }
    const rawText = parsed.item?.text ?? parsed.text ?? "";
    const rawAuthor = parsed.item?.author ?? parsed.author;
    const item = presentEvents.addQaItem(id, {
      id: parsed.item?.id,
      author: rawAuthor,
      text: rawText,
    });
    presentEvents.publish(id, { tab: parsed.tab ?? "server", type: "qa-submit", item });
    return c.json({ item, items: presentEvents.listQa(id) }, 201);
  });

  app.patch("/present/:deckId/qa/:itemId", smallBodies, async (c) => {
    const id = c.req.param("deckId") ?? "";
    const itemId = c.req.param("itemId") ?? "";
    await requirePresentAuth(c, id, true);
    await findDeck(options.workspace, id);
    const parsed = QaPatchSchema.parse(await jsonBody(c));
    const updated = presentEvents.updateQaStatus(id, itemId, parsed.status);
    presentEvents.publish(id, { tab: "server", type: "qa-update", item: updated });
    return c.json({ item: updated, items: presentEvents.listQa(id) });
  });

  const handlePresent = async (c: Context<Env>) => {
    const id = c.req.param("deckId") ?? "";
    const auth = await requirePresentAuth(c, id, false);
    const prefix = `/present/${id}`;
    const subPath = new URL(c.req.url).pathname.slice(prefix.length);
    return servePresentAsset(options.workspace, id, subPath, FILE_CSP, auth?.session.csrfToken ?? null);
  };
  app.get("/present/:deckId", handlePresent);
  app.get("/present/:deckId/*", handlePresent);
  app.on(["POST", "PUT", "PATCH", "DELETE"], "/present/:deckId", () => {
    throw new StudioError(403, "FORBIDDEN_ORIGIN", "Present routes are read-only.");
  });
  app.on(["POST", "PUT", "PATCH", "DELETE"], "/present/:deckId/*", () => {
    throw new StudioError(403, "FORBIDDEN_ORIGIN", "Present routes are read-only.");
  });

  const api = new Hono<Env>();
  api.use("*", async (c, next) => {
    if (mode === "solo") {
      checkApiRequest(c.req.raw.headers, options.port(), options.token);
      await next();
      return;
    }
    checkOriginAndFetchSite(c.req.raw.headers, true);
    const pathname = new URL(c.req.url).pathname;
    const isPublicAuth =
      (c.req.method === "GET" && pathname === "/api/auth/session") ||
      (c.req.method === "POST" && (pathname === "/api/auth/setup" || pathname === "/api/auth/login"));
    if (isPublicAuth) {
      await authenticateTeamRequest(c, false);
      await next();
      return;
    }
    const auth = await authenticateTeamRequest(c, true);
    const mutating =
      c.req.method === "POST" ||
      c.req.method === "PUT" ||
      c.req.method === "PATCH" ||
      c.req.method === "DELETE";
    if (mutating && !tokenMatches(auth!.session.csrfToken, c.req.header(CSRF_HEADER))) {
      throw new StudioError(403, "CSRF_INVALID", "Missing or invalid CSRF token.");
    }
    await next();
  });
  // D20: an image upload is the only body allowed past 2 MB, checked while it streams in.
  const uploadBodies = bodyLimit({
    maxSize: ASSET_MAX_BYTES + UPLOAD_OVERHEAD_BYTES,
    onError: () => {
      throw new StudioError(413, "ASSET_TOO_LARGE", "Images can be at most 8 MB.");
    },
  });
  // D24: an uploaded source document (US-18) is the other one, up to 25 MB.
  const sourceBodies = bodyLimit({
    maxSize: SOURCE_MAX_BYTES + UPLOAD_OVERHEAD_BYTES,
    onError: () => {
      throw new StudioError(413, "SOURCE_TOO_LARGE", "Files can be at most 25 MB.");
    },
  });
  // US-87: a scene and a song of 1 MB each, with what JSON adds to them.
  const videoBodies = bodyLimit({
    maxSize: VIDEO_BODY_BYTES,
    onError: () => {
      throw new StudioError(
        413,
        "PAYLOAD_TOO_LARGE",
        "A scene and a song can have at most 1 MB of text each.",
      );
    },
  });
  // US-90: a character for a scene is the largest file that can be added.
  const videoFileBodies = bodyLimit({
    maxSize: VIDEO_FILES.character.limit * MB + UPLOAD_OVERHEAD_BYTES,
    onError: () => {
      const { image, character } = VIDEO_FILES;
      throw new StudioError(
        413,
        "ASSET_TOO_LARGE",
        `A picture can have at most ${image.limit} MB, and a character or a recording ${character.limit} MB. This file has more.`,
      );
    },
  });
  api.use("*", (c, next) => {
    if (c.req.method === "POST" && /^\/api\/(?:videos|songs)\/[^/]+\/files$/.test(c.req.path))
      return videoFileBodies(c, next);
    if (c.req.method === "POST" && /^\/api\/decks\/[^/]+\/assets$/.test(c.req.path))
      return uploadBodies(c, next);
    if (c.req.method === "POST" && c.req.path === "/api/sources") return sourceBodies(c, next);
    if (c.req.method === "PUT" && c.req.path.startsWith("/api/videos/")) return videoBodies(c, next);
    return smallBodies(c, next);
  });
  api.get("/workspace", async (c) => {
    const workspace = await scanWorkspace(options.workspace, options.library);
    if (mode === "team") {
      const store = await authStorePromise!;
      const user = c.get("authUser")!;
      workspace.decks = workspace.decks.filter((d) => store.canAccessDeck(user, d.id));
      workspace.songs = workspace.songs.filter((s) => store.canAccessDeck(user, s.id));
      workspace.videos = workspace.videos.filter((v) => store.canAccessDeck(user, v.id));
    }
    return c.json(workspace);
  });
  api.get("/decks/:id", async (c) => {
    await requireDeckAccess(c, c.req.param("id"));
    return c.json(await deckDetail(options.workspace, c.req.param("id")));
  });
  api.patch("/decks/:id", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const patch = PatchDeckRequestSchema.parse(await jsonBody(c));
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    return c.json(
      await journal.journaled(
        deck,
        () => "Update deck settings",
        () => patchDeck(options.workspace, c.req.param("id")!, patch),
        actorKey(c),
      ),
    );
  });
  api.post("/decks/:id/preview", async (c) => {
    await requireDeckAccess(c, c.req.param("id"));
    const { slideId, draft } = PreviewRequestSchema.parse(await jsonBody(c));
    return c.json(await previewSlide(options.workspace, c.req.param("id"), slideId, draft));
  });
  api.post("/decks/:id/slides", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { baseHash, afterSlideId, draft } = AddSlideRequestSchema.parse(await jsonBody(c));
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    const added = await journal.journaled(
      deck,
      (result) => (result ? `Add slide ${result.slide.index + 1}` : "Add slide"),
      () => addSlide(options.workspace, c.req.param("id")!, afterSlideId, baseHash, draft),
      actorKey(c),
    );
    return c.json(added, 201);
  });
  api.delete("/decks/:id/slides/:slideId{.+}", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { baseHash } = DeleteSlideQuerySchema.parse({ baseHash: c.req.query("baseHash") });
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    const label = await slideLabel(deck, c.req.param("slideId")!, "Delete slide");
    return c.json(
      await journal.journaled(
        deck,
        () => label,
        () => deleteSlide(options.workspace, c.req.param("id")!, c.req.param("slideId")!, baseHash),
        actorKey(c),
      ),
    );
  });
  /**
   * Loads the deck after a write that already happened. If its files no longer load, the write
   * still stands (it is in the journal), so this returns the load error instead of failing the
   * request: the client then shows the error with Undo and Redo to get back.
   */
  const afterWrite = async <T>(
    load: () => Promise<T>,
  ): Promise<{ value: T | null; loadError: ApiError | null }> => {
    try {
      return { value: await load(), loadError: null };
    } catch (error) {
      if (error instanceof StudioError && error.code === "DECK_LOAD_FAILED")
        return { value: null, loadError: error.toJSON() };
      throw error;
    }
  };
  // US-17: undo and redo.
  api.get("/decks/:id/history", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    return c.json(journal.history(await findDeck(options.workspace, c.req.param("id")!), actorKey(c)));
  });
  for (const direction of ["undo", "redo"] as const) {
    api.post(`/decks/:id/${direction}`, requireEditor, async (c) => {
      await requireDeckAccess(c, c.req.param("id")!);
      const deck = await findDeck(options.workspace, c.req.param("id")!);
      const history = await journal[direction](deck, actorKey(c));
      const { value, loadError } = await afterWrite(() => structureResult(deck, c.req.param("id")!));
      return c.json({
        slides: value?.slides ?? [],
        hashes: value?.hashes ?? {},
        violations: value?.violations ?? [],
        history,
        loadError,
      });
    });
  }
  // US-23: version history (git).
  api.get("/decks/:id/versions", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { before, limit } = VersionsQuerySchema.parse({
      before: c.req.query("before"),
      limit: c.req.query("limit"),
    });
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    return c.json(await withGit(() => versions.list(deck, before, limit)));
  });
  api.post("/decks/:id/versions", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { note } = SaveVersionRequestSchema.parse(await jsonBody(c));
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    const authUser = mode === "team" ? c.get("authUser") : undefined;
    const authorOverride = authUser ? { name: authUser.displayName, email: authUser.email } : undefined;
    return c.json(await withGit(() => versions.save(deck, note, authorOverride)), 201);
  });
  api.post("/git/init", requireEditor, async (c) => {
    const parsed = GitInitRequestSchema.parse(await jsonBody(c));
    if (parsed.at === "library") {
      return c.json({ kitHistory: await withGit(() => kitVersions.initLibrary()) }, 201);
    }
    await requireDeckAccess(c, parsed.deckId);
    const deck = await findDeck(options.workspace, parsed.deckId);
    return c.json({ history: await withGit(() => versions.init(deck, parsed.at)) }, 201);
  });
  // US-26: restore a whole deck from a version, or discard its changes (D38). One journal step each.
  const restorer = new DeckRestorer({ git, versions, journal });
  const restored = async (
    c: Context<Env>,
    id: string,
    run: (deck: DeckEntry) => Promise<{ skipped: unknown[] }>,
  ) => {
    const deck = await findDeck(options.workspace, id);
    const { skipped } = await withGit(() => run(deck));
    const { value: detail, loadError } = await afterWrite(() => deckDetail(options.workspace, id));
    return {
      deck: detail,
      loadError,
      history: journal.history(deck, actorKey(c)),
      state: await withGit(() => versions.state(deck)),
      skipped,
    };
  };
  api.post("/decks/:id/versions/:sha/restore", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { sha } = RestoreParamsSchema.parse({ sha: c.req.param("sha") });
    const { expectHead } = RestoreRequestSchema.parse(await jsonBody(c));
    return c.json(
      await restored(c, c.req.param("id")!, (deck) => restorer.restore(deck, sha, expectHead, actorKey(c))),
    );
  });
  api.post("/decks/:id/discard", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { expectHead } = RestoreRequestSchema.parse(await jsonBody(c));
    return c.json(
      await restored(c, c.req.param("id")!, (deck) => restorer.discard(deck, expectHead, actorKey(c))),
    );
  });
  // US-27: a version's slides with their status, a slide's preview, and restoring one slide
  // (one journal step, no commit, no DECK_DIRTY check).
  const versionSlides = new VersionSlides({ versions, journal, copies: versionCopies });
  api.get("/decks/:id/versions/:sha", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { sha } = RestoreParamsSchema.parse({ sha: c.req.param("sha") });
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    return c.json(await withGit(() => versionSlides.view(deck, sha)));
  });
  api.get("/decks/:id/versions/:sha/slides/:slideId{.+}/preview", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { sha } = RestoreParamsSchema.parse({ sha: c.req.param("sha") });
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    const html = await withGit(() =>
      versionSlides.preview(deck, c.req.param("id")!, sha, c.req.param("slideId")!),
    );
    return c.body(html, 200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": VERSION_PREVIEW_CSP,
      "Cache-Control": "no-store",
    });
  });
  api.post("/decks/:id/versions/:sha/slides/:slideId{.+}/restore", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { sha } = RestoreParamsSchema.parse({ sha: c.req.param("sha") });
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    const result = await withGit(() =>
      versionSlides.restore(deck, sha, c.req.param("slideId")!, actorKey(c)),
    );
    const { value: detail, loadError } = await afterWrite(() =>
      deckDetail(options.workspace, c.req.param("id")!),
    );
    return c.json({
      deck: detail,
      loadError,
      history: journal.history(deck, actorKey(c)),
      ...result,
    });
  });
  // US-28: live saved-slide HTML preview (for Compare's "now" side) and two-version comparison.
  api.get("/decks/:id/slides/:slideId{.+}/preview", async (c) => {
    await requireDeckAccess(c, c.req.param("id"));
    const { html } = await previewSlide(options.workspace, c.req.param("id"), c.req.param("slideId"), null);
    return c.body(html, 200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": VERSION_PREVIEW_CSP,
      "Cache-Control": "no-store",
    });
  });
  api.get("/decks/:id/compare", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { from, to } = CompareQuerySchema.parse(c.req.query());
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    return c.json(
      await withGit(() =>
        compareDeckVersions(deck, c.req.param("id")!, from, to, { versions, copies: versionCopies }),
      ),
    );
  });
  // US-16: deck images.
  // US-18: start a deck from an uploaded file.
  api.post("/sources", requireEditor, async (c) => {
    const form = await c.req.formData().catch(() => {
      throw new StudioError(422, "VALIDATION_FAILED", "Send the file as a multipart field named file.");
    });
    const file = form.get("file");
    if (!(file instanceof File))
      throw new StudioError(422, "VALIDATION_FAILED", "Send the file as a multipart field named file.", {
        details: { field: "file" },
      });
    if (file.size > SOURCE_MAX_BYTES)
      throw new StudioError(413, "SOURCE_TOO_LARGE", "Files can be at most 25 MB.");
    const source = await sources.save(options.workspace, file.name, Buffer.from(await file.arrayBuffer()));
    return c.json({ source }, 201);
  });
  api.post("/decks/import", requireEditor, async (c) => {
    const request = ImportDeckRequestSchema.parse(await jsonBody(c));
    return c.json(await importSource(options.workspace, sources, generations, request, log), 201);
  });
  api.get("/decks/:id/assets", async (c) => {
    await requireDeckAccess(c, c.req.param("id"));
    return c.json(await deckAssets(options.workspace, c.req.param("id")));
  });
  api.post("/decks/:id/assets", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const body = await c.req.parseBody().catch(() => {
      throw new StudioError(422, "VALIDATION_FAILED", "Send the image as multipart/form-data.");
    });
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    const uploaded = await journal.journaled(
      deck,
      (result) => `Upload ${result?.asset.path.replace(/^assets\//, "") ?? "image"}`,
      () => uploadAsset(options.workspace, c.req.param("id")!, body.file),
      actorKey(c),
    );
    return c.json(uploaded, 201);
  });
  api.delete("/decks/:id/assets/:path{.+}", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { force } = DeleteAssetQuerySchema.parse({ force: c.req.query("force") });
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    await journal.journaled(
      deck,
      () => `Delete image ${c.req.param("path")}`,
      () =>
        deleteAsset(options.workspace, c.req.param("id")!, `assets/${c.req.param("path")}`, force === "1"),
      actorKey(c),
    );
    return c.body(null, 204);
  });
  api.put("/decks/:id/order", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { baseHash, slideIds } = OrderRequestSchema.parse(await jsonBody(c));
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    return c.json(
      await journal.journaled(
        deck,
        () => "Reorder slides",
        () => orderSlides(options.workspace, c.req.param("id")!, slideIds, baseHash),
        actorKey(c),
      ),
    );
  });
  // Folder slide IDs contain slashes ("slides/01.slide.md"); the client percent-encodes them.
  api.put("/decks/:id/slides/:slideId{.+}", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    const { baseHash, draft } = SaveSlideRequestSchema.parse(await jsonBody(c));
    const deck = await findDeck(options.workspace, c.req.param("id")!);
    return c.json(
      await journal.journaled(
        deck,
        (result) => (result ? `Edit slide ${result.slide.index + 1}` : "Edit slide"),
        () => saveSlide(options.workspace, c.req.param("id")!, c.req.param("slideId")!, baseHash, draft),
        actorKey(c),
      ),
    );
  });
  api.post("/decks", requireEditor, async (c) => {
    const created = await createWorkspaceDeck(
      options.workspace,
      CreateDeckRequestSchema.parse(await jsonBody(c)),
    );
    return c.json(await deckDetail(options.workspace, created.id), 201);
  });
  // US-61: songs. A folder that is also a deck has the same ID, so the deck's access rule applies.
  api.post("/songs", requireEditor, async (c) => {
    const id = await createWorkspaceSong(options.workspace, CreateSongRequestSchema.parse(await jsonBody(c)));
    return c.json({ ...(await songDetail(options.workspace, id)), draft: null }, 201);
  });
  api.get("/songs/:id", async (c) => {
    const id = c.req.param("id");
    await requireDeckAccess(c, id);
    const detail = await songDetail(options.workspace, id);
    if (mode === "team" && c.get("authUser")!.role === "viewer") return c.json({ ...detail, draft: null });
    const key = await draftKey(options.workspace, id, actorKey(c));
    let draft = await songDrafts.read(key);
    if (draft?.text === detail.text) {
      // It was saved after all.
      await songDrafts.remove(key);
      draft = null;
    }
    if (draft) await allowRecordings(options.workspace, id, draft.text);
    return c.json({ ...detail, draft });
  });
  api.put("/songs/:id", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    await findSong(options.workspace, id);
    const { baseHash, text } = SaveSongRequestSchema.parse(await jsonBody(c));
    const hash = await saveSong(options.workspace, id, baseHash, text);
    // The song is safe now. A copy that cannot be removed must not make this look like a failure.
    await songDrafts.remove(await draftKey(options.workspace, id, actorKey(c))).catch(() => {});
    return c.json({ hash });
  });
  // US-82: a job, because a long song takes a while. Closing the page does not stop it.
  api.post("/songs/:id/export", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    const { hash } = ExportSongRequestSchema.parse(await jsonBody(c));
    const job = await songExports.start(options.workspace, id, hash, jobs);
    return c.json({ jobId: job.id }, 202);
  });
  /** The export that is running or was the last one, to connect to it again. */
  api.get("/songs/:id/export", async (c) => {
    const id = c.req.param("id");
    await requireDeckAccess(c, id);
    return c.json({ job: jobs.latest(id, "song") });
  });
  // US-62: the recovery copy.
  api.put("/songs/:id/draft", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    const { baseHash, text } = SaveSongRequestSchema.parse(await jsonBody(c));
    checkSize(text);
    await songDrafts.write(await draftKey(options.workspace, id, actorKey(c)), { baseHash, text });
    return c.body(null, 204);
  });
  api.delete("/songs/:id/draft", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    await songDrafts.remove(await draftKey(options.workspace, id, actorKey(c)));
    return c.body(null, 204);
  });
  // US-87: videos. The rules for songs apply: a folder that is also a deck has the deck's access.
  api.post("/videos", requireEditor, async (c) => {
    const id = await createVideo(options.workspace, CreateVideoRequestSchema.parse(await jsonBody(c)));
    return c.json({ ...(await videoDetail(options.workspace, id)), draft: null }, 201);
  });
  api.get("/videos/:id", async (c) => {
    const id = c.req.param("id");
    await requireDeckAccess(c, id);
    if (mode === "team" && c.get("authUser")!.role === "viewer")
      return c.json({ ...(await videoDetail(options.workspace, id)), draft: null });
    const key = await videoDraftKey(options.workspace, id, actorKey(c));
    const kept = await videoDrafts.read(key);
    const detail = await videoDetail(options.workspace, id, kept?.texts.scene?.text);
    if (!kept) return c.json({ ...detail, draft: null });
    // Only what was not saved after all.
    const scene = kept.texts.scene?.text === detail.scene.text ? null : kept.texts.scene;
    const song = kept.texts.song?.text === detail.song?.text ? null : kept.texts.song;
    if (song) await allowRecordings(options.workspace, id, song.text);
    if (!scene && !song) await videoDrafts.remove(key);
    return c.json({ ...detail, draft: scene || song ? { scene, song, savedAt: kept.savedAt } : null });
  });
  api.put("/videos/:id", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    const key = await videoDraftKey(options.workspace, id, actorKey(c));
    const texts = SaveVideoRequestSchema.parse(await jsonBody(c));
    const hashes = await saveVideo(options.workspace, id, texts);
    // As for songs: the page sends everything that it changed, so nothing in the copy is needed.
    await videoDrafts.remove(key).catch(() => {});
    return c.json(hashes);
  });
  /** The file of a form. */
  const sentFile = async (c: Context<Env>) => {
    const unread = () =>
      new StudioError(422, "VALIDATION_FAILED", "Send the file as a multipart field named file.", {
        details: { field: "file" },
      });
    const form = await c.req.formData().catch((error: unknown) => {
      throw error instanceof StudioError ? error : unread();
    });
    const file = form.get("file");
    if (!(file instanceof File)) throw unread();
    return file;
  };
  api.post("/videos/:id/files", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    const file = await sentFile(c);
    if (isRecording(file.name)) return c.json(await addRecording(options.workspace, id, file), 201);
    return c.json(await addVideoFile(options.workspace, id, file), 201);
  });
  api.post("/songs/:id/files", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    return c.json(await addRecording(options.workspace, id, await sentFile(c)), 201);
  });
  api.put("/videos/:id/draft", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    const texts = SaveVideoRequestSchema.parse(await jsonBody(c));
    checkTexts(texts);
    await videoDrafts.write(await videoDraftKey(options.workspace, id, actorKey(c)), { texts });
    return c.body(null, 204);
  });
  api.delete("/videos/:id/draft", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    await videoDrafts.remove(await videoDraftKey(options.workspace, id, actorKey(c)));
    return c.body(null, 204);
  });
  // US-88: a job, as for songs. What is missing is only looked up for whoever can export.
  api.get("/videos/:id/exports", async (c) => {
    const id = c.req.param("id");
    await requireDeckAccess(c, id);
    await findVideo(options.workspace, id);
    const canExport = mode !== "team" || c.get("authUser")!.role !== "viewer";
    return c.json(await videoExports.info(id, jobs, canExport));
  });
  api.post("/videos/:id/exports", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    const request = ExportVideoRequestSchema.parse(await jsonBody(c));
    const job = await videoExports.start(options.workspace, id, request, jobs);
    return c.json({ jobId: job.id }, 202);
  });
  // US-74: puts a finished video in a deck. It needs access to both.
  api.get("/videos/:id/send", async (c) => {
    const id = c.req.param("id");
    await requireDeckAccess(c, id);
    return c.json(await videosToSend(options.workspace, id));
  });
  api.post("/videos/:id/send", requireEditor, async (c) => {
    const id = c.req.param("id")!;
    await requireDeckAccess(c, id);
    const request = SendVideoRequestSchema.parse(await jsonBody(c));
    await requireDeckAccess(c, request.deckId);
    return c.json(await sendVideo(options.workspace, id, request, journal, actorKey(c), log), 201);
  });
  // US-20: duplicate a deck beside itself.
  api.post("/decks/:id/duplicate", requireEditor, async (c) => {
    await requireDeckAccess(c, c.req.param("id")!);
    return c.json(
      await duplicateWorkspaceDeck(
        options.workspace,
        c.req.param("id")!,
        DuplicateDeckRequestSchema.parse(await jsonBody(c)),
      ),
      201,
    );
  });
  // US-29: library kit version history & restore undo/redo.
  const actorAuthor = (c: Context<Env>) => {
    const user = mode === "team" ? c.get("authUser") : undefined;
    return user ? { name: user.displayName, email: user.email } : undefined;
  };
  api.get("/kits/library/:kind/:name/versions", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    const { before, limit } = VersionsQuerySchema.parse({
      before: c.req.query("before"),
      limit: c.req.query("limit"),
    });
    return c.json(await withGit(() => kitVersions.list(kind, c.req.param("name")!, before, limit)));
  });
  api.post("/kits/library/:kind/:name/versions", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    const { note } = SaveVersionRequestSchema.parse(await jsonBody(c));
    return c.json(
      await withGit(() => kitVersions.save(kind, c.req.param("name")!, note, actorAuthor(c))),
      201,
    );
  });
  api.get("/kits/library/:kind/:name/versions/:sha", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    const { sha } = RestoreParamsSchema.parse({ sha: c.req.param("sha") });
    return c.json(await withGit(() => kitVersions.view(kind, c.req.param("name")!, sha)));
  });
  api.get("/kits/library/:kind/:name/compare", async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    const { from, to } = CompareQuerySchema.parse(c.req.query());
    return c.json(
      await withGit(() => compareLibraryKitVersions(kitVersions, kind, c.req.param("name")!, from, to)),
    );
  });
  api.post("/kits/library/:kind/:name/versions/:sha/restore", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    const { sha } = RestoreParamsSchema.parse({ sha: c.req.param("sha") });
    const { expectHead, forceDiscard } = RestoreKitRequestSchema.parse(await jsonBody(c));
    return c.json(
      await withGit(() =>
        kitVersions.restore(kind, c.req.param("name")!, sha, expectHead, forceDiscard, actorKey(c)),
      ),
    );
  });
  api.get("/kits/library/:kind/:name/history", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    return c.json(await kitVersions.undoHistory(kind, c.req.param("name")!, actorKey(c)));
  });
  api.post("/kits/library/:kind/:name/undo", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    return c.json(await kitVersions.undoOrRedo(kind, c.req.param("name")!, "undo", actorKey(c)));
  });
  api.post("/kits/library/:kind/:name/redo", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    return c.json(await kitVersions.undoOrRedo(kind, c.req.param("name")!, "redo", actorKey(c)));
  });

  // US-7: kits.
  api.post("/kits/:kind/preview", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    return c.json(
      await previewKit(options.workspace, kind, KitPreviewRequestSchema.parse(await jsonBody(c))),
    );
  });
  api.get("/kits/:kind/:name", async (c) => {
    const kind = parseKind(c.req.param("kind"));
    const { scope, deckId } = KitQuerySchema.parse({
      scope: c.req.query("scope"),
      deckId: c.req.query("deckId"),
    });
    if (deckId) await requireDeckAccess(c, deckId);
    return c.json(await getKit(options.workspace, kind, c.req.param("name"), scope, deckId));
  });
  // US-22: team authentication and user management.
  api.get("/auth/session", async (c) => {
    if (mode === "solo") {
      return c.json({ mode: "solo", setupRequired: false, user: null, csrfToken: null });
    }
    const store = await authStorePromise!;
    return c.json({
      mode: "team",
      setupRequired: store.isSetupRequired(),
      user: c.get("authUser") ?? null,
      csrfToken: c.get("authSession")?.csrfToken ?? null,
    });
  });
  api.post("/auth/setup", async (c) => {
    if (mode !== "team") throw new StudioError(404, "NOT_FOUND", "Team mode is not enabled.");
    const store = await authStorePromise!;
    const body = AuthSetupRequestSchema.parse(await jsonBody(c));
    const result = await store.setupAdmin(body);
    setSessionCookie(c, result.sessionToken);
    return c.json({ user: result.user, csrfToken: result.csrfToken }, 201);
  });
  api.post("/auth/login", async (c) => {
    if (mode !== "team") throw new StudioError(404, "NOT_FOUND", "Team mode is not enabled.");
    const store = await authStorePromise!;
    const body = AuthLoginRequestSchema.parse(await jsonBody(c));
    if (store.isSetupRequired()) {
      throw new StudioError(409, "AUTH_SETUP_REQUIRED", "Create an Admin account first.");
    }
    const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "127.0.0.1";
    const limit = rateLimiter.check(ip, body.username);
    if (!limit.allowed) {
      throw new StudioError(
        429,
        "AUTH_RATE_LIMITED",
        `Too many sign-in attempts. Try again in ${limit.retryAfterSeconds}s.`,
        { details: { retryAfterSeconds: limit.retryAfterSeconds } },
      );
    }
    try {
      const result = await store.login(body.username, body.password);
      rateLimiter.clear(ip, body.username);
      setSessionCookie(c, result.sessionToken);
      return c.json({ user: result.user, csrfToken: result.csrfToken });
    } catch (error) {
      if (error instanceof StudioError && error.code === "AUTH_INVALID_CREDENTIALS") {
        rateLimiter.recordFailure(ip, body.username);
      }
      throw error;
    }
  });
  api.post("/auth/logout", async (c) => {
    if (mode !== "team") throw new StudioError(404, "NOT_FOUND", "Team mode is not enabled.");
    const store = await authStorePromise!;
    await store.logout(readCookie(c.req.raw.headers, SESSION_COOKIE));
    setSessionCookie(c, "", 0);
    return c.body(null, 204);
  });
  api.patch("/auth/me", async (c) => {
    if (mode !== "team") throw new StudioError(404, "NOT_FOUND", "Team mode is not enabled.");
    const store = await authStorePromise!;
    const body = AuthMePatchRequestSchema.parse(await jsonBody(c));
    const user = await store.updateSelf(c.get("authUser")!.id, body, c.get("authSession")!.id);
    return c.json({ user });
  });
  api.get("/team/users", requireAdmin, async (c) => {
    if (mode !== "team") throw new StudioError(404, "NOT_FOUND", "Team mode is not enabled.");
    const store = await authStorePromise!;
    return c.json({ users: store.listUsers() });
  });
  api.post("/team/users", requireAdmin, async (c) => {
    if (mode !== "team") throw new StudioError(404, "NOT_FOUND", "Team mode is not enabled.");
    const store = await authStorePromise!;
    const body = CreateTeamUserRequestSchema.parse(await jsonBody(c));
    return c.json({ user: await store.createUser(body) }, 201);
  });
  api.patch("/team/users/:userId", requireAdmin, async (c) => {
    if (mode !== "team") throw new StudioError(404, "NOT_FOUND", "Team mode is not enabled.");
    const store = await authStorePromise!;
    const body = UpdateTeamUserRequestSchema.parse(await jsonBody(c));
    return c.json({ user: await store.updateUser(c.req.param("userId")!, body) });
  });
  // US-36: per-deck access control lists.
  api.get("/auth/decks/access", requireAdmin, async (c) => {
    if (mode !== "team") throw new StudioError(404, "NOT_FOUND", "Team mode is not enabled.");
    const store = await authStorePromise!;
    return c.json({ deckAccess: store.listDeckAccess() });
  });
  api.put("/auth/decks/:id/access", requireAdmin, async (c) => {
    if (mode !== "team") throw new StudioError(404, "NOT_FOUND", "Team mode is not enabled.");
    const deckId = c.req.param("id")!;
    await findDeck(options.workspace, deckId);
    const rule = DeckAccessRuleSchema.parse(await jsonBody(c));
    const store = await authStorePromise!;
    return c.json({ deckId, rule: await store.setDeckAccess(deckId, rule) });
  });

  // US-11: settings and the local LLM.
  api.get("/settings", requireEditor, async (c) => {
    const current = (await settingsStore).current();
    if (mode === "team" && c.get("authUser")?.role === "member") {
      return c.json(redactSettingsForMember(current));
    }
    return c.json(maskSettings(current));
  });
  api.put("/settings", requireAdmin, async (c) => {
    const patch = SettingsPatchSchema.parse(await jsonBody(c));
    return c.json(maskSettings(await (await settingsStore).update(patch)));
  });
  // US-21: paid providers. Responses carry the key only as a hint; task models are never touched.
  api.post("/providers", requireAdmin, async (c) =>
    c.json(await addProvider(await settingsStore, CreateProviderRequestSchema.parse(await jsonBody(c))), 201),
  );
  api.patch("/providers/:id", requireAdmin, async (c) =>
    c.json(
      await updateProvider(
        await settingsStore,
        c.req.param("id")!,
        UpdateProviderRequestSchema.parse(await jsonBody(c)),
      ),
    ),
  );
  api.delete("/providers/:id", requireAdmin, async (c) => {
    await removeProvider(await settingsStore, c.req.param("id")!);
    return c.body(null, 204);
  });
  api.post("/llm/models", requireAdmin, async (c) =>
    c.json(
      await listModels(
        LlmModelsRequestSchema.parse(await jsonBody(c)),
        await settingsStore,
        llmProvider,
        c.req.raw.signal,
      ),
    ),
  );
  api.post("/llm/test", requireAdmin, async (c) =>
    c.json(
      await testConnection(
        LlmTestRequestSchema.parse(await jsonBody(c)),
        await settingsStore,
        llmProvider,
        c.req.raw.signal,
      ),
    ),
  );
  // US-25: session token totals per paid provider (reset on restart).
  api.get("/usage", requireEditor, (c) => c.json(usageMeter.view()));
  // US-12: AI rewrite and proposals.
  api.post("/ai/rewrite", requireEditor, async (c) => {
    const request = RewriteRequestSchema.parse(await jsonBody(c));
    await requireDeckAccess(c, request.deckId);
    const { llm, provider, task, providerInfo: info, failure, usage } = await configuredLlm("rewrite");
    const prepared = await prepareRewrite(options.workspace, request);
    return sseTask(
      c.req.raw,
      (context) => runRewrite(context, prepared, request, { provider, llm, store: proposals, log }),
      { log, baseUrl: llm.baseUrl, model: llm.model, task, scrub, provider: info, failure, usage },
    );
  });
  // US-13: generate a deck. Checks that can answer with plain JSON run before the stream opens.
  api.post("/ai/generate-deck", requireEditor, async (c) => {
    const request = GenerateDeckRequestSchema.parse(await jsonBody(c));
    const { llm, provider, task, providerInfo: info, failure, usage } = await configuredLlm("generate");
    const prepared = await prepareGenerate(options.workspace, request, sources);
    return sseTask(
      c.req.raw,
      (context) =>
        runGenerate(context, options.workspace, request, prepared, {
          provider,
          llm,
          runs: generations,
          sources,
          log,
        }),
      { log, baseUrl: llm.baseUrl, model: llm.model, task, scrub, provider: info, failure, usage },
    );
  });
  api.post("/ai/generate-deck/:runId/save-as", requireEditor, async (c) => {
    const { name } = SaveAsRequestSchema.parse(await jsonBody(c));
    return c.json(await generations.saveAs(options.workspace, c.req.param("runId")!, name), 201);
  });
  // US-14: draft a kit piece. Name checks answer with plain JSON before the stream opens.
  api.post("/ai/draft-kit", requireEditor, async (c) => {
    const request = DraftKitRequestSchema.parse(await jsonBody(c));
    const { llm, provider, task, providerInfo: info, failure, usage } = await configuredLlm("draft");
    const prepared = await prepareDraftKit(options.workspace, options.library, request);
    return sseTask(
      c.req.raw,
      (context) => runDraftKit(context, prepared, request, { provider, llm, store: proposals, log }),
      { log, baseUrl: llm.baseUrl, model: llm.model, task, scrub, provider: info, failure, usage },
    );
  });
  // US-15: chat about a deck. One stream per deck; the session lives in memory only.
  api.post("/ai/chat", requireEditor, async (c) => {
    const request = ChatRequestSchema.parse(await jsonBody(c));
    await requireDeckAccess(c, request.deckId);
    const { llm, provider, task, providerInfo: info, failure, usage } = await configuredLlm("chat");
    await findDeck(options.workspace, request.deckId);
    const session = chats.open(request.deckId, request.sessionId);
    chats.begin(request.deckId);
    return sseTask(
      c.req.raw,
      async (context) => {
        try {
          return await runChat(context, options.workspace, request, session, {
            provider,
            llm,
            sessions: chats,
            store: proposals,
            log,
          });
        } finally {
          chats.end(request.deckId);
        }
      },
      { log, baseUrl: llm.baseUrl, model: llm.model, task, scrub, provider: info, failure, usage },
    );
  });
  api.post("/proposals/:id/apply", requireEditor, async (c) => {
    const { opIds } = ApplyProposalRequestSchema.parse(await jsonBody(c));
    const stored = proposals.get(c.req.param("id")!);
    if (stored.deckId) await requireDeckAccess(c, stored.deckId);
    const apply = () => applyProposal(options.workspace, proposals, c.req.param("id")!, opIds);
    // Kit-only proposals (no deck) change the library, which has no undo (US-17 scope).
    if (!stored.deckId) return c.json(await apply());
    const deck = await findDeck(options.workspace, stored.deckId);
    return c.json(await journal.journaled(deck, () => `AI: ${stored.summary}`, apply, actorKey(c)));
  });
  api.delete("/proposals/:id", requireEditor, (c) => {
    proposals.delete(c.req.param("id")!);
    return c.body(null, 204);
  });
  // US-10: copy and rename media kits.
  api.post("/kits/group/:name/copy", requireEditor, async (c) =>
    c.json(
      await copyGroup(
        options.workspace,
        c.req.param("name")!,
        CopyGroupRequestSchema.parse(await jsonBody(c)),
      ),
      201,
    ),
  );
  // US-20: copy any library or built-in kit piece.
  api.post("/kits/:kind/:name/copy", requireEditor, async (c) =>
    c.json(
      await copyKit(
        options.workspace,
        parseKind(c.req.param("kind")!),
        c.req.param("name")!,
        CopyKitRequestSchema.parse(await jsonBody(c)),
      ),
      201,
    ),
  );
  api.post("/kits/group/:name/rename", requireEditor, async (c) =>
    c.json(
      await renameGroup(
        options.workspace,
        c.req.param("name")!,
        RenameGroupRequestSchema.parse(await jsonBody(c)),
      ),
    ),
  );
  api.post("/kits/:kind", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    return c.json(
      await createKit(options.workspace, kind, CreateKitRequestSchema.parse(await jsonBody(c))),
      201,
    );
  });
  api.put("/kits/:kind/:name", requireEditor, async (c) => {
    const kind = parseKind(c.req.param("kind")!);
    const request = UpdateKitRequestSchema.parse(await jsonBody(c));
    return c.json(await updateKit(options.workspace, kind, c.req.param("name")!, request));
  });
  // US-6, US-33: present and export.
  api.post("/decks/:id/present", async (c) => {
    await requireDeckAccess(c, c.req.param("id"));
    const { slideIndex = 0 } = PresentRequestSchema.parse(await jsonBody(c));
    const deck = await findDeck(options.workspace, c.req.param("id"));
    return c.json(await players.open(c.req.param("id"), deck, slideIndex, { sameOrigin: mode === "team" }));
  });
  api.get("/decks/:id/exports", async (c) => {
    await requireDeckAccess(c, c.req.param("id"));
    return c.json(await exportsInfo(options.workspace, c.req.param("id"), jobs));
  });
  api.post("/decks/:id/exports", async (c) => {
    await requireDeckAccess(c, c.req.param("id"));
    const request = ExportRequestSchema.parse(await jsonBody(c));
    const job = await startExport(options.workspace, c.req.param("id"), request, jobs, services);
    return c.json({ jobId: job.id }, 202);
  });
  /** Knowing a job's ID is not enough: it belongs to a deck or song that the user must have. */
  const requireJob = async (c: Context<Env>, id: string) => {
    const job = jobs.get(id);
    if (!job) throw new StudioError(404, "JOB_NOT_FOUND", "No export with that ID.");
    await requireDeckAccess(c, job.deckId);
    return job;
  };
  api.get("/jobs/:jobId/events", async (c) => {
    const id = c.req.param("jobId");
    await requireJob(c, id);
    // Replays the current state, then streams until the job ends. Closing the stream never stops the job.
    return streamSSE(c, async (stream) => {
      const queue: JobEvent[] = [];
      let wake: (() => void) | null = null;
      const unsubscribe = jobs.subscribe(id, (event) => {
        queue.push(event);
        wake?.();
      });
      stream.onAbort(() => {
        unsubscribe();
        wake?.();
      });
      queue.unshift(...jobs.replay(id));
      try {
        for (;;) {
          while (queue.length) {
            const event = queue.shift()!;
            await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
            if (event.type !== "progress") return;
          }
          if (stream.aborted) return;
          await new Promise<void>((resolve) => (wake = resolve));
          wake = null;
        }
      } finally {
        unsubscribe();
      }
    });
  });
  api.delete("/jobs/:jobId", async (c) => {
    const { id, format } = await requireJob(c, c.req.param("jobId"));
    // Whoever may not start an export may not stop one either.
    if (format === "song" || format === "scene") await requireEditor(c, async () => {});
    return c.json({ job: jobs.cancel(id) });
  });
  // Last: anything else under /api.
  api.all("*", () => {
    throw new StudioError(404, "NOT_FOUND", "No such API route.");
  });
  app.route("/api", api);

  app.get("*", async (c) => {
    const pathname = new URL(c.req.url).pathname;
    // Vite's bundle lives under /assets/. The manifest, worker, and icons install the window.
    // Every other path is a client route (slide IDs end in .md).
    if (pathname.startsWith("/assets/") || installAsset(pathname)) {
      const file = await resolveInside(options.uiDir, decodeURIComponent(pathname.slice(1))).catch(
        () => null,
      );
      const body = file ? await fs.readFile(file).catch(() => null) : null;
      if (!body) return c.text("Not found", 404);
      return new Response(body, {
        headers: {
          "Content-Type": STATIC_TYPES[path.extname(file!)] ?? "application/octet-stream",
          "Cache-Control": "no-cache",
          ...(SOUND_WORKER.test(pathname) ? { "Content-Security-Policy": SOUND_WORKER_CSP } : {}),
        },
      });
    }
    // Client-side routes all get the UI shell, with this launch's token in a meta tag (solo only).
    const shell = await fs.readFile(path.join(options.uiDir, "index.html"), "utf8");
    c.header("Content-Security-Policy", UI_CSP);
    c.header("Cache-Control", "no-store");
    return c.html(shell.replace(TOKEN_PLACEHOLDER, mode === "team" ? "" : options.token));
  });

  app.onError(errorHandler(log, scrub));

  /** Stops player servers and cancels running exports (Studio is shutting down). */
  const shutdown = async () => {
    clearInterval(sweep);
    jobs.cancelAll();
    presentEvents.closeAll();
    await Promise.all([players.closeAll(), songExports.close()]);
    // Undo ends with Studio, so what it kept is of no use any more.
    await clearKept(options.workspace);
  };
  return Object.assign(app, { shutdown, players, jobs, git, presentEvents });
}

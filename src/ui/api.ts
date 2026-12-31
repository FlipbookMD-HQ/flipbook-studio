import {
  HistorySchema,
  UndoResponseSchema,
  DeckAssetsResponseSchema,
  UploadAssetResponseSchema,
  type CreateDeckRequest,
  type CreateSongRequest,
  SaveSongResponseSchema,
  SongDetailSchema,
  AddRecordingResponseSchema,
  AddVideoFileResponseSchema,
  SaveVideoResponseSchema,
  type ExportVideoRequest,
  VideoDetailSchema,
  VideoExportsInfoSchema,
  FinishedVideosSchema,
  type SendVideoRequest,
  SendVideoResponseSchema,
  type VideoTexts,
  type PatchDeckRequest,
  DeckComparisonSchema,
  KitComparisonSchema,
  DeckDetailSchema,
  AddSlideResponseSchema,
  ExportJobSchema,
  KitDocSchema,
  DuplicateDeckResponseSchema,
  type DuplicateDeckRequest,
  type CopyKitRequest,
  KitPreviewResponseSchema,
  RenameGroupResponseSchema,
  SettingsViewSchema,
  ProviderViewSchema,
  type CreateProviderRequest,
  type UpdateProviderRequest,
  LlmModelsResponseSchema,
  LlmTestResponseSchema,
  type SettingsPatch,
  type LlmModelsRequest,
  type LlmTestRequest,
  type CopyGroupRequest,
  type RenameGroupRequest,
  type CreateKitRequest,
  type KitKind,
  type KitScope,
  type UpdateKitRequest,
  ExportsInfoSchema,
  JobEventSchema,
  PresentResponseSchema,
  type ExportRequest,
  type JobEvent,
  PreviewResponseSchema,
  StructureResponseSchema,
  SaveSlideResponseSchema,
  type SlideDraft,
  ErrorEnvelopeSchema,
  TOKEN_HEADER,
  TOKEN_META,
  WorkspaceSchema,
  type ApiError,
  type AiProvider,
  type AiStartEvent,
  type Usage,
  UsageResponseSchema,
  ApplyProposalResponseSchema,
  type RewriteRequest,
  type Proposal,
  type Violation,
  type ChatRequest,
  type DraftKitRequest,
  type GenerateDeckRequest,
  ImportDeckResponseSchema,
  SourceDocumentSchema,
  type ImportDeckRequest,
  VersionsResponseSchema,
  SaveVersionResponseSchema,
  GitInitResponseSchema,
  GitInitLibraryResponseSchema,
  KitVersionsResponseSchema,
  SaveKitVersionResponseSchema,
  KitVersionViewResponseSchema,
  RestoreKitResponseSchema,
  KitUndoResponseSchema,
  RestoreResponseSchema,
  VersionViewResponseSchema,
  SlideRestoreResponseSchema,
  CSRF_HEADER,
  AuthSessionResponseSchema,
  type AuthSessionResponse,
  AuthLoginResponseSchema,
  type AuthLoginRequest,
  type AuthLoginResponse,
  type AuthMePatchRequest,
  type AuthSetupRequest,
  TeamDeckAccessResponseSchema,
  TeamUsersResponseSchema,
  UpdateDeckAccessResponseSchema,
  type DeckAccessRule,
  TeamUserViewSchema,
  type CreateTeamUserRequest,
  type UpdateTeamUserRequest,
  MemberSettingsViewSchema,
  type MemberSettingsView,
  type SettingsView,
} from "../shared/api";
import { z } from "zod";
import { DECK_WRITTEN, isDeckWrite } from "./undo";

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly error: ApiError,
  ) {
    super(error.message);
  }
}

function token(): string {
  return document.querySelector<HTMLMetaElement>(`meta[name="${TOKEN_META}"]`)?.content ?? "";
}

let csrfToken: string | null = null;
let authRedirectHandler: ((target: "/setup" | "/login") => void) | null = null;

export function setCsrfToken(next: string | null): void {
  csrfToken = next;
}

export function setAuthRedirectHandler(handler: ((target: "/setup" | "/login") => void) | null): void {
  authRedirectHandler = handler;
}

function isMutatingMethod(method: string | undefined): boolean {
  const upper = (method ?? "GET").toUpperCase();
  return upper === "POST" || upper === "PUT" || upper === "PATCH" || upper === "DELETE";
}

function buildHeaders(
  method: string | undefined,
  initHeaders?: HeadersInit,
  body?: BodyInit | null,
): Headers {
  const headers = new Headers(initHeaders);
  headers.set(TOKEN_HEADER, token());
  if (csrfToken && isMutatingMethod(method)) {
    headers.set(CSRF_HEADER, csrfToken);
  }
  // A FormData body sets its own multipart content type (with the boundary).
  if (body != null && !(body instanceof FormData) && !headers.has("content-type"))
    headers.set("content-type", "application/json");
  return headers;
}

function handleAuthError(error: ApiError): void {
  if (error.code === "AUTH_SETUP_REQUIRED") {
    csrfToken = null;
    if (authRedirectHandler) authRedirectHandler("/setup");
    else if (typeof window !== "undefined" && window.location.pathname !== "/setup")
      window.location.assign("/setup");
  } else if (error.code === "AUTH_REQUIRED") {
    csrfToken = null;
    if (authRedirectHandler) authRedirectHandler("/login");
    else if (typeof window !== "undefined" && window.location.pathname !== "/login")
      window.location.assign("/login");
  }
}

async function refreshCsrfSession(): Promise<boolean> {
  const res = await fetch("/api/auth/session", { headers: buildHeaders("GET") });
  if (!res.ok) return false;
  const parsed = AuthSessionResponseSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return false;
  csrfToken = parsed.data.csrfToken;
  if (parsed.data.setupRequired) {
    handleAuthError({ code: "AUTH_SETUP_REQUIRED", message: "Create an Admin account first." });
    return false;
  }
  if (parsed.data.mode === "team" && !parsed.data.user) {
    handleAuthError({ code: "AUTH_REQUIRED", message: "Sign in to continue." });
    return false;
  }
  return Boolean(csrfToken);
}

/** Every Studio API call goes through here so it carries the launch token and team CSRF header. */
export async function apiFetch<T>(
  url: string,
  schema: z.ZodType<T>,
  init: RequestInit = {},
  retried = false,
): Promise<T> {
  const headers = buildHeaders(init.method, init.headers, init.body);
  const response = await fetch(url, { ...init, headers });
  const body: unknown = response.status === 204 ? undefined : await response.json().catch(() => null);
  if (!response.ok) {
    const envelope = ErrorEnvelopeSchema.safeParse(body);
    const apiError: ApiError = envelope.success
      ? envelope.data.error
      : { code: "INTERNAL", message: `Request failed with ${response.status}.` };
    if (
      !retried &&
      response.status === 403 &&
      apiError.code === "CSRF_INVALID" &&
      url !== "/api/auth/session" &&
      (await refreshCsrfSession())
    ) {
      return apiFetch(url, schema, init, true);
    }
    handleAuthError(apiError);
    throw new ApiRequestError(response.status, apiError);
  }
  // US-17: any deck write may add an undo step.
  if (isDeckWrite(init.method ?? "GET", url) && typeof window !== "undefined")
    window.dispatchEvent(new Event(DECK_WRITTEN));
  return schema.parse(body);
}

export const getWorkspace = () => apiFetch("/api/workspace", WorkspaceSchema);
export const getDeck = (id: string) => apiFetch(`/api/decks/${encodeURIComponent(id)}`, DeckDetailSchema);
export const patchDeck = (id: string, request: PatchDeckRequest) =>
  apiFetch(`/api/decks/${encodeURIComponent(id)}`, DeckDetailSchema, {
    method: "PATCH",
    body: JSON.stringify(request),
  });

export const createDeck = (request: CreateDeckRequest) =>
  apiFetch("/api/decks", DeckDetailSchema, { method: "POST", body: JSON.stringify(request) });

/**
 * Studio makes a new launch token at every start. A page that was open meanwhile can read the new
 * one from Studio's own page, so unsaved work in a song is not stuck (US-62). Returns whether there
 * was a new one.
 */
async function refreshLaunchToken(): Promise<boolean> {
  const meta = document.querySelector<HTMLMetaElement>(`meta[name="${TOKEN_META}"]`);
  const page = await fetch("/", { cache: "no-store" });
  if (!meta || !page.ok) return false;
  const html = new DOMParser().parseFromString(await page.text(), "text/html");
  const next = html.querySelector<HTMLMetaElement>(`meta[name="${TOKEN_META}"]`)?.content;
  if (!next || next === meta.content) return false;
  meta.content = next;
  return true;
}

async function songFetch<T>(url: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  try {
    return await apiFetch(url, schema, init);
  } catch (error) {
    const refused = error instanceof ApiRequestError && error.error.code === "FORBIDDEN_ORIGIN";
    if (!refused || !(await refreshLaunchToken())) throw error;
    return apiFetch(url, schema, init);
  }
}

const songUrl = (id: string) => `/api/songs/${encodeURIComponent(id)}`;
export const getSong = (id: string) => songFetch(songUrl(id), SongDetailSchema);
export const createSong = (request: CreateSongRequest) =>
  apiFetch("/api/songs", SongDetailSchema, { method: "POST", body: JSON.stringify(request) });
export const saveSong = (id: string, baseHash: string, text: string) =>
  songFetch(songUrl(id), SaveSongResponseSchema, { method: "PUT", body: JSON.stringify({ baseHash, text }) });
export const putSongDraft = (id: string, baseHash: string, text: string) =>
  songFetch(`${songUrl(id)}/draft`, z.undefined(), {
    method: "PUT",
    body: JSON.stringify({ baseHash, text }),
    // Lets a small song's copy finish while the page closes. Browsers refuse larger ones.
    keepalive: text.length < 30_000,
  });
/** US-73: starts an export. `followJob` tells how it goes. */
export const exportSong = (id: string, hash: string) =>
  songFetch(`${songUrl(id)}/export`, z.object({ jobId: z.string() }), {
    method: "POST",
    body: JSON.stringify({ hash }),
  });
/** The song's running or last export. */
export const getSongExport = (id: string) =>
  songFetch(`${songUrl(id)}/export`, z.object({ job: ExportJobSchema.nullable() }));
export const deleteSongDraft = (id: string) =>
  songFetch(`${songUrl(id)}/draft`, z.undefined(), { method: "DELETE" });

const videoUrl = (id: string) => `/api/videos/${encodeURIComponent(id)}`;
/** A picture, character or track of a video. Another `version` makes the browser load it again. */
export const videoFileUrl = (id: string, src: string, version = "") =>
  `${videoUrl(id)}/files/${src.split("/").map(encodeURIComponent).join("/")}?v=${encodeURIComponent(version)}`;
export const getVideo = (id: string) => songFetch(videoUrl(id), VideoDetailSchema);
export const createVideo = (request: CreateSongRequest) =>
  apiFetch("/api/videos", VideoDetailSchema, { method: "POST", body: JSON.stringify(request) });
export const saveVideo = (id: string, texts: VideoTexts) =>
  songFetch(videoUrl(id), SaveVideoResponseSchema, { method: "PUT", body: JSON.stringify(texts) });
export const putVideoDraft = (id: string, texts: VideoTexts) => {
  const body = JSON.stringify(texts);
  return songFetch(`${videoUrl(id)}/draft`, z.undefined(), {
    method: "PUT",
    body,
    keepalive: body.length < 30_000, // See putSongDraft.
  });
};
/** US-90: stores a picture or character in the project, so that a scene can use it. */
export const addVideoFile = (id: string, file: File) => {
  const form = new FormData();
  form.append("file", file);
  return songFetch(`${videoUrl(id)}/files`, AddVideoFileResponseSchema, { method: "POST", body: form });
};
/** US-66: a recording of a song, also when the song belongs to a video. */
export const songFilesUrl = (id: string) => `${songUrl(id)}/files/`;
/** US-66: stores a WAV file in the project, so that the song can play it. */
export const addRecording = (id: string, file: File) => {
  const form = new FormData();
  form.append("file", file);
  return songFetch(`${songUrl(id)}/files`, AddRecordingResponseSchema, { method: "POST", body: form });
};
/** US-88: starts an export of the saved versions. `followJob` tells how it goes. */
export const exportVideo = (id: string, request: ExportVideoRequest) =>
  songFetch(`${videoUrl(id)}/exports`, z.object({ jobId: z.string() }), {
    method: "POST",
    body: JSON.stringify(request),
  });
export const getVideoExports = (id: string) => songFetch(`${videoUrl(id)}/exports`, VideoExportsInfoSchema);
/** US-74: the finished videos, and putting one in a deck. */
export const getVideosToSend = (id: string) => songFetch(`${videoUrl(id)}/send`, FinishedVideosSchema);
export const sendVideo = (id: string, request: SendVideoRequest) =>
  songFetch(`${videoUrl(id)}/send`, SendVideoResponseSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });
export const deleteVideoDraft = (id: string) =>
  songFetch(`${videoUrl(id)}/draft`, z.undefined(), { method: "DELETE" });

export const previewSlide = (
  deckId: string,
  slideId: string,
  draft: SlideDraft | null,
  signal?: AbortSignal,
) =>
  apiFetch(`/api/decks/${encodeURIComponent(deckId)}/preview`, PreviewResponseSchema, {
    method: "POST",
    body: JSON.stringify({ slideId, draft }),
    signal,
  });

export const saveSlide = (deckId: string, slideId: string, baseHash: string, draft: SlideDraft) =>
  apiFetch(
    `/api/decks/${encodeURIComponent(deckId)}/slides/${encodeURIComponent(slideId)}`,
    SaveSlideResponseSchema,
    { method: "PUT", body: JSON.stringify({ baseHash, draft }) },
  );

const deckUrl = (deckId: string) => `/api/decks/${encodeURIComponent(deckId)}`;

export const addSlide = (deckId: string, baseHash: string, afterSlideId: string | null, draft: SlideDraft) =>
  apiFetch(`${deckUrl(deckId)}/slides`, AddSlideResponseSchema, {
    method: "POST",
    body: JSON.stringify({ baseHash, afterSlideId, draft }),
  });

export const deleteSlide = (deckId: string, slideId: string, baseHash: string) =>
  apiFetch(
    `${deckUrl(deckId)}/slides/${encodeURIComponent(slideId)}?baseHash=${encodeURIComponent(baseHash)}`,
    StructureResponseSchema,
    { method: "DELETE" },
  );

export const reorderSlides = (deckId: string, slideIds: string[], baseHash: string) =>
  apiFetch(`${deckUrl(deckId)}/order`, StructureResponseSchema, {
    method: "PUT",
    body: JSON.stringify({ baseHash, slideIds }),
  });

export const presentDeck = (deckId: string, slideIndex: number) =>
  apiFetch(`${deckUrl(deckId)}/present`, PresentResponseSchema, {
    method: "POST",
    body: JSON.stringify({ slideIndex }),
  });

export const getExports = (deckId: string) => apiFetch(`${deckUrl(deckId)}/exports`, ExportsInfoSchema);

export const startExport = (deckId: string, request: ExportRequest) =>
  apiFetch(`${deckUrl(deckId)}/exports`, z.object({ jobId: z.string() }), {
    method: "POST",
    body: JSON.stringify(request),
  });

export const cancelJob = (jobId: string) =>
  apiFetch(`/api/jobs/${encodeURIComponent(jobId)}`, z.object({ job: ExportJobSchema }), {
    method: "DELETE",
  });

/**
 * Follows a job's server-sent events until it ends or `signal` aborts. EventSource can't send
 * the Studio token header, so this reads the stream through fetch.
 */
export async function followJob(
  jobId: string,
  onEvent: (event: JobEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/events`, {
    headers: buildHeaders("GET"),
    signal,
  });
  if (!response.ok || !response.body) {
    const envelope = ErrorEnvelopeSchema.safeParse(await response.json().catch(() => null));
    const apiError = envelope.success
      ? envelope.data.error
      : ({ code: "JOB_NOT_FOUND", message: "The export is gone." } satisfies ApiError);
    handleAuthError(apiError);
    throw new ApiRequestError(response.status, apiError);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) onEvent(JobEventSchema.parse(JSON.parse(data)));
    }
  }
}

const kitUrl = (kind: KitKind, name: string, scope: KitScope, deckId?: string) =>
  `/api/kits/${kind}/${encodeURIComponent(name)}?scope=${scope}${deckId ? `&deckId=${encodeURIComponent(deckId)}` : ""}`;

export const getKit = (kind: KitKind, name: string, scope: KitScope, deckId?: string) =>
  apiFetch(kitUrl(kind, name, scope, deckId), KitDocSchema);

export const createKit = (kind: KitKind, request: CreateKitRequest) =>
  apiFetch(`/api/kits/${kind}`, KitDocSchema, { method: "POST", body: JSON.stringify(request) });

export const updateKit = (kind: KitKind, name: string, request: UpdateKitRequest) =>
  apiFetch(`/api/kits/${kind}/${encodeURIComponent(name)}`, KitDocSchema, {
    method: "PUT",
    body: JSON.stringify(request),
  });

export const previewKit = (
  kind: KitKind,
  request: { source: string; deckId?: string; scope?: "library" | "builtin"; name?: string },
  signal?: AbortSignal,
) =>
  apiFetch(`/api/kits/${kind}/preview`, KitPreviewResponseSchema, {
    method: "POST",
    body: JSON.stringify(request),
    signal,
  });

// US-10: media kits.
export const copyGroup = (name: string, request: CopyGroupRequest) =>
  apiFetch(`/api/kits/group/${encodeURIComponent(name)}/copy`, KitDocSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });
export const renameGroup = (name: string, request: RenameGroupRequest) =>
  apiFetch(`/api/kits/group/${encodeURIComponent(name)}/rename`, RenameGroupResponseSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });

// US-20: duplicate decks and kit pieces.
export const duplicateDeck = (deckId: string, request: DuplicateDeckRequest) =>
  apiFetch(`/api/decks/${deckId}/duplicate`, DuplicateDeckResponseSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });
export const copyKit = (kind: KitKind, name: string, request: CopyKitRequest) =>
  apiFetch(`/api/kits/${kind}/${encodeURIComponent(name)}/copy`, KitDocSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });

// US-11: settings and the local LLM (US-22: Members receive a redacted AI status view).
export const AnySettingsViewSchema = z.union([SettingsViewSchema, MemberSettingsViewSchema]);
export type AnySettingsView = SettingsView | MemberSettingsView;
export const isMemberSettings = (value: AnySettingsView): value is MemberSettingsView =>
  "aiAvailable" in value;
export const getSettings = () => apiFetch("/api/settings", AnySettingsViewSchema);

// US-22: team authentication and user management.
export const getAuthSession = async (): Promise<AuthSessionResponse> => {
  const session = await apiFetch("/api/auth/session", AuthSessionResponseSchema);
  csrfToken = session.csrfToken;
  return session;
};

export const setupAdmin = async (request: AuthSetupRequest): Promise<AuthLoginResponse> => {
  const result = await apiFetch("/api/auth/setup", AuthLoginResponseSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });
  csrfToken = result.csrfToken;
  return result;
};

export const login = async (request: AuthLoginRequest): Promise<AuthLoginResponse> => {
  const result = await apiFetch("/api/auth/login", AuthLoginResponseSchema, {
    method: "POST",
    body: JSON.stringify(request),
  });
  csrfToken = result.csrfToken;
  return result;
};

export const logout = async (): Promise<void> => {
  await apiFetch("/api/auth/logout", z.undefined(), { method: "POST" });
  csrfToken = null;
};

export const updateAuthMe = (request: AuthMePatchRequest) =>
  apiFetch("/api/auth/me", z.object({ user: TeamUserViewSchema }), {
    method: "PATCH",
    body: JSON.stringify(request),
  });

export const getTeamUsers = () => apiFetch("/api/team/users", TeamUsersResponseSchema);
export const getDeckAccess = () => apiFetch("/api/auth/decks/access", TeamDeckAccessResponseSchema);
export const updateDeckAccess = (deckId: string, rule: DeckAccessRule) =>
  apiFetch(`/api/auth/decks/${encodeURIComponent(deckId)}/access`, UpdateDeckAccessResponseSchema, {
    method: "PUT",
    body: JSON.stringify(rule),
  });
export const createTeamUser = (request: CreateTeamUserRequest) =>
  apiFetch("/api/team/users", z.object({ user: TeamUserViewSchema }), {
    method: "POST",
    body: JSON.stringify(request),
  });
export const updateTeamUser = (userId: string, request: UpdateTeamUserRequest) =>
  apiFetch(`/api/team/users/${encodeURIComponent(userId)}`, z.object({ user: TeamUserViewSchema }), {
    method: "PATCH",
    body: JSON.stringify(request),
  });
export const putSettings = (patch: SettingsPatch) =>
  apiFetch("/api/settings", SettingsViewSchema, { method: "PUT", body: JSON.stringify(patch) });
// US-21: paid providers. Responses carry the key only as a hint.
export const createProvider = (request: CreateProviderRequest) =>
  apiFetch("/api/providers", ProviderViewSchema, { method: "POST", body: JSON.stringify(request) });
export const updateProvider = (id: string, request: UpdateProviderRequest) =>
  apiFetch(`/api/providers/${encodeURIComponent(id)}`, ProviderViewSchema, {
    method: "PATCH",
    body: JSON.stringify(request),
  });
export const deleteProvider = (id: string) =>
  apiFetch(`/api/providers/${encodeURIComponent(id)}`, z.undefined(), { method: "DELETE" });
export const listLlmModels = (request: LlmModelsRequest, signal?: AbortSignal) =>
  apiFetch("/api/llm/models", LlmModelsResponseSchema, {
    method: "POST",
    body: JSON.stringify(request),
    signal,
  });
export const testLlm = (request: LlmTestRequest) =>
  apiFetch("/api/llm/test", LlmTestResponseSchema, { method: "POST", body: JSON.stringify(request) });
// US-25: session token totals per paid provider.
export const getUsage = () => apiFetch("/api/usage", UsageResponseSchema);

/** One event of an AI stream (US-12 to US-15). */
export type AiEvent =
  /** US-24: first, where the content goes. */
  | { event: "start"; data: AiStartEvent }
  | { event: "token"; data: { text: string } }
  | { event: "notice"; data: { message: string } }
  | { event: "proposal"; data: Proposal }
  | { event: "slide"; data: { index: number; draft: SlideDraft } }
  | { event: "repair"; data: { round: number; violations: Violation[] } }
  /** US-25: a paid run's tokens so far, as its provider reports them. */
  | { event: "usage"; data: { usage: Usage } }
  | {
      event: "done";
      data: {
        noChange?: boolean;
        deckId?: string;
        violations?: Violation[];
        sessionId?: string;
        model?: string;
        provider?: AiProvider;
        /** US-25: tokens the provider reported, summed over repair rounds; null when none. */
        usage?: Usage | null;
      };
    }
  | { event: "failed"; data: { error: ApiError; provider?: AiProvider; usage?: Usage | null } };

/**
 * POSTs to an AI endpoint and reads its server-sent events until `done` or `failed`. A non-stream
 * error answer (409 LLM_NOT_CONFIGURED, 422…) throws ApiRequestError before any event.
 */
export async function streamAi(
  url: string,
  body: unknown,
  onEvent: (event: AiEvent) => void,
  signal: AbortSignal,
) {
  const response = await fetch(url, {
    method: "POST",
    headers: buildHeaders("POST", { "content-type": "application/json" }),
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || !response.body) {
    const envelope = ErrorEnvelopeSchema.safeParse(await response.json().catch(() => null));
    const apiError: ApiError = envelope.success
      ? envelope.data.error
      : { code: "INTERNAL", message: `Request failed with ${response.status}.` };
    handleAuthError(apiError);
    throw new ApiRequestError(response.status, apiError);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: ?(.*)$/m.exec(block)?.[1] ?? "message";
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      onEvent({ event, data: data ? JSON.parse(data) : null } as AiEvent);
    }
  }
}

export const rewriteSlide = (
  request: RewriteRequest,
  onEvent: (event: AiEvent) => void,
  signal: AbortSignal,
) => streamAi("/api/ai/rewrite", request, onEvent, signal);

export const applyProposal = (id: string, opIds: string[]) =>
  apiFetch(`/api/proposals/${encodeURIComponent(id)}/apply`, ApplyProposalResponseSchema, {
    method: "POST",
    body: JSON.stringify({ opIds }),
  });

export async function discardProposal(id: string): Promise<void> {
  await apiFetch(`/api/proposals/${encodeURIComponent(id)}`, z.undefined(), {
    method: "DELETE",
  });
}

export const generateDeck = (
  request: GenerateDeckRequest,
  onEvent: (event: AiEvent) => void,
  signal: AbortSignal,
) => streamAi("/api/ai/generate-deck", request, onEvent, signal);

export const draftKit = (request: DraftKitRequest, onEvent: (event: AiEvent) => void, signal: AbortSignal) =>
  streamAi("/api/ai/draft-kit", request, onEvent, signal);

export const chatDeck = (request: ChatRequest, onEvent: (event: AiEvent) => void, signal: AbortSignal) =>
  streamAi("/api/ai/chat", request, onEvent, signal);

export const saveGeneratedDeck = (runId: string, name: string) =>
  apiFetch(`/api/ai/generate-deck/${encodeURIComponent(runId)}/save-as`, z.object({ deckId: z.string() }), {
    method: "POST",
    body: JSON.stringify({ name }),
  });

// US-18: start a deck from an uploaded file.
export const uploadSource = (file: File) => {
  const form = new FormData();
  form.append("file", file);
  return apiFetch("/api/sources", z.object({ source: SourceDocumentSchema }), { method: "POST", body: form });
};
export const importDeck = (request: ImportDeckRequest) =>
  apiFetch("/api/decks/import", ImportDeckResponseSchema, { method: "POST", body: JSON.stringify(request) });

// US-16: deck images.
const assetsUrl = (deckId: string) => `/api/decks/${encodeURIComponent(deckId)}/assets`;
export const listAssets = (deckId: string) => apiFetch(assetsUrl(deckId), DeckAssetsResponseSchema);
export const uploadAsset = (deckId: string, file: File) => {
  const form = new FormData();
  form.append("file", file);
  return apiFetch(assetsUrl(deckId), UploadAssetResponseSchema, { method: "POST", body: form });
};
export const deleteAsset = (deckId: string, assetPath: string, force = false) =>
  apiFetch(
    `${assetsUrl(deckId)}/${assetPath
      .replace(/^assets\//, "")
      .split("/")
      .map(encodeURIComponent)
      .join("/")}${force ? "?force=1" : ""}`,
    z.undefined(),
    { method: "DELETE" },
  );
/** The URL an <img> shows a deck image from (Host-checked, no token needed). */
export const assetUrl = (deckId: string, assetPath: string) =>
  `/api/decks/${encodeURIComponent(deckId)}/files/${assetPath.split("/").map(encodeURIComponent).join("/")}`;

// US-17: undo and redo.
export const getHistory = (deckId: string) =>
  apiFetch(`/api/decks/${encodeURIComponent(deckId)}/history`, HistorySchema);
export const undoDeck = (deckId: string, direction: "undo" | "redo") =>
  apiFetch(`/api/decks/${encodeURIComponent(deckId)}/${direction}`, UndoResponseSchema, { method: "POST" });

// US-23: version history (git).
export const getVersions = (deckId: string, before: string | null = null) =>
  apiFetch(
    `${deckUrl(deckId)}/versions${before ? `?before=${encodeURIComponent(before)}` : ""}`,
    VersionsResponseSchema,
  );
export const saveVersion = (deckId: string, note: string) =>
  apiFetch(`${deckUrl(deckId)}/versions`, SaveVersionResponseSchema, {
    method: "POST",
    body: JSON.stringify({ note }),
  });
export const initGit = (deckId: string, at: "deck" | "workspace") =>
  apiFetch("/api/git/init", GitInitResponseSchema, { method: "POST", body: JSON.stringify({ deckId, at }) });
export const initLibraryGit = () =>
  apiFetch("/api/git/init", GitInitLibraryResponseSchema, {
    method: "POST",
    body: JSON.stringify({ at: "library" }),
  });

// US-29: library kit version history & restore undo/redo.
const libraryKitUrl = (kind: KitKind, name: string) =>
  `/api/kits/library/${encodeURIComponent(kind)}/${encodeURIComponent(name)}`;
export const getKitVersions = (kind: KitKind, name: string, before: string | null = null) =>
  apiFetch(
    `${libraryKitUrl(kind, name)}/versions${before ? `?before=${encodeURIComponent(before)}` : ""}`,
    KitVersionsResponseSchema,
  );
export const saveKitVersion = (kind: KitKind, name: string, note: string) =>
  apiFetch(`${libraryKitUrl(kind, name)}/versions`, SaveKitVersionResponseSchema, {
    method: "POST",
    body: JSON.stringify({ note }),
  });
export const getKitVersionView = (kind: KitKind, name: string, sha: string) =>
  apiFetch(`${libraryKitUrl(kind, name)}/versions/${encodeURIComponent(sha)}`, KitVersionViewResponseSchema);
export const restoreKitVersion = (
  kind: KitKind,
  name: string,
  sha: string,
  expectHead: string,
  forceDiscard = false,
) =>
  apiFetch(
    `${libraryKitUrl(kind, name)}/versions/${encodeURIComponent(sha)}/restore`,
    RestoreKitResponseSchema,
    {
      method: "POST",
      body: JSON.stringify({ expectHead, ...(forceDiscard ? { forceDiscard: true } : {}) }),
    },
  );
export const getKitUndoHistory = (kind: KitKind, name: string) =>
  apiFetch(`${libraryKitUrl(kind, name)}/history`, HistorySchema);
export const undoKit = (kind: KitKind, name: string, direction: "undo" | "redo") =>
  apiFetch(`${libraryKitUrl(kind, name)}/${direction}`, KitUndoResponseSchema, { method: "POST" });

// US-26: restore a whole deck from a version, or discard its changes.
export const restoreDeck = (deckId: string, sha: string, expectHead: string) =>
  apiFetch(`${deckUrl(deckId)}/versions/${encodeURIComponent(sha)}/restore`, RestoreResponseSchema, {
    method: "POST",
    body: JSON.stringify({ expectHead }),
  });
export const discardDeck = (deckId: string, expectHead: string) =>
  apiFetch(`${deckUrl(deckId)}/discard`, RestoreResponseSchema, {
    method: "POST",
    body: JSON.stringify({ expectHead }),
  });

// US-27: a past version's slides, a slide's preview (HTML for a sandboxed srcdoc frame), and
// restoring one slide.
export const getVersionView = (deckId: string, sha: string) =>
  apiFetch(`${deckUrl(deckId)}/versions/${encodeURIComponent(sha)}`, VersionViewResponseSchema);
const versionSlideUrl = (deckId: string, sha: string, slideId: string) =>
  `${deckUrl(deckId)}/versions/${encodeURIComponent(sha)}/slides/${encodeURIComponent(slideId)}`;
async function fetchHtmlPreview(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: buildHeaders("GET"),
  });
  if (!response.ok) {
    const envelope = ErrorEnvelopeSchema.safeParse(await response.json().catch(() => null));
    const apiError: ApiError = envelope.success
      ? envelope.data.error
      : { code: "INTERNAL", message: `Request failed with ${response.status}.` };
    handleAuthError(apiError);
    throw new ApiRequestError(response.status, apiError);
  }
  return response.text();
}
export const getVersionPreview = (deckId: string, sha: string, slideId: string): Promise<string> =>
  fetchHtmlPreview(`${versionSlideUrl(deckId, sha, slideId)}/preview`);
export const getLiveSlidePreview = (deckId: string, slideId: string): Promise<string> =>
  fetchHtmlPreview(`${deckUrl(deckId)}/slides/${encodeURIComponent(slideId)}/preview`);
export const restoreSlide = (deckId: string, sha: string, slideId: string) =>
  apiFetch(`${versionSlideUrl(deckId, sha, slideId)}/restore`, SlideRestoreResponseSchema, {
    method: "POST",
  });

// US-28: compare two deck versions side by side.
export const compareVersions = (deckId: string, from: string, to = "now") =>
  apiFetch(
    `${deckUrl(deckId)}/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    DeckComparisonSchema,
  );

// US-35: compare two library kit versions side by side.
export const compareKitVersions = (kind: KitKind, name: string, from: string, to = "now") =>
  apiFetch(
    `${libraryKitUrl(kind, name)}/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    KitComparisonSchema,
  );

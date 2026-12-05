import crypto from "node:crypto";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import {
  assetMime,
  bandHtml,
  counterHtml,
  counterNumbers,
  playerOrnament,
  rewriteThemeUrls,
  startServer,
  surfaceCss,
  type Presentation,
  type ServerInstance,
} from "@flipbook-md/core";
import { z } from "zod";
import { CSRF_HEADER } from "../shared/api.js";
import type { DeckEntry } from "./workspace.js";
import { deckFile, findDeck, loadDeck } from "./decks.js";
import { StudioError } from "./errors.js";

const require = createRequire(import.meta.url);
const corePublicDir = path.join(path.dirname(require.resolve("@flipbook-md/core/package.json")), "public");

export const PLAYER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self' data: https: http:; img-src 'self' data: https: http:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

const PLAYER_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": PLAYER_CSP,
  "Cache-Control": "no-store",
} as const;

function playbackInterval(presentation: Presentation): number {
  const value = Number(presentation.playback?.interval);
  if (!Number.isFinite(value) || value <= 0 || value > 600) return 5;
  return value;
}

function rebasePresentationFiles(text: string | null | undefined, base: string): string {
  return String(text ?? "")
    .split("/presentation-file/")
    .join(`${base}/presentation-file/`);
}

function rewritePlayerHtml(html: string, base: string): string {
  return html
    .replaceAll('href="/styles.css"', `href="${base}/styles.css"`)
    .replaceAll('src="/app.js"', `src="${base}/app.js"`)
    .replaceAll('href="/announcer"', `href="${base}/announcer"`)
    .replaceAll('href="/"', `href="${base}/"`);
}

function rewritePlayerJs(js: string, base: string, csrfToken?: string | null): string {
  let out = js
    .replaceAll('"/slide.css"', `"${base}/slide.css"`)
    .replaceAll('"/templates.css"', `"${base}/templates.css"`)
    .replaceAll('"/presentation.css"', `"${base}/presentation.css"`)
    .replaceAll('"/api/presentation"', `"${base}/api/presentation"`)
    .replaceAll('"/api/present-events"', `"${base}/events"`)
    .replaceAll('"/api/qa"', `"${base}/qa"`);
  if (csrfToken) {
    out = out.replaceAll(
      'headers: { "Content-Type": "application/json" }',
      `headers: { "Content-Type": "application/json", ${JSON.stringify(CSRF_HEADER)}: ${JSON.stringify(csrfToken)} }`,
    );
  }
  return out;
}

function playerResponse(body: string | Uint8Array, contentType: string): Response {
  return new Response(body as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      ...PLAYER_HEADERS,
    },
  });
}

/**
 * Serves `@flipbook-md/core`'s Audience Player and Presenter View under Studio's own origin
 * (`/present/:deckId/*`), so `--team` mode works over LAN/VPN without loopback-only ports (D52).
 */
export async function servePresentAsset(
  workspace: string,
  deckId: string,
  subPath: string,
  fileCsp: string,
  csrfToken?: string | null,
): Promise<Response> {
  const base = `/present/${encodeURIComponent(deckId)}`;

  if (subPath === "" || subPath === "/" || subPath === "/index.html") {
    await findDeck(workspace, deckId);
    const html = await fs.readFile(path.join(corePublicDir, "index.html"), "utf8");
    return playerResponse(rewritePlayerHtml(html, base), "text/html; charset=utf-8");
  }

  if (subPath === "/announcer" || subPath === "/announcer/") {
    await findDeck(workspace, deckId);
    const html = await fs.readFile(path.join(corePublicDir, "announcer.html"), "utf8");
    return playerResponse(rewritePlayerHtml(html, base), "text/html; charset=utf-8");
  }

  if (subPath === "/app.js") {
    const js = await fs.readFile(path.join(corePublicDir, "app.js"), "utf8");
    return playerResponse(rewritePlayerJs(js, base, csrfToken), "text/javascript; charset=utf-8");
  }

  if (subPath === "/styles.css" || subPath === "/slide.css") {
    const css = await fs.readFile(path.join(corePublicDir, subPath.slice(1)), "utf8");
    return playerResponse(css, "text/css; charset=utf-8");
  }

  if (subPath === "/api/presentation") {
    const deck = await findDeck(workspace, deckId);
    const { presentation } = await loadDeck(deck);
    const numbers = counterNumbers(presentation.slides);
    const ornament = playerOrnament(presentation.chrome?.counter?.ornament);
    const payload = {
      title: presentation.title,
      theme: presentation.theme,
      startSlide: null,
      eventsUrl: `${base}/events`,
      qaUrl: `${base}/qa`,
      capabilities: { events: true, qa: true, remote: true },
      group: presentation.group ?? null,
      style: presentation.style ?? null,
      chromeHtml: presentation.chrome
        ? {
            header: rebasePresentationFiles(bandHtml(presentation.chrome.header, "header"), base),
            footer: rebasePresentationFiles(bandHtml(presentation.chrome.footer, "footer"), base),
          }
        : null,
      playback: {
        interval: playbackInterval(presentation),
        transition: presentation.playback?.transition ?? { type: "none", duration: 0.4 },
      },
      slides: presentation.slides.map((slide, index) => ({
        index: slide.index,
        source: slide.source,
        title: slide.title,
        template: slide.template,
        html: rebasePresentationFiles(slide.html, base),
        notesHtml: slide.notesHtml || "",
        type: slide.type,
        layout: slide.layout ?? null,
        role: slide.role ?? null,
        density: slide.density ?? null,
        showCounter: Boolean(slide.showCounter),
        counterHtml: numbers[index]
          ? counterHtml(presentation.chrome!.counter, numbers[index]!, ornament)
          : "",
      })),
    };
    return playerResponse(JSON.stringify(payload), "application/json; charset=utf-8");
  }

  if (subPath === "/templates.css") {
    const deck = await findDeck(workspace, deckId);
    const { presentation } = await loadDeck(deck);
    return playerResponse(surfaceCss(presentation, ".slide-root"), "text/css; charset=utf-8");
  }

  if (subPath === "/presentation.css") {
    const deck = await findDeck(workspace, deckId);
    const { presentation } = await loadDeck(deck);
    const css = rebasePresentationFiles(rewriteThemeUrls(presentation.themeCss ?? ""), base);
    return playerResponse(css, "text/css; charset=utf-8");
  }

  if (subPath.startsWith("/presentation-file/")) {
    const raw = subPath.slice("/presentation-file/".length);
    let relative: string;
    try {
      relative = decodeURIComponent(raw);
    } catch {
      throw new StudioError(403, "PATH_OUTSIDE_ROOT", "File is outside the workspace.", { path: raw });
    }
    const file = await deckFile(workspace, deckId, relative);
    const type = assetMime(file) ?? "application/octet-stream";
    return new Response(await fs.readFile(file), {
      status: 200,
      headers: {
        "Content-Type": type,
        "Content-Security-Policy": fileCsp,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

/**
 * One core player server per deck, on a free loopback port in solo mode, or same-origin
 * `/present/:deckId/` URLs in team mode (D52). The server re-reads the deck on every request,
 * so a saved edit shows after the player reloads. Servers close with Studio.
 */
export class PlayerRegistry {
  private readonly servers = new Map<string, Promise<ServerInstance>>();

  async open(
    id: string,
    deck: DeckEntry,
    slideIndex: number,
    options: { sameOrigin?: boolean } = {},
  ): Promise<{ url: string; announcerUrl: string }> {
    const { violations } = await loadDeck(deck);
    if (violations.length) {
      throw new StudioError(422, "BLUEPRINT_FAILED", "Fix the blueprint issues before presenting.", {
        details: { violations },
      });
    }
    if (options.sameOrigin) {
      const base = `/present/${encodeURIComponent(id)}`;
      return { url: `${base}/?slide=${slideIndex + 1}`, announcerUrl: `${base}/announcer` };
    }
    let server = this.servers.get(id);
    if (!server) {
      server = startServer(async () => (await loadDeck(deck)).presentation);
      this.servers.set(id, server);
      server.catch(() => this.servers.delete(id));
    }
    const { url } = await server;
    return { url: `${url}/?slide=${slideIndex + 1}`, announcerUrl: `${url}/announcer` };
  }

  get size(): number {
    return this.servers.size;
  }

  async closeAll(): Promise<void> {
    const running = [...this.servers.values()];
    this.servers.clear();
    await Promise.all(running.map(async (server) => (await server.catch(() => null))?.close()));
  }
}

export type QaStatus = "open" | "highlighted" | "answered" | "dismissed";

export interface QaItem {
  id: string;
  author: string;
  text: string;
  status: QaStatus;
  createdAt: number;
}

export type PresentEvent =
  | { tab?: string; type: "laser"; active: boolean; x?: number; y?: number }
  | { tab?: string; type: "goto" | "play"; index: number; playing?: boolean }
  | { tab?: string; type: "qa-submit" | "qa-update"; item: QaItem }
  | { tab?: string; type: "qa-sync"; items: QaItem[] };

const MAX_QA_ITEMS = 100;
const MAX_QA_TEXT_LENGTH = 280;
const MAX_QA_AUTHOR_LENGTH = 60;
const MAX_QA_ID_LENGTH = 64;

/** Strips control characters and angle brackets, normalizes whitespace, and bounds length. */
export function sanitizePlainText(raw: string, maxLength: number): string {
  let cleaned = "";
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    cleaned += code < 0x20 || code === 0x7f || ch === "<" || ch === ">" ? " " : ch;
  }
  return cleaned.replace(/\s+/g, " ").trim().slice(0, maxLength).trim();
}

function sanitizeQaId(raw?: string): string {
  if (typeof raw === "string") {
    const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, MAX_QA_ID_LENGTH);
    if (cleaned.length > 0) return cleaned;
  }
  return `qa-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
}

interface Subscriber {
  listener: (event: PresentEvent) => void;
  onClose?: () => void;
}

/**
 * In-memory SSE relay and Q&A queue per deck for `--team` mode `/present/:deckId/events`
 * and `/present/:deckId/qa` (D55).
 */
export class PresentEventBus {
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private readonly qaQueues = new Map<string, QaItem[]>();

  subscribe(deckId: string, listener: (event: PresentEvent) => void, onClose?: () => void): () => void {
    let set = this.subscribers.get(deckId);
    if (!set) {
      set = new Set();
      this.subscribers.set(deckId, set);
    }
    const entry: Subscriber = { listener, onClose };
    set.add(entry);
    return () => {
      set?.delete(entry);
      if (set && set.size === 0) this.subscribers.delete(deckId);
    };
  }

  publish(deckId: string, event: PresentEvent): void {
    const set = this.subscribers.get(deckId);
    if (!set) return;
    for (const sub of [...set]) {
      try {
        sub.listener(event);
      } catch {
        set.delete(sub);
      }
    }
  }

  listQa(deckId: string): QaItem[] {
    return (this.qaQueues.get(deckId) ?? []).map((item) => ({ ...item }));
  }

  addQaItem(deckId: string, input: { id?: string; author?: string; text: string }): QaItem {
    const text = sanitizePlainText(input.text, MAX_QA_TEXT_LENGTH);
    if (!text) {
      throw new StudioError(400, "VALIDATION_FAILED", "Question text is required.");
    }
    const author = sanitizePlainText(input.author ?? "", MAX_QA_AUTHOR_LENGTH) || "Audience";
    const item: QaItem = {
      id: sanitizeQaId(input.id),
      author,
      text,
      status: "open",
      createdAt: Date.now(),
    };
    let queue = this.qaQueues.get(deckId);
    if (!queue) {
      queue = [];
      this.qaQueues.set(deckId, queue);
    }
    const existingIdx = queue.findIndex((entry) => entry.id === item.id);
    if (existingIdx >= 0) {
      queue[existingIdx] = item;
    } else {
      queue.unshift(item);
      while (queue.length > MAX_QA_ITEMS) {
        let dropIdx = -1;
        for (let i = queue.length - 1; i >= 0; i -= 1) {
          if (queue[i]!.status !== "highlighted") {
            dropIdx = i;
            break;
          }
        }
        queue.splice(dropIdx >= 0 ? dropIdx : queue.length - 1, 1);
      }
    }
    return { ...item };
  }

  updateQaStatus(deckId: string, itemId: string, status: QaStatus): QaItem {
    const queue = this.qaQueues.get(deckId);
    const item = queue?.find((entry) => entry.id === itemId);
    if (!item) {
      throw new StudioError(404, "NOT_FOUND", "Question not found.");
    }
    if (status === "highlighted" && queue) {
      for (const entry of queue) {
        if (entry.id !== itemId && entry.status === "highlighted") {
          entry.status = "open";
        }
      }
    }
    item.status = status;
    return { ...item };
  }

  closeAll(): void {
    for (const set of this.subscribers.values()) {
      for (const sub of set) {
        try {
          sub.onClose?.();
        } catch {
          // Ignore errors closing subscribers on shutdown.
        }
      }
    }
    this.subscribers.clear();
  }
}

export const QaStatusSchema = z.enum(["open", "highlighted", "answered", "dismissed"]);

const LaserEventSchema = z
  .object({
    tab: z.string().max(64).optional(),
    type: z.literal("laser"),
    active: z.boolean(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.active && (val.x === undefined || val.y === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Laser coordinates x and y are required when active.",
      });
    }
  });

const SlideSyncEventSchema = z.object({
  tab: z.string().max(64).optional(),
  type: z.enum(["goto", "play"]),
  index: z.number().int().min(0),
  playing: z.boolean().optional(),
});

export function parsePresentEvent(body: unknown): PresentEvent {
  const parsed = z.union([LaserEventSchema, SlideSyncEventSchema]).parse(body);
  if (parsed.type === "laser") {
    return {
      ...(parsed.tab ? { tab: parsed.tab } : {}),
      type: "laser",
      active: parsed.active,
      ...(parsed.active
        ? {
            x: Math.max(0, Math.min(1, parsed.x!)),
            y: Math.max(0, Math.min(1, parsed.y!)),
          }
        : {}),
    };
  }
  return parsed;
}

export const QaPostSchema = z.union([
  z.object({
    action: z.literal("qa-update"),
    tab: z.string().max(64).optional(),
    item: z.object({
      id: z.string().min(1).max(MAX_QA_ID_LENGTH),
      status: QaStatusSchema,
    }),
  }),
  z.object({
    action: z.literal("qa-submit").optional(),
    tab: z.string().max(64).optional(),
    item: z
      .object({
        id: z.string().max(MAX_QA_ID_LENGTH).optional(),
        author: z.string().optional(),
        text: z.string(),
      })
      .optional(),
    author: z.string().optional(),
    text: z.string().optional(),
  }),
]);

export const QaPatchSchema = z.object({
  status: QaStatusSchema,
});

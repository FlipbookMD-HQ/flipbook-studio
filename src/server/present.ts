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

function rewritePlayerJs(js: string, base: string): string {
  return js
    .replaceAll('"/slide.css"', `"${base}/slide.css"`)
    .replaceAll('"/templates.css"', `"${base}/templates.css"`)
    .replaceAll('"/presentation.css"', `"${base}/presentation.css"`)
    .replaceAll('"/api/presentation"', `"${base}/api/presentation"`);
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
    return playerResponse(rewritePlayerJs(js, base), "text/javascript; charset=utf-8");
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

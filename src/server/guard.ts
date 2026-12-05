import crypto from "node:crypto";
import { TOKEN_HEADER } from "../shared/api.js";
import { StudioError } from "./errors.js";

/** A fresh 32-byte launch token. It lives only in memory and in the served index.html. */
export function createToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** Constant-time token comparison. Exported on an object so tests can spy on it. */
export const compare = {
  timingSafeEqual: (a: Buffer, b: Buffer): boolean => crypto.timingSafeEqual(a, b),
};

export function tokenMatches(expected: string, given: string | undefined | null): boolean {
  if (!given) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(given, "utf8");
  // timingSafeEqual needs equal lengths; compare against itself so the call still happens.
  if (a.length !== b.length) {
    compare.timingSafeEqual(a, a);
    return false;
  }
  return compare.timingSafeEqual(a, b);
}

export function allowedHosts(port: number): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

function forbidden(message: string): never {
  throw new StudioError(403, "FORBIDDEN_ORIGIN", message);
}

/** Host allowlist: blocks DNS rebinding. Applies to every route, including index.html and files/*. */
export function checkHost(
  headers: Headers,
  port: number,
  boundHost?: string,
  mode: "solo" | "team" = "solo",
): void {
  const host = headers.get("host");
  if (!host) forbidden("Request Host is not this Studio.");
  if (mode === "team" && boundHost) {
    const lower = boundHost.toLowerCase();
    if (lower === "0.0.0.0" || lower === "::") return;
    const allowed = allowedHosts(port);
    allowed.add(`${lower}:${port}`);
    if (lower.includes(":")) allowed.add(`[${lower}]:${port}`);
    if (!allowed.has(host.toLowerCase())) forbidden("Request Host is not this Studio.");
    return;
  }
  if (!allowedHosts(port).has(host.toLowerCase())) forbidden("Request Host is not this Studio.");
}

/** Checks Origin (matching Host) and Sec-Fetch-Site (same-origin or none). */
export function checkOriginAndFetchSite(headers: Headers, allowHttps = false): void {
  const origin = headers.get("origin");
  if (origin != null) {
    let originHost: string;
    try {
      const parsed = new URL(origin);
      const validProtocol = allowHttps
        ? parsed.protocol === "http:" || parsed.protocol === "https:"
        : parsed.protocol === "http:";
      if (!validProtocol) forbidden("Request Origin is not this Studio.");
      originHost = parsed.host.toLowerCase();
    } catch (error) {
      if (error instanceof StudioError) throw error;
      forbidden("Request Origin is not this Studio.");
    }
    if (originHost !== headers.get("host")?.toLowerCase()) forbidden("Request Origin is not this Studio.");
  }
  const site = headers.get("sec-fetch-site");
  if (site != null && site !== "same-origin" && site !== "none")
    forbidden("Cross-site requests are refused.");
}

/** Full /api guard in solo mode: Host, Origin, Sec-Fetch-Site and the launch token. */
export function checkApiRequest(headers: Headers, port: number, token: string): void {
  checkHost(headers, port);
  checkOriginAndFetchSite(headers, false);
  if (!tokenMatches(token, headers.get(TOKEN_HEADER))) forbidden("Missing or wrong Studio token.");
}

/** Extracts a named cookie value from a Cookie header. */
export function readCookie(headers: Headers, name: string): string | null {
  const raw = headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim() || null;
    }
  }
  return null;
}

/** True when the request arrived over HTTPS (directly or via a reverse proxy / HTTPS Origin). */
export function isHttpsRequest(reqUrl: string, headers: Headers): boolean {
  if (reqUrl.startsWith("https://")) return true;
  const proto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (proto === "https") return true;
  if (headers.get("origin")?.startsWith("https://")) return true;
  return false;
}

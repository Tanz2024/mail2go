import { randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "./config";

/**
 * Browser sessions use an HttpOnly cookie (never readable by page scripts) and
 * a double-submit CSRF token. API clients may keep using `Authorization:
 * Bearer`; requests carrying that header don't use cookies at all.
 *
 * The web app reaches the API through its own origin (`/api`, proxied by Next),
 * so both cookies are first-party and SameSite=Lax is enough.
 */

export const SESSION_COOKIE = "unimail_session";
export const CSRF_COOKIE = "unimail_csrf";
export const CSRF_HEADER = "x-csrf-token";
/** Browser clients send this header so login responses omit the raw token. */
export const WEB_CLIENT_HEADER = "x-unimail-client";

type CookieResponse = { cookie(name: string, value: string, opts: Record<string, unknown>): void; clearCookie(name: string, opts: Record<string, unknown>): void };

const base = () => ({ sameSite: "lax", secure: config.cookieSecure, path: "/" });

export function setSessionCookies(res: CookieResponse, token: string, expiresAt: string) {
  const maxAge = Math.max(0, Date.parse(expiresAt) - Date.now());
  res.cookie(SESSION_COOKIE, token, { ...base(), httpOnly: true, maxAge });
  // Readable by the page so it can echo it in the CSRF header.
  res.cookie(CSRF_COOKIE, randomBytes(24).toString("base64url"), { ...base(), httpOnly: false, maxAge });
}

export function clearSessionCookies(res: CookieResponse) {
  res.clearCookie(SESSION_COOKIE, { ...base(), httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...base(), httpOnly: false });
}

/** The names and values come from the client: no prototype to reach, and a value that isn't valid encoding is skipped. */
export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* not ours */ }
  }
  return out;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

type Req = { method: string; originalUrl?: string; url?: string; headers: Record<string, string | string[] | undefined> };

/** Endpoints that don't act on an existing session (signing in, email sign-in codes, resetting a password). */
const CSRF_EXEMPT = /^\/api\/auth\/(login|password-reset\/(request|confirm)|otp\/(request|verify))(\?|$)/;
type Res = { statusCode: number; setHeader(k: string, v: string): void; end(body: string): void };

/**
 * Express middleware: a session cookie becomes the same `Authorization` header
 * the routes already use. State-changing cookie requests must carry a CSRF
 * header matching the CSRF cookie, otherwise they're rejected before routing.
 */
export function cookieSessionMiddleware(req: Req, res: Res, next: () => void) {
  if (req.headers.authorization) return next();
  const cookies = parseCookies(req.headers.cookie as string | undefined);
  const token = cookies[SESSION_COOKIE];
  if (!token) return next();
  const safe = req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" || CSRF_EXEMPT.test(req.originalUrl ?? req.url ?? "");
  if (!safe) {
    const header = req.headers[CSRF_HEADER];
    const expected = cookies[CSRF_COOKIE];
    if (typeof header !== "string" || !expected || !same(header, expected)) {
      res.statusCode = 403;
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ ok: false, error: { code: "FORBIDDEN", message: "Your session couldn't be verified. Refresh the page and try again." } }));
    }
  }
  req.headers.authorization = `Bearer ${token}`;
  next();
}

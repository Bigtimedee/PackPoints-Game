import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import type { Request, Response } from "express";
import { funnelToken } from "./signupFunnel";

export type DirectProviderName = "google" | "apple";

export const APPLE_OAUTH_COOKIE = "packpts_apple_oauth";
const APPLE_COOKIE_MS = 10 * 60 * 1000;
const TICKET_MS = 60 * 1000;

export type AppleOauthCookie = {
  state: string;
  nonce: string;
  returnTo: string | null;
  signupSurface: string | null;
};

export type OauthTicket =
  | { kind: "login"; userId: string; created: boolean; returnTo: string | null; provider: DirectProviderName; providerUserId: string; email: string | null }
  | { kind: "link"; userIds: string[]; returnTo: string | null; provider: DirectProviderName; providerUserId: string; email: string | null };

type TicketRow = { ticket: OauthTicket; stateHash: Buffer | null; expiresAt: number };

const tickets = new Map<string, TicketRow>();

export function resetOauthTicketsForTests(): void {
  tickets.clear();
}

export function directGoogleEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTH_DIRECT_GOOGLE_ENABLED === "true"
    && Boolean(env.GOOGLE_OAUTH_CLIENT_ID)
    && Boolean(env.GOOGLE_OAUTH_CLIENT_SECRET);
}

export function directAppleEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AUTH_DIRECT_APPLE_ENABLED === "true"
    && Boolean(env.APPLE_SERVICES_ID)
    && Boolean(env.APPLE_TEAM_ID)
    && Boolean(env.APPLE_KEY_ID)
    && Boolean(env.APPLE_PRIVATE_KEY);
}

export function googleRedirectUri(env: NodeJS.ProcessEnv = process.env): string {
  return env.GOOGLE_OAUTH_REDIRECT_URI || "https://packpts.com/api/auth/google/callback";
}

export function appleRedirectUri(env: NodeJS.ProcessEnv = process.env): string {
  return env.APPLE_REDIRECT_URI || "https://packpts.com/api/auth/apple/callback";
}

/** Same-site path only. Never a protocol or protocol-relative URL. */
export function safeAuthReturnTo(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.includes("://")) return null;
  if (/[\r\n\0\t]/.test(value)) return null;
  return value.slice(0, 512);
}

export function workosStartFallback(
  provider: "GoogleOAuth" | "AppleOAuth",
  query: Record<string, unknown>,
): string {
  const params = new URLSearchParams();
  params.set("provider", provider);
  const surface = funnelToken(query.signupSurface);
  if (surface) params.set("signupSurface", surface);
  const returnTo = safeAuthReturnTo(query.returnTo);
  if (returnTo) params.set("returnTo", returnTo);
  if (query.linkIntent === "true") params.set("linkIntent", "true");
  return `/api/auth/workos/start?${params.toString()}`;
}

function secret(): string {
  const value = process.env.SESSION_SECRET || "";
  if (!value) throw new Error("SESSION_SECRET is required");
  return value;
}

function sign(body: string): string {
  return createHmac("sha256", secret()).update(body).digest("base64url");
}

export function sealAppleOauthCookie(payload: AppleOauthCookie): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function openAppleOauthCookie(token: string | undefined): AppleOauthCookie | null {
  if (!token || !token.includes(".")) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = sign(body);
  const left = Buffer.from(mac);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as AppleOauthCookie;
    if (!parsed || typeof parsed.state !== "string" || typeof parsed.nonce !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function setAppleOauthCookie(res: Response, payload: AppleOauthCookie): void {
  const secure = process.env.NODE_ENV === "production";
  res.cookie(APPLE_OAUTH_COOKIE, sealAppleOauthCookie(payload), {
    httpOnly: true,
    secure,
    sameSite: "none",
    path: "/api/auth/apple",
    maxAge: APPLE_COOKIE_MS,
  });
}

export function cookieHeaderValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return part.slice(eq + 1).trim();
    }
  }
  return undefined;
}

export function readAppleOauthCookie(req: Request): AppleOauthCookie | null {
  const raw = cookieHeaderValue(req.headers.cookie, APPLE_OAUTH_COOKIE);
  return raw ? openAppleOauthCookie(raw) : null;
}

export function clearAppleOauthCookie(res: Response): void {
  const secure = process.env.NODE_ENV === "production";
  res.clearCookie(APPLE_OAUTH_COOKIE, {
    httpOnly: true,
    secure,
    sameSite: "none",
    path: "/api/auth/apple",
  });
}

export function appleStateHash(state: string): Buffer {
  return createHash("sha256").update(state).digest();
}

export function appleStateMatches(state: string, stateHash: Buffer | null | undefined): boolean {
  if (!stateHash) return false;
  const presented = appleStateHash(state);
  return presented.length === stateHash.length && timingSafeEqual(presented, stateHash);
}

function sweepExpiredTickets(now: number): void {
  for (const [id, row] of tickets) {
    if (row.expiresAt <= now) tickets.delete(id);
  }
}

export function oauthTicketCountForTests(): number {
  return tickets.size;
}

export function issueOauthTicket(ticket: OauthTicket, stateHash: Buffer | null = null, now = Date.now()): string {
  sweepExpiredTickets(now);
  const id = randomBytes(24).toString("base64url");
  tickets.set(id, { ticket, stateHash, expiresAt: now + TICKET_MS });
  return id;
}

export function loadOauthTicket(id: string, now = Date.now()): { ticket: OauthTicket; stateHash: Buffer | null } | null {
  sweepExpiredTickets(now);
  const row = tickets.get(id);
  if (!row) return null;
  return { ticket: row.ticket, stateHash: row.stateHash };
}

export function consumeOauthTicket(id: string, now = Date.now()): OauthTicket | null {
  sweepExpiredTickets(now);
  const row = tickets.get(id);
  tickets.delete(id);
  if (!row || row.expiresAt <= now) return null;
  return row.ticket;
}

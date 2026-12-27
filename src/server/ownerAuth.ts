import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { sql } from "./db";

const COOKIE = "soltape_owner";
const SESSION_MS = 12 * 60 * 60 * 1000;

export function ownerPasswordConfigured(): boolean {
  return (process.env.SOLTAPE_OWNER_PASSWORD?.trim() ?? "") !== "";
}

function ownerPassword(): string {
  return process.env.SOLTAPE_OWNER_PASSWORD?.trim() ?? "";
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function readCookieHeader(raw: string, name: string): string {
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return "";
}

function readCookie(req: Request, name: string): string {
  return readCookieHeader(String(req.headers.cookie ?? ""), name);
}

export function readCookieFromHeader(cookieHeader: string | null, name = COOKIE): string {
  return readCookieHeader(String(cookieHeader ?? ""), name);
}

export function passwordsMatch(candidate: string): boolean {
  const expected = ownerPassword();
  if (!expected || !candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    timingSafeEqual(Buffer.alloc(b.length), b);
    return false;
  }
  return timingSafeEqual(a, b);
}

export function isSameOriginWrite(req: Request): boolean {
  return isSameOriginHeaders({
    site: String(req.headers["sec-fetch-site"] ?? ""),
    origin: String(req.headers.origin ?? ""),
  });
}

export function isSameOriginHeaders(input: { site: string; origin: string }): boolean {
  if (input.site === "same-origin" || input.site === "none") return true;
  if (input.site) return false;
  return input.origin !== "" && input.origin !== "null";
}

export function ownerSessionCookie(token: string): string {
  return `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_MS / 1000)}`;
}

export function clearOwnerSessionCookie(): string {
  return `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}

export async function createOwnerSessionToken(): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await sql("delete from owner_sessions where expires_at < now()");
  await sql(
    "insert into owner_sessions (token_hash, expires_at) values ($1, now() + interval '12 hours')",
    [hashToken(token)],
  );
  return token;
}

export async function deleteOwnerSessionToken(token: string): Promise<void> {
  if (!token) return;
  await sql("delete from owner_sessions where token_hash = $1", [hashToken(token)]);
}

export async function hasOwnerSessionToken(token: string): Promise<boolean> {
  if (!ownerPasswordConfigured() || !token) return false;
  const rows = await sql<{ token_hash: string }>(
    "select token_hash from owner_sessions where token_hash = $1 and expires_at > now()",
    [hashToken(token)],
  );
  return Boolean(rows[0]);
}

export async function createOwnerSession(res: Response): Promise<void> {
  const token = randomBytes(32).toString("hex");
  await sql("delete from owner_sessions where expires_at < now()");
  await sql(
    "insert into owner_sessions (token_hash, expires_at) values ($1, now() + interval '12 hours')",
    [hashToken(token)],
  );
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_MS / 1000)}`,
  );
}

export async function clearOwnerSession(req: Request, res: Response): Promise<void> {
  const token = readCookie(req, COOKIE);
  if (token) {
    await sql("delete from owner_sessions where token_hash = $1", [hashToken(token)]);
  }
  res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

export async function hasOwnerSession(req: Request): Promise<boolean> {
  if (!ownerPasswordConfigured()) return false;
  const token = readCookie(req, COOKIE);
  if (!token) return false;
  const rows = await sql<{ token_hash: string }>(
    "select token_hash from owner_sessions where token_hash = $1 and expires_at > now()",
    [hashToken(token)],
  );
  return Boolean(rows[0]);
}

export async function requireOwnerControl(req: Request, res: Response): Promise<boolean> {
  if (!ownerPasswordConfigured()) {
    res.status(403).json({ error: "Owner controls are locked until the owner password is set." });
    return false;
  }
  if (!isSameOriginWrite(req)) {
    res.status(403).json({ error: "forbidden" });
    return false;
  }
  if (!(await hasOwnerSession(req))) {
    res.status(401).json({ error: "Owner unlock required." });
    return false;
  }
  return true;
}

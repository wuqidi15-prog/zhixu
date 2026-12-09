import crypto from "node:crypto";
import { Algorithm, hash, verify } from "@node-rs/argon2";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "./config.js";
import { db } from "./db.js";

const COOKIE_NAME = "mylist_session";
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function sha256(value: string): string {
  return crypto.createHash("sha256").update(`${config.sessionSecret}:${value}`).digest("hex");
}

export function setupRequired(): boolean {
  return !db.prepare("SELECT 1 FROM account WHERE id = 1").get();
}

export function isLoopbackHost(request: FastifyRequest): boolean {
  const host = request.headers.host?.split(":")[0]?.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

export async function createAccount(username: string, password: string): Promise<void> {
  const passwordHash = await hash(password, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19_456,
    timeCost: 2,
    parallelism: 1
  });
  db.prepare("INSERT INTO account(id, username, password_hash, created_at) VALUES (1, ?, ?, ?)")
    .run(username, passwordHash, new Date().toISOString());
}

export async function verifyCredentials(username: string, password: string): Promise<string | null> {
  const row = db.prepare("SELECT username, password_hash FROM account WHERE id = 1")
    .get() as { username: string; password_hash: string } | undefined;
  if (!row || row.username.toLocaleLowerCase() !== username.trim().toLocaleLowerCase()) return null;
  return await verify(row.password_hash, password) ? row.username : null;
}

export function checkRateLimit(ip: string): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  const state = loginAttempts.get(ip);
  if (!state || state.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + 15 * 60_000 });
    return { allowed: true, retryAfter: 0 };
  }
  state.count += 1;
  if (state.count > 8) return { allowed: false, retryAfter: Math.ceil((state.resetAt - now) / 1000) };
  return { allowed: true, retryAfter: 0 };
}

export function resetRateLimit(ip: string): void {
  loginAttempts.delete(ip);
}

export function issueSession(username: string, request: FastifyRequest, reply: FastifyReply): string {
  const token = crypto.randomBytes(32).toString("base64url");
  const csrfToken = crypto.randomBytes(24).toString("base64url");
  const now = new Date();
  const expires = new Date(now.getTime() + config.sessionDays * 86_400_000);
  db.prepare(
    "INSERT INTO sessions(token_hash, username, csrf_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)"
  ).run(sha256(token), username, csrfToken, now.toISOString(), expires.toISOString());
  reply.setCookie(COOKIE_NAME, token, {
    path: "/",
    httpOnly: true,
    secure: config.production && !isLoopbackHost(request),
    sameSite: "strict",
    expires
  });
  return csrfToken;
}

export function readSession(request: FastifyRequest): { username: string; csrfToken: string } | null {
  const token = request.cookies[COOKIE_NAME];
  if (!token) return null;
  const row = db.prepare(
    "SELECT username, csrf_token, expires_at FROM sessions WHERE token_hash = ?"
  ).get(sha256(token)) as { username: string; csrf_token: string; expires_at: string } | undefined;
  if (!row || row.expires_at < new Date().toISOString()) return null;
  return { username: row.username, csrfToken: row.csrf_token };
}

export function clearSession(request: FastifyRequest, reply: FastifyReply): void {
  const token = request.cookies[COOKIE_NAME];
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  reply.clearCookie(COOKIE_NAME, { path: "/" });
}

export function requireSession(request: FastifyRequest, reply: FastifyReply): { username: string; csrfToken: string } | null {
  const session = readSession(request);
  if (!session) {
    reply.code(401).send({ code: "AUTH_REQUIRED", message: "请先登录" });
    return null;
  }
  return session;
}

export function requireCsrf(request: FastifyRequest, reply: FastifyReply): boolean {
  const session = requireSession(request, reply);
  if (!session) return false;
  const token = request.headers["x-csrf-token"];
  const provided = typeof token === "string" ? Buffer.from(token) : Buffer.alloc(0);
  const expected = Buffer.from(session.csrfToken);
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    reply.code(403).send({ code: "CSRF_INVALID", message: "安全令牌无效，请刷新后重试" });
    return false;
  }
  return true;
}

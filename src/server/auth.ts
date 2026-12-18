import crypto from 'node:crypto';
import type { Context, Next } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { getConfig } from './config.js';

const COOKIE_NAME = 'mystuff_session';
const MAX_AGE_SECONDS = 60 * 60 * 24 * 90; // 90 days

function signToken(pinHash: string, secret: string): string {
  const payload = `v1.${pinHash}`;
  const sig = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function hashPin(pin: string): string {
  return crypto.createHash('sha256').update(pin).digest('hex').slice(0, 16);
}

export function verifySessionToken(token: string | undefined): boolean {
  const cfg = getConfig();
  if (!cfg.pin) return true;
  if (!token) return false;
  const expected = signToken(hashPin(cfg.pin), cfg.cookieSecret);
  if (token.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
}

export function issueSessionCookie(c: Context): void {
  const cfg = getConfig();
  const token = signToken(hashPin(cfg.pin), cfg.cookieSecret);
  const isHttps =
    c.req.header('x-forwarded-proto') === 'https' ||
    c.req.url.startsWith('https://');
  setCookie(c, COOKIE_NAME, token, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Lax',
    path: '/',
    maxAge: MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, COOKIE_NAME, { path: '/' });
}

export function checkPinAttempt(pin: string): boolean {
  const cfg = getConfig();
  if (!cfg.pin) return true;
  const a = Buffer.from(hashPin(pin));
  const b = Buffer.from(hashPin(cfg.pin));
  return crypto.timingSafeEqual(a, b);
}

export function verifyAgentToken(candidate: string | undefined): boolean {
  if (!candidate) return false;
  const cfg = getConfig();
  if (!cfg.agentToken) return false;
  const clean = candidate.replace(/^Bearer\s+/i, '').trim();
  if (clean.length !== cfg.agentToken.length) return false;
  return crypto.timingSafeEqual(
    Buffer.from(clean),
    Buffer.from(cfg.agentToken)
  );
}

export async function authMiddleware(c: Context, next: Next) {
  const authHeader =
    c.req.header('authorization') || c.req.header('x-agent-token');
  if (verifyAgentToken(authHeader)) {
    return next();
  }

  const cfg = getConfig();
  if (!cfg.pin) {
    return next();
  }
  const path = new URL(c.req.url).pathname;
  if (path.startsWith('/api/auth/') || path === '/api/health') {
    return next();
  }
  const token = getCookie(c, COOKIE_NAME);
  if (!verifySessionToken(token)) {
    return c.json({ error: 'Unauthorized', requiresPin: true }, 401);
  }
  return next();
}

import crypto from 'node:crypto';
import { Hono } from 'hono';
import type {
  CompanionSessionInfo,
  CompanionShot,
  CompanionShotKind,
} from '../../shared/types.js';

interface InternalCompanionSession {
  id: string;
  label: string;
  phoneConnected: boolean;
  shots: CompanionShot[];
  createdAt: string;
  updatedAt: string;
  expiresAt: number;
}

const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes
const sessions = new Map<string, InternalCompanionSession>();

function pruneExpired(): void {
  const now = Date.now();
  for (const [id, s] of sessions.entries()) {
    if (s.expiresAt < now) {
      sessions.delete(id);
    }
  }
}

function toPublicInfo(s: InternalCompanionSession): CompanionSessionInfo {
  return {
    id: s.id,
    label: s.label,
    phoneConnected: s.phoneConnected,
    shotCount: s.shots.length,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

export const companionRouter = new Hono();

// Return the most recent active session so an open iPhone PWA can show a 1-tap banner
companionRouter.get('/active', (c) => {
  pruneExpired();
  let newest: InternalCompanionSession | null = null;
  for (const s of sessions.values()) {
    if (!newest || s.updatedAt > newest.updatedAt) {
      newest = s;
    }
  }
  return c.json({
    session: newest ? toPublicInfo(newest) : null,
  });
});

// Start a new companion camera session from the laptop
companionRouter.post('/sessions', async (c) => {
  pruneExpired();
  const body = (await c.req.json().catch(() => ({}))) as { label?: string };
  const id = 'cam_' + crypto.randomBytes(4).toString('hex');
  const now = new Date().toISOString();

  const session: InternalCompanionSession = {
    id,
    label: (body.label || 'Quick Add on Laptop').trim(),
    phoneConnected: false,
    shots: [],
    createdAt: now,
    updatedAt: now,
    expiresAt: Date.now() + SESSION_TTL_MS,
  };
  sessions.set(id, session);

  return c.json({ session: toPublicInfo(session) }, 201);
});

// Poll session status & retrieve any newly captured shots after `after` index
companionRouter.get('/sessions/:id', (c) => {
  pruneExpired();
  const s = sessions.get(c.req.param('id'));
  if (!s) {
    return c.json({ error: 'Companion session ended or expired' }, 404);
  }
  const after = Number(c.req.query('after') ?? -1);
  const newShots = Number.isFinite(after)
    ? s.shots.filter((shot) => shot.index > after)
    : s.shots;

  return c.json({
    session: toPublicInfo(s),
    shots: newShots,
  });
});

// Mark that the iPhone opened the remote camera screen
companionRouter.post('/sessions/:id/connect', (c) => {
  pruneExpired();
  const s = sessions.get(c.req.param('id'));
  if (!s) {
    return c.json({ error: 'Companion session ended or expired' }, 404);
  }
  s.phoneConnected = true;
  s.updatedAt = new Date().toISOString();
  s.expiresAt = Date.now() + SESSION_TTL_MS;
  return c.json({ session: toPublicInfo(s) });
});

// Push a photo, receipt scan, or barcode from the iPhone to the laptop session
companionRouter.post('/sessions/:id/shots', async (c) => {
  pruneExpired();
  const s = sessions.get(c.req.param('id'));
  if (!s) {
    return c.json({ error: 'Companion session ended or expired' }, 404);
  }

  const body = (await c.req.json()) as {
    kind?: CompanionShotKind;
    base64?: string;
    mimeType?: string;
    originalName?: string;
    barcode?: string;
  };

  const kind: CompanionShotKind = body.kind || 'photo';
  if (kind !== 'barcode' && !body.base64) {
    return c.json({ error: 'Missing image base64 data' }, 400);
  }
  if (kind === 'barcode' && !body.barcode) {
    return c.json({ error: 'Missing barcode value' }, 400);
  }

  const shot: CompanionShot = {
    index: s.shots.length,
    id: 'shot_' + crypto.randomBytes(4).toString('hex'),
    kind,
    base64: body.base64,
    mimeType: body.mimeType || 'image/webp',
    originalName: body.originalName || `iphone_${s.shots.length + 1}.webp`,
    barcode: body.barcode?.trim(),
    createdAt: new Date().toISOString(),
  };

  s.phoneConnected = true;
  s.shots.push(shot);
  s.updatedAt = shot.createdAt;
  s.expiresAt = Date.now() + SESSION_TTL_MS;

  return c.json({
    session: toPublicInfo(s),
    shot: {
      index: shot.index,
      id: shot.id,
      kind: shot.kind,
      originalName: shot.originalName,
      barcode: shot.barcode,
      createdAt: shot.createdAt,
    },
  }, 201);
});

// Close session when laptop finishes or cancels
companionRouter.delete('/sessions/:id', (c) => {
  const existed = sessions.delete(c.req.param('id'));
  return c.json({ closed: existed });
});

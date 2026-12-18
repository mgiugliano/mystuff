import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { getCookie } from 'hono/cookie';
import { getConfig, initConfig } from './config.js';
import {
  authMiddleware,
  checkPinAttempt,
  clearSessionCookie,
  issueSessionCookie,
  verifySessionToken,
} from './auth.js';
import { syncVaultFromDisk } from './vault/sync.js';
import { startVaultWatcher } from './vault/watcher.js';
import { locationsRouter } from './routes/locations.js';
import { itemsRouter } from './routes/items.js';
import { attachmentsRouter } from './routes/attachments.js';
import { tagsRouter } from './routes/tags.js';
import { aiRouter } from './routes/ai.js';
import { syncRouter } from './routes/sync.js';
import { settingsRouter } from './routes/settings.js';
import { companionRouter } from './routes/companion.js';
import {
  directLocalToolExecutor,
  mcpRouter,
  type McpToolName,
} from './mcp/server.js';

const STATIC_MIMES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export function createApp(): Hono {
  const app = new Hono();

  app.get('/api/health', (c) => {
    const cfg = getConfig();
    return c.json({
      ok: true,
      name: 'My Stuff',
      vaultId: cfg.vaultId,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/auth/status', (c) => {
    const cfg = getConfig();
    const token = getCookie(c, 'mystuff_session');
    const authenticated = verifySessionToken(token);
    return c.json({
      authenticated,
      pinEnabled: Boolean(cfg.pin),
    });
  });

  app.post('/api/auth/login', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { pin?: string };
    const pin = String(body.pin || '');
    if (!checkPinAttempt(pin)) {
      return c.json({ error: 'Incorrect PIN or password' }, 401);
    }
    issueSessionCookie(c);
    return c.json({ authenticated: true });
  });

  app.post('/api/auth/logout', (c) => {
    clearSessionCookie(c);
    return c.json({ authenticated: false });
  });

  app.use('/api/*', authMiddleware);
  app.use('/mcp', authMiddleware);
  app.use('/mcp/*', authMiddleware);

  app.route('/mcp', mcpRouter);

  app.post('/api/agent/tool', async (c) => {
    try {
      const body = (await c.req.json()) as {
        tool: McpToolName;
        args?: Record<string, unknown>;
      };
      const result = await directLocalToolExecutor(
        body.tool,
        body.args || {}
      );
      return c.json({ ok: true, result });
    } catch (err) {
      return c.json({ ok: false, error: (err as Error).message }, 400);
    }
  });

  app.route('/api/locations', locationsRouter);
  app.route('/api/items', itemsRouter);
  app.route('/api/attachments', attachmentsRouter);
  app.route('/api/tags', tagsRouter);
  app.route('/api/ai', aiRouter);
  app.route('/api/sync', syncRouter);
  app.route('/api/settings', settingsRouter);
  app.route('/api/companion', companionRouter);

  // Serve built Vite PWA client in single-process mode
  const clientDistDir = path.resolve(process.cwd(), 'dist/client');
  app.get('*', (c) => {
    const reqPath = new URL(c.req.url).pathname;
    if (reqPath.startsWith('/api/')) {
      return c.json({ error: 'API route not found' }, 404);
    }
    if (!fs.existsSync(clientDistDir)) {
      return c.text(
        'My Stuff API is running. Run `npm run build` for production or open http://localhost:5173 in dev mode.',
        200
      );
    }

    const cleanRel = reqPath.replace(/^\/+/, '');
    const candidate = path.resolve(clientDistDir, cleanRel);
    if (
      cleanRel &&
      candidate.startsWith(clientDistDir) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
    ) {
      const ext = path.extname(candidate).toLowerCase();
      const mime = STATIC_MIMES[ext] || 'application/octet-stream';
      const noCache =
        cleanRel === 'sw.js' ||
        cleanRel === 'registerSW.js' ||
        cleanRel === 'index.html';
      return new Response(fs.readFileSync(candidate), {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Cache-Control': noCache
            ? 'no-cache, no-store, must-revalidate'
            : 'public, max-age=31536000, immutable',
        },
      });
    }

    // SPA fallback (supports /t/:code, /locations, /items/:id, /quick-add, etc.)
    const indexHtml = path.join(clientDistDir, 'index.html');
    if (fs.existsSync(indexHtml)) {
      return new Response(fs.readFileSync(indexHtml), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        },
      });
    }

    return c.text('Not found', 404);
  });

  return app;
}

export async function bootServer() {
  const cfg = initConfig();
  const synced = syncVaultFromDisk();
  await startVaultWatcher();
  const app = createApp();

  let boundPort = cfg.port;
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const s = serve(
      {
        fetch: app.fetch,
        port: cfg.port,
        hostname: cfg.host,
      },
      (info) => {
        boundPort = info.port;
        console.log(
          `\n📦 My Stuff running at http://${cfg.host}:${info.port}` +
            `\n   Vault (${cfg.vaultId}): ${cfg.vaultPath} (${synced.locationsLoaded} locations, ${synced.itemsLoaded} items)` +
            `\n   Index cache: ${cfg.vaultCacheDir}/index.sqlite\n`
        );
        resolve(s);
      }
    );
  });

  return { app, server, cfg, port: boundPort };
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  bootServer().catch((err) => {
    console.error('Failed to boot My Stuff server:', err);
    process.exit(1);
  });
}

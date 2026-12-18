import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Hono } from 'hono';
import { getConfig } from '../config.js';

export const attachmentsRouter = new Hono();

const MIME_BY_EXT: Record<string, string> = {
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.heic': 'image/heic',
  '.pdf': 'application/pdf',
};

const EXT_BY_MIME: Record<string, string> = {
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'application/pdf': '.pdf',
};

function safeBasename(name: string): string | null {
  const decoded = decodeURIComponent(name);
  const base = path.basename(decoded);
  if (!base || base !== decoded || base.startsWith('.') || base.includes('..')) {
    return null;
  }
  return base;
}

export function saveBase64Attachment(params: {
  base64: string;
  mimeType?: string;
  originalName?: string;
  prefix?: string;
}): { filename: string; name: string; relativePath: string } {
  const cfg = getConfig();
  const attDir = path.join(cfg.vaultPath, 'attachments');
  fs.mkdirSync(attDir, { recursive: true });

  const origExt = params.originalName
    ? path.extname(params.originalName).toLowerCase()
    : '';
  const ext =
    (params.mimeType && EXT_BY_MIME[params.mimeType.toLowerCase()]) ||
    (origExt && /^[.][a-z0-9]{2,5}$/.test(origExt) ? origExt : '.bin');

  const safePrefix = (params.prefix || 'att').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'att';
  const rand = crypto.randomBytes(5).toString('hex');
  const filename = `${safePrefix}_${Date.now().toString(36)}_${rand}${ext}`;

  const cleanB64 = params.base64.replace(/^data:[^;]+;base64,/, '');
  const buf = Buffer.from(cleanB64, 'base64');
  fs.writeFileSync(path.join(attDir, filename), buf);

  return {
    filename,
    name: params.originalName || filename,
    relativePath: `../attachments/${filename}`,
  };
}

/**
 * Normalizes any raster image buffer (JPEG, PNG, WebP, Apple HEIC/HEIF even if misnamed .png/.jpg,
 * TIFF, BMP, AVIF) into a clean <=1600px WebP buffer using `sharp`, falling back automatically to
 * macOS built-in `/usr/bin/sips` (Apple CoreImage hardware decoder) for HEVC/HEIC containers.
 */
async function convertBufferToWebp(
  rawBuf: Buffer,
  extHint = '.img'
): Promise<Buffer | null> {
  if (rawBuf.length === 0) return null;

  try {
    const sharpMod = await import('sharp');
    const sharpFn = sharpMod.default;
    return await sharpFn(rawBuf)
      .rotate()
      .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    // Fallback to macOS native /usr/bin/sips (decodes Apple HEIC, ProRAW, CMYK, 16-bit PNG, TIFF)
    if (process.platform !== 'darwin' || !fs.existsSync('/usr/bin/sips')) {
      return null;
    }
    const id = crypto.randomBytes(6).toString('hex');
    const safeExt = /^[.][a-z0-9]{2,5}$/i.test(extHint) ? extHint : '.img';
    const tmpIn = path.join(os.tmpdir(), `mystuff_sips_in_${id}${safeExt}`);
    const tmpJpg = path.join(os.tmpdir(), `mystuff_sips_out_${id}.jpg`);
    try {
      fs.writeFileSync(tmpIn, rawBuf);
      execFileSync(
        '/usr/bin/sips',
        ['-Z', '1600', '-s', 'format', 'jpeg', tmpIn, '--out', tmpJpg],
        { stdio: 'ignore', timeout: 15000 }
      );
      if (!fs.existsSync(tmpJpg)) return null;
      const jpgBuf = fs.readFileSync(tmpJpg);
      try {
        const sharpMod = await import('sharp');
        return await sharpMod.default(jpgBuf).webp({ quality: 82 }).toBuffer();
      } catch {
        return jpgBuf;
      }
    } catch {
      return null;
    } finally {
      try {
        if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
      } catch {}
      try {
        if (fs.existsSync(tmpJpg)) fs.unlinkSync(tmpJpg);
      } catch {}
    }
  }
}

attachmentsRouter.post('/upload', async (c) => {
  const contentType = c.req.header('content-type') || '';

  if (contentType.includes('application/json')) {
    const body = (await c.req.json()) as {
      base64: string;
      mimeType?: string;
      originalName?: string;
      prefix?: string;
    };
    if (!body.base64) {
      return c.json({ error: 'Missing base64 payload' }, 400);
    }
    const saved = saveBase64Attachment(body);
    return c.json(saved);
  }

  const formData = await c.req.formData();
  const file = formData.get('file');
  const prefix = String(formData.get('prefix') || 'att');
  if (!(file instanceof File)) {
    return c.json({ error: 'Missing file field in formData' }, 400);
  }

  const arrayBuf = await file.arrayBuffer();
  const rawBuf = Buffer.from(arrayBuf);
  if (rawBuf.length === 0) {
    return c.json(
      {
        error:
          'File is 0 bytes (likely an Online-Only Dropbox/iCloud file not yet downloaded to your Mac)',
      },
      400
    );
  }

  const origExt = path.extname(file.name || '').toLowerCase();
  const isConvertibleImage =
    (file.type.startsWith('image/') && file.type !== 'image/svg+xml') ||
    /^\.(jpe?g|png|webp|heic|heif|tiff?|bmp|avif)$/i.test(origExt);

  if (isConvertibleImage) {
    const webpBuf = await convertBufferToWebp(rawBuf, origExt);
    if (webpBuf) {
      const cleanBase = (file.name || 'photo').replace(/\.[^.]+$/, '');
      const saved = saveBase64Attachment({
        base64: webpBuf.toString('base64'),
        mimeType: 'image/webp',
        originalName: `${cleanBase}.webp`,
        prefix,
      });
      return c.json(saved);
    }
  }

  const base64 = rawBuf.toString('base64');
  const saved = saveBase64Attachment({
    base64,
    mimeType: file.type,
    originalName: file.name,
    prefix,
  });

  return c.json(saved);
});

attachmentsRouter.post('/import-folder', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    folderPath?: string;
  };
  let folder = (body.folderPath || '').trim();
  if (!folder) {
    return c.json({ error: 'Folder path is required' }, 400);
  }
  if (folder.startsWith('~/') || folder === '~') {
    folder = path.join(os.homedir(), folder.slice(1));
  }
  const resolved = path.resolve(folder);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return c.json({ error: `Directory not found: ${resolved}` }, 400);
  }

  const entries = fs
    .readdirSync(resolved)
    .filter(
      (f) =>
        !f.startsWith('.') &&
        /\.(jpe?g|png|webp|heic|heif|tiff?|bmp|gif|avif)$/i.test(f)
    )
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const imported: Array<{
    filename: string;
    relativePath: string;
    originalName: string;
  }> = [];
  const skipped: Array<{ file: string; reason: string }> = [];

  for (const fname of entries) {
    const full = path.join(resolved, fname);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      // Reading via Node fs automatically triggers macOS Dropbox/iCloud FileProvider hydration!
      const rawBuf = fs.readFileSync(full);
      if (rawBuf.length === 0) {
        skipped.push({ file: fname, reason: '0 bytes on disk' });
        continue;
      }
      const ext = path.extname(fname).toLowerCase();
      const webpBuf = await convertBufferToWebp(rawBuf, ext);
      const cleanBase = fname.replace(/\.[^.]+$/, '');
      if (webpBuf) {
        const saved = saveBase64Attachment({
          base64: webpBuf.toString('base64'),
          mimeType: 'image/webp',
          originalName: `${cleanBase}.webp`,
          prefix: 'itm',
        });
        imported.push({
          filename: saved.filename,
          relativePath: saved.relativePath,
          originalName: fname,
        });
      } else {
        const saved = saveBase64Attachment({
          base64: rawBuf.toString('base64'),
          originalName: fname,
          prefix: 'itm',
        });
        imported.push({
          filename: saved.filename,
          relativePath: saved.relativePath,
          originalName: fname,
        });
      }
    } catch (err) {
      skipped.push({ file: fname, reason: (err as Error).message });
    }
  }

  return c.json({ imported, skipped });
});

attachmentsRouter.get('/file/:filename', (c) => {
  const filename = safeBasename(c.req.param('filename'));
  if (!filename) return c.json({ error: 'Invalid filename' }, 400);

  const cfg = getConfig();
  const absPath = path.join(cfg.vaultPath, 'attachments', filename);
  if (!fs.existsSync(absPath)) {
    return c.json({ error: 'Attachment not found' }, 404);
  }

  const ext = path.extname(filename).toLowerCase();
  const mime = MIME_BY_EXT[ext] || 'application/octet-stream';
  const data = fs.readFileSync(absPath);

  return new Response(data, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Disposition': `inline; filename="${encodeURIComponent(filename)}"`,
      'Cache-Control': 'private, max-age=86400',
    },
  });
});

attachmentsRouter.get('/thumb/:filename', async (c) => {
  const filename = safeBasename(c.req.param('filename'));
  if (!filename) return c.json({ error: 'Invalid filename' }, 400);

  const cfg = getConfig();
  const srcPath = path.join(cfg.vaultPath, 'attachments', filename);
  if (!fs.existsSync(srcPath)) {
    return c.json({ error: 'Attachment not found' }, 404);
  }

  const ext = path.extname(filename).toLowerCase();
  if (ext === '.pdf') {
    return c.json({ error: 'No image thumbnail for PDF' }, 404);
  }

  const thumbDir = path.join(cfg.vaultCacheDir, 'thumbs');
  fs.mkdirSync(thumbDir, { recursive: true });
  const thumbPath = path.join(thumbDir, `${filename}.webp`);

  if (fs.existsSync(thumbPath)) {
    const cached = fs.readFileSync(thumbPath);
    return new Response(cached, {
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'private, max-age=604800',
      },
    });
  }

  try {
    const sharpMod = await import('sharp');
    const sharpFn = sharpMod.default;
    const thumbBuf = await sharpFn(srcPath)
      .rotate()
      .resize(260, 260, { fit: 'cover', withoutEnlargement: true })
      .webp({ quality: 78 })
      .toBuffer();
    fs.writeFileSync(thumbPath, thumbBuf);
    return new Response(new Uint8Array(thumbBuf), {
      status: 200,
      headers: {
        'Content-Type': 'image/webp',
        'Cache-Control': 'private, max-age=604800',
      },
    });
  } catch {
    // Fallback to original image bytes if sharp isn't available for this format
    const mime = MIME_BY_EXT[ext] || 'image/jpeg';
    const orig = fs.readFileSync(srcPath);
    return new Response(orig, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Cache-Control': 'private, max-age=86400',
      },
    });
  }
});

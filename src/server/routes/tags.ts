import { Hono } from 'hono';
import {
  getAllItems,
  getAllLocationsWithStats,
  getDb,
  getDescendantLocationIds,
  getItemById,
  getLocationById,
} from '../db/sqlite.js';
import {
  saveItemAndSyncVault,
  saveLocationAndSyncVault,
} from '../vault/sync.js';
import type { TagResolution } from '../../shared/types.js';

export const tagsRouter = new Hono();

export function extractNormalizedTagCode(raw: string): string {
  const trimmed = decodeURIComponent(raw.trim());
  // Handle full QR/NFC URLs like https://macbook.ts.net/t/MS-0042
  const urlMatch = trimmed.match(/\/t\/([^/?#]+)/i);
  if (urlMatch) {
    return decodeURIComponent(urlMatch[1]).trim();
  }
  return trimmed;
}

tagsRouter.get('/resolve/:code', (c) => {
  const code = extractNormalizedTagCode(c.req.param('code'));
  if (!code) {
    return c.json({ found: false, code: '' } satisfies TagResolution);
  }

  const db = getDb();
  const hit = db
    .prepare(
      `SELECT code, code_kind, entity_type, entity_id FROM codes WHERE code = ?`
    )
    .get(code) as
    | {
        code: string;
        code_kind: 'tag' | 'ean';
        entity_type: 'location' | 'item';
        entity_id: string;
      }
    | undefined;

  if (!hit) {
    // Also check if code happens to be a direct loc_... or itm_... entity ID
    if (code.startsWith('loc_')) {
      const allLocs = getAllLocationsWithStats();
      const loc = allLocs.find((l) => l.id === code);
      if (loc) {
        const subtree = new Set(getDescendantLocationIds(loc.id));
        const locItems = getAllItems().filter(
          (i) => i.location_id && subtree.has(i.location_id)
        );
        return c.json({
          found: true,
          code,
          code_kind: 'tag',
          entity_type: 'location',
          location: loc,
          location_items: locItems,
        } satisfies TagResolution);
      }
    }
    if (code.startsWith('itm_')) {
      const item = getItemById(code);
      if (item) {
        return c.json({
          found: true,
          code,
          code_kind: 'tag',
          entity_type: 'item',
          item,
        } satisfies TagResolution);
      }
    }
    return c.json({ found: false, code } satisfies TagResolution);
  }

  if (hit.entity_type === 'location') {
    const allLocs = getAllLocationsWithStats();
    const loc = allLocs.find((l) => l.id === hit.entity_id);
    if (!loc) {
      return c.json({ found: false, code } satisfies TagResolution);
    }
    const subtree = new Set(getDescendantLocationIds(loc.id));
    const locItems = getAllItems().filter(
      (i) => i.location_id && subtree.has(i.location_id)
    );
    return c.json({
      found: true,
      code: hit.code,
      code_kind: hit.code_kind,
      entity_type: 'location',
      location: loc,
      location_items: locItems,
    } satisfies TagResolution);
  }

  const item = getItemById(hit.entity_id);
  if (!item) {
    return c.json({ found: false, code } satisfies TagResolution);
  }
  return c.json({
    found: true,
    code: hit.code,
    code_kind: hit.code_kind,
    entity_type: 'item',
    item,
  } satisfies TagResolution);
});

tagsRouter.post('/assign', async (c) => {
  const body = (await c.req.json()) as {
    code: string;
    codeKind?: 'tag' | 'ean';
    entityType: 'location' | 'item';
    entityId: string;
  };

  const code = extractNormalizedTagCode(body.code || '');
  if (!code) {
    return c.json({ error: 'Tag code is required' }, 400);
  }

  const db = getDb();
  const prev = db
    .prepare(`SELECT entity_type, entity_id FROM codes WHERE code = ?`)
    .get(code) as { entity_type: string; entity_id: string } | undefined;

  // Remove from previous owner if reassigned
  if (
    prev &&
    (prev.entity_type !== body.entityType || prev.entity_id !== body.entityId)
  ) {
    if (prev.entity_type === 'location') {
      const oldLoc = getLocationById(prev.entity_id);
      if (oldLoc) {
        saveLocationAndSyncVault({
          ...oldLoc,
          tag_codes: oldLoc.tag_codes.filter(
            (t) => t.toLowerCase() !== code.toLowerCase()
          ),
          updated_at: new Date().toISOString(),
        });
      }
    } else if (prev.entity_type === 'item') {
      const oldItem = getItemById(prev.entity_id);
      if (oldItem) {
        saveItemAndSyncVault({
          ...oldItem,
          tag_codes: oldItem.tag_codes.filter(
            (t) => t.toLowerCase() !== code.toLowerCase()
          ),
          product_barcodes: oldItem.product_barcodes.filter(
            (t) => t.toLowerCase() !== code.toLowerCase()
          ),
          updated_at: new Date().toISOString(),
        });
      }
    }
  }

  if (body.entityType === 'location') {
    const loc = getLocationById(body.entityId);
    if (!loc) return c.json({ error: 'Target location not found' }, 404);
    const nextCodes = Array.from(new Set([...loc.tag_codes, code]));
    const saved = saveLocationAndSyncVault({
      ...loc,
      tag_codes: nextCodes,
      updated_at: new Date().toISOString(),
    });
    return c.json({ assigned: true, entityType: 'location', location: saved });
  } else {
    const item = getItemById(body.entityId);
    if (!item) return c.json({ error: 'Target item not found' }, 404);
    const kind = body.codeKind || 'tag';
    const updated =
      kind === 'ean'
        ? {
            ...item,
            product_barcodes: Array.from(
              new Set([...item.product_barcodes, code])
            ),
            updated_at: new Date().toISOString(),
          }
        : {
            ...item,
            tag_codes: Array.from(new Set([...item.tag_codes, code])),
            updated_at: new Date().toISOString(),
          };
    const saved = saveItemAndSyncVault(updated);
    return c.json({ assigned: true, entityType: 'item', item: saved });
  }
});

tagsRouter.post('/batch-move', async (c) => {
  const body = (await c.req.json()) as {
    locationId: string;
    itemIds?: string[];
    codes?: string[];
  };

  const targetLoc = getLocationById(body.locationId);
  if (!targetLoc) {
    return c.json({ error: 'Target location not found' }, 404);
  }

  const db = getDb();
  const targetItemIds = new Set<string>(body.itemIds || []);
  const unmatchedCodes: string[] = [];

  for (const rawCode of body.codes || []) {
    const code = extractNormalizedTagCode(rawCode);
    if (!code) continue;
    if (code.startsWith('itm_')) {
      targetItemIds.add(code);
      continue;
    }
    const hit = db
      .prepare(
        `SELECT entity_id FROM codes WHERE code = ? AND entity_type = 'item'`
      )
      .get(code) as { entity_id: string } | undefined;
    if (hit) {
      targetItemIds.add(hit.entity_id);
    } else {
      unmatchedCodes.push(code);
    }
  }

  const movedItems = [];
  const now = new Date().toISOString();
  for (const itemId of targetItemIds) {
    const item = getItemById(itemId);
    if (!item) continue;
    const saved = saveItemAndSyncVault({
      ...item,
      location_id: targetLoc.id,
      updated_at: now,
    });
    movedItems.push(saved);
  }

  return c.json({
    movedCount: movedItems.length,
    location: targetLoc,
    movedItems,
    unmatchedCodes,
  });
});

tagsRouter.post('/generate-codes', async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    count?: number;
    prefix?: string;
  };
  const count = Math.min(Math.max(Number(body.count || 24), 1), 120);
  const prefix = ((body.prefix || 'MS').trim().toUpperCase().replace(/[^A-Z0-9]/g, '') || 'MS').slice(0, 6);

  const db = getDb();
  const existingRows = db
    .prepare(`SELECT code FROM codes`)
    .all() as Array<{ code: string }>;
  const existingSet = new Set(existingRows.map((r) => r.code.toUpperCase()));

  const codes: string[] = [];
  let seq = 1;
  while (codes.length < count && seq < 99999) {
    const candidate = `${prefix}-${String(seq).padStart(4, '0')}`;
    if (!existingSet.has(candidate)) {
      codes.push(candidate);
      existingSet.add(candidate);
    }
    seq++;
  }

  return c.json({ codes });
});

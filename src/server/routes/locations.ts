import { Hono } from 'hono';
import {
  getAllItems,
  getAllLocationsWithStats,
  getDescendantLocationIds,
  getLocationById,
} from '../db/sqlite.js';
import { generateId } from '../vault/markdown.js';
import {
  removeLocationAndSyncVault,
  saveLocationAndSyncVault,
} from '../vault/sync.js';
import type { LocationRecord } from '../../shared/types.js';

export const locationsRouter = new Hono();

locationsRouter.get('/', (c) => {
  const locations = getAllLocationsWithStats();
  return c.json({ locations });
});

locationsRouter.get('/:id', (c) => {
  const id = c.req.param('id');
  const allLocs = getAllLocationsWithStats();
  const location = allLocs.find((l) => l.id === id);
  if (!location) {
    return c.json({ error: 'Location not found' }, 404);
  }

  const children = allLocs.filter((l) => l.parent_id === id);
  const subtreeIds = new Set(getDescendantLocationIds(id));
  const allItems = getAllItems();
  const directItems = allItems.filter((i) => i.location_id === id);
  const recursiveItems = allItems.filter(
    (i) => i.location_id && subtreeIds.has(i.location_id)
  );

  return c.json({
    location,
    children,
    directItems,
    recursiveItems,
  });
});

function escapeCsvField(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

locationsRouter.get('/:id/manifest.csv', (c) => {
  const id = c.req.param('id');
  const loc = getLocationById(id);
  if (!loc) {
    return c.json({ error: 'Location not found' }, 404);
  }
  const subtreeIds = new Set(getDescendantLocationIds(id));
  const items = getAllItems().filter(
    (i) => i.location_id && subtreeIds.has(i.location_id)
  );

  const headers = [
    'Item ID',
    'Name',
    'Location Breadcrumb',
    'Quantity',
    'Unit',
    'Status',
    'Loaned To',
    'Purchase Vendor',
    'Purchase Price',
    'Estimated Price',
    'Price Source',
    'Currency',
    'Purchase Date',
    'Warranty Until',
    'Tag / Barcodes',
    'Notes',
  ];

  const lines = [headers.join(',')];
  for (const item of items) {
    lines.push(
      [
        item.id,
        item.name,
        item.breadcrumb,
        item.quantity,
        item.unit,
        item.status,
        item.loaned_to || '',
        item.purchase_vendor || '',
        item.purchase_price ?? '',
        item.estimated_price ?? '',
        item.price_source || '',
        item.purchase_currency,
        item.purchase_date || '',
        item.warranty_until || '',
        [...item.tag_codes, ...item.product_barcodes].join('; '),
        item.notes.replace(/\s+/g, ' '),
      ]
        .map(escapeCsvField)
        .join(',')
    );
  }

  // UTF-8 BOM for clean Excel / Apple Numbers import of accented characters
  const csv = '\uFEFF' + lines.join('\r\n') + '\r\n';
  const safeName = loc.breadcrumb.replace(/[^a-zA-Z0-9_-]+/g, '_');

  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="manifest_${safeName}.csv"`,
    },
  });
});

locationsRouter.post('/', async (c) => {
  const body = (await c.req.json()) as Partial<LocationRecord>;
  const name = (body.name || '').trim();
  if (!name) {
    return c.json({ error: 'Location name is required' }, 400);
  }
  const now = new Date().toISOString();
  const id =
    typeof body.id === 'string' && body.id.startsWith('loc_')
      ? body.id
      : generateId('loc');

  const record: LocationRecord = {
    id,
    name,
    icon: body.icon || 'folder',
    parent_id: body.parent_id || null,
    breadcrumb: name,
    description: (body.description || '').trim(),
    notes: (body.notes || '').trim(),
    tag_codes: Array.isArray(body.tag_codes)
      ? body.tag_codes.map((t) => String(t).trim()).filter(Boolean)
      : [],
    photos: Array.isArray(body.photos)
      ? body.photos.map((p) => String(p).trim()).filter(Boolean)
      : [],
    created_at: now,
    updated_at: now,
  };

  const saved = saveLocationAndSyncVault(record);
  return c.json({ location: saved }, 201);
});

locationsRouter.put('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getLocationById(id);
  if (!existing) {
    return c.json({ error: 'Location not found' }, 404);
  }

  const body = (await c.req.json()) as Partial<LocationRecord>;
  const updated: LocationRecord = {
    ...existing,
    name: body.name !== undefined ? body.name.trim() || existing.name : existing.name,
    icon: body.icon !== undefined ? body.icon || 'folder' : existing.icon || 'folder',
    parent_id:
      body.parent_id !== undefined ? body.parent_id || null : existing.parent_id,
    description:
      body.description !== undefined
        ? body.description.trim()
        : existing.description,
    notes: body.notes !== undefined ? body.notes.trim() : existing.notes,
    tag_codes:
      body.tag_codes !== undefined
        ? body.tag_codes.map((t) => String(t).trim()).filter(Boolean)
        : existing.tag_codes,
    photos:
      body.photos !== undefined
        ? body.photos.map((p) => String(p).trim()).filter(Boolean)
        : existing.photos,
    updated_at: new Date().toISOString(),
  };

  const saved = saveLocationAndSyncVault(updated);
  return c.json({ location: saved });
});

locationsRouter.delete('/:id', (c) => {
  const id = c.req.param('id');
  const ok = removeLocationAndSyncVault(id);
  if (!ok) {
    return c.json({ error: 'Location not found' }, 404);
  }
  return c.json({ deleted: true, id });
});

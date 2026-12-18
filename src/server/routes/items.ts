import { Hono } from 'hono';
import { getItemById } from '../db/sqlite.js';
import { hybridSearchItems, type SearchFilter } from '../db/search.js';
import { generateId } from '../vault/markdown.js';
import {
  removeItemAndSyncVault,
  saveItemAndSyncVault,
} from '../vault/sync.js';
import {
  embedTextWithAI,
  getActiveEmbeddingModelId,
  tryEmbedSingleItem,
} from '../ai/types.js';
import type { ItemRecord, ItemStatus } from '../../shared/types.js';

export const itemsRouter = new Hono();

itemsRouter.get('/', async (c) => {
  const q = (c.req.query('q') || '').trim();
  const filter = (c.req.query('filter') || 'all') as SearchFilter;
  const locationId = c.req.query('location_id') || undefined;

  let queryEmbedding: number[] | null = null;
  let embeddingModel: string | null = null;
  let usedSemantic = false;

  if (q && getActiveEmbeddingModelId()) {
    try {
      const embRes = await Promise.race([
        embedTextWithAI(q),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3500)),
      ]);
      if (embRes) {
        queryEmbedding = embRes.vector;
        embeddingModel = embRes.modelId;
        usedSemantic = true;
      }
    } catch {
      // Graceful fallback to FTS5 over bilingual noun_cloud
    }
  }

  const { items, matchedLocations } = hybridSearchItems({
    query: q,
    filter,
    locationId,
    queryEmbedding,
    embeddingModel,
    limit: q ? 200 : 5000,
  });

  return c.json({ items, matchedLocations, usedSemantic });
});

itemsRouter.get('/:id', (c) => {
  const item = getItemById(c.req.param('id'));
  if (!item) return c.json({ error: 'Item not found' }, 404);
  return c.json({ item });
});

itemsRouter.post('/', async (c) => {
  const body = (await c.req.json()) as Partial<ItemRecord>;
  const name = (body.name || '').trim();
  if (!name) {
    return c.json({ error: 'Item name is required' }, 400);
  }

  const now = new Date().toISOString();
  const id =
    typeof body.id === 'string' && body.id.startsWith('itm_')
      ? body.id
      : generateId('itm');

  const record: ItemRecord = {
    id,
    name,
    location_id: body.location_id || null,
    breadcrumb: 'Unassigned',
    status: (body.status as ItemStatus) || 'available',
    loaned_to: body.loaned_to?.trim() || null,
    loaned_at:
      body.status === 'lent_out'
        ? body.loaned_at || now.slice(0, 10)
        : body.loaned_at || null,
    loan_note: body.loan_note?.trim() || null,
    quantity:
      typeof body.quantity === 'number' && Number.isFinite(body.quantity)
        ? body.quantity
        : 1,
    unit: body.unit?.trim() || 'pcs',
    min_quantity:
      body.min_quantity !== null &&
      body.min_quantity !== undefined &&
      Number.isFinite(Number(body.min_quantity))
        ? Number(body.min_quantity)
        : null,
    tag_codes: Array.isArray(body.tag_codes)
      ? body.tag_codes.map((s) => String(s).trim()).filter(Boolean)
      : [],
    product_barcodes: Array.isArray(body.product_barcodes)
      ? body.product_barcodes.map((s) => String(s).trim()).filter(Boolean)
      : [],
    noun_cloud: Array.isArray(body.noun_cloud)
      ? Array.from(
          new Set(
            body.noun_cloud
              .map((s) => String(s).trim().toLowerCase())
              .filter(Boolean)
          )
        )
      : [],
    purchase_vendor: body.purchase_vendor?.trim() || null,
    purchase_price:
      body.purchase_price !== null &&
      body.purchase_price !== undefined &&
      Number.isFinite(Number(body.purchase_price))
        ? Number(body.purchase_price)
        : null,
    purchase_currency: (body.purchase_currency || 'EUR').trim().toUpperCase(),
    purchase_date: body.purchase_date?.trim() || null,
    estimated_price:
      body.estimated_price !== null &&
      body.estimated_price !== undefined &&
      Number.isFinite(Number(body.estimated_price))
        ? Number(body.estimated_price)
        : null,
    price_source: body.price_source?.trim() || null,
    warranty_until: body.warranty_until?.trim() || null,
    needs_review: Boolean(body.needs_review),
    attachments: Array.isArray(body.attachments) ? body.attachments : [],
    notes: (body.notes || '').trim(),
    created_at: now,
    updated_at: now,
  };

  const saved = saveItemAndSyncVault(record);
  void tryEmbedSingleItem(saved);

  return c.json({ item: saved }, 201);
});

itemsRouter.put('/:id', async (c) => {
  const id = c.req.param('id');
  const existing = getItemById(id);
  if (!existing) {
    return c.json({ error: 'Item not found' }, 404);
  }

  const body = (await c.req.json()) as Partial<ItemRecord>;
  const nextStatus = (body.status as ItemStatus) || existing.status;

  const updated: ItemRecord = {
    ...existing,
    name: body.name !== undefined ? body.name.trim() || existing.name : existing.name,
    location_id:
      body.location_id !== undefined ? body.location_id || null : existing.location_id,
    status: nextStatus,
    loaned_to:
      nextStatus !== 'lent_out'
        ? null
        : body.loaned_to !== undefined
          ? body.loaned_to?.trim() || null
          : existing.loaned_to,
    loaned_at:
      nextStatus !== 'lent_out'
        ? null
        : body.loaned_at !== undefined
          ? body.loaned_at?.trim() || new Date().toISOString().slice(0, 10)
          : existing.loaned_at || new Date().toISOString().slice(0, 10),
    loan_note:
      nextStatus !== 'lent_out'
        ? null
        : body.loan_note !== undefined
          ? body.loan_note?.trim() || null
          : existing.loan_note,
    quantity:
      body.quantity !== undefined && Number.isFinite(Number(body.quantity))
        ? Math.max(0, Number(body.quantity))
        : existing.quantity,
    unit: body.unit !== undefined ? body.unit.trim() || 'pcs' : existing.unit,
    min_quantity:
      body.min_quantity !== undefined
        ? body.min_quantity === null || String(body.min_quantity) === ''
          ? null
          : Number(body.min_quantity)
        : existing.min_quantity,
    tag_codes:
      body.tag_codes !== undefined
        ? body.tag_codes.map((s) => String(s).trim()).filter(Boolean)
        : existing.tag_codes,
    product_barcodes:
      body.product_barcodes !== undefined
        ? body.product_barcodes.map((s) => String(s).trim()).filter(Boolean)
        : existing.product_barcodes,
    noun_cloud:
      body.noun_cloud !== undefined
        ? Array.from(
            new Set(
              body.noun_cloud
                .map((s) => String(s).trim().toLowerCase())
                .filter(Boolean)
            )
          )
        : existing.noun_cloud,
    purchase_vendor:
      body.purchase_vendor !== undefined
        ? body.purchase_vendor?.trim() || null
        : existing.purchase_vendor,
    purchase_price:
      body.purchase_price !== undefined
        ? body.purchase_price === null || String(body.purchase_price) === ''
          ? null
          : Number(body.purchase_price)
        : existing.purchase_price,
    purchase_currency:
      body.purchase_currency !== undefined
        ? body.purchase_currency.trim().toUpperCase() || 'EUR'
        : existing.purchase_currency,
    purchase_date:
      body.purchase_date !== undefined
        ? body.purchase_date?.trim() || null
        : existing.purchase_date,
    estimated_price:
      body.estimated_price !== undefined
        ? body.estimated_price === null || String(body.estimated_price) === ''
          ? null
          : Number(body.estimated_price)
        : existing.estimated_price,
    price_source:
      body.price_source !== undefined
        ? body.price_source?.trim() || null
        : existing.price_source,
    warranty_until:
      body.warranty_until !== undefined
        ? body.warranty_until?.trim() || null
        : existing.warranty_until,
    needs_review:
      body.needs_review !== undefined
        ? Boolean(body.needs_review)
        : existing.needs_review,
    attachments:
      body.attachments !== undefined ? body.attachments : existing.attachments,
    notes: body.notes !== undefined ? body.notes.trim() : existing.notes,
    updated_at: new Date().toISOString(),
  };

  const saved = saveItemAndSyncVault(updated);
  void tryEmbedSingleItem(saved);

  return c.json({ item: saved });
});

itemsRouter.patch('/:id/quick', async (c) => {
  const id = c.req.param('id');
  const existing = getItemById(id);
  if (!existing) {
    return c.json({ error: 'Item not found' }, 404);
  }

  const body = (await c.req.json()) as {
    name?: string;
    quantityDelta?: number;
    quantity?: number;
    status?: ItemStatus;
    loaned_to?: string | null;
    loaned_at?: string | null;
    loan_note?: string | null;
    location_id?: string | null;
    needs_review?: boolean;
    estimated_price?: number | null;
    price_source?: string | null;
    purchase_price?: number | null;
  };

  let nextQty = existing.quantity;
  if (typeof body.quantity === 'number' && Number.isFinite(body.quantity)) {
    nextQty = Math.max(0, body.quantity);
  } else if (
    typeof body.quantityDelta === 'number' &&
    Number.isFinite(body.quantityDelta)
  ) {
    nextQty = Math.max(0, Number((existing.quantity + body.quantityDelta).toFixed(3)));
  }

  const nextStatus = body.status || existing.status;

  const updated: ItemRecord = {
    ...existing,
    name: body.name !== undefined && body.name.trim() ? body.name.trim() : existing.name,
    quantity: nextQty,
    status: nextStatus,
    loaned_to:
      nextStatus !== 'lent_out'
        ? null
        : body.loaned_to !== undefined
          ? body.loaned_to?.trim() || null
          : existing.loaned_to,
    loaned_at:
      nextStatus !== 'lent_out'
        ? null
        : body.loaned_at !== undefined
          ? body.loaned_at
          : existing.loaned_at || new Date().toISOString().slice(0, 10),
    loan_note:
      nextStatus !== 'lent_out'
        ? null
        : body.loan_note !== undefined
          ? body.loan_note?.trim() || null
          : existing.loan_note,
    location_id:
      body.location_id !== undefined ? body.location_id : existing.location_id,
    needs_review:
      body.needs_review !== undefined
        ? Boolean(body.needs_review)
        : existing.needs_review,
    estimated_price:
      body.estimated_price !== undefined
        ? body.estimated_price
        : existing.estimated_price,
    price_source:
      body.price_source !== undefined ? body.price_source : existing.price_source,
    purchase_price:
      body.purchase_price !== undefined
        ? body.purchase_price
        : existing.purchase_price,
    updated_at: new Date().toISOString(),
  };

  const saved = saveItemAndSyncVault(updated);
  return c.json({ item: saved });
});

itemsRouter.post('/bulk-action', async (c) => {
  const body = (await c.req.json()) as {
    action: 'move' | 'approve_review' | 'delete' | 'merge_into';
    itemIds?: string[];
    locationId?: string | null;
    targetItemId?: string;
    sourceItemId?: string;
  };

  const now = new Date().toISOString();

  if (body.action === 'merge_into') {
    if (!body.targetItemId || !body.sourceItemId || body.targetItemId === body.sourceItemId) {
      return c.json({ error: 'Valid targetItemId and sourceItemId required' }, 400);
    }
    const target = getItemById(body.targetItemId);
    const source = getItemById(body.sourceItemId);
    if (!target || !source) {
      return c.json({ error: 'Target or source item not found' }, 404);
    }
    const seenFiles = new Set(target.attachments.map((a) => a.filename));
    const mergedAttachments = [
      ...target.attachments,
      ...source.attachments.filter((a) => !seenFiles.has(a.filename)),
    ];
    const mergedNotes = [target.notes, source.notes]
      .map((s) => s.trim())
      .filter(Boolean)
      .join('\n\n');
    const mergedCloud = Array.from(
      new Set([...target.noun_cloud, ...source.noun_cloud])
    );
    const saved = saveItemAndSyncVault({
      ...target,
      attachments: mergedAttachments,
      notes: mergedNotes,
      noun_cloud: mergedCloud,
      updated_at: now,
    });
    removeItemAndSyncVault(source.id);
    return c.json({ merged: true, item: saved });
  }

  const ids = Array.isArray(body.itemIds) ? body.itemIds : [];
  if (ids.length === 0) {
    return c.json({ error: 'No itemIds provided' }, 400);
  }

  let affected = 0;
  for (const id of ids) {
    if (body.action === 'delete') {
      if (removeItemAndSyncVault(id)) affected++;
      continue;
    }
    const existing = getItemById(id);
    if (!existing) continue;

    if (body.action === 'move') {
      saveItemAndSyncVault({
        ...existing,
        location_id: body.locationId ?? null,
        updated_at: now,
      });
      affected++;
    } else if (body.action === 'approve_review') {
      saveItemAndSyncVault({
        ...existing,
        needs_review: false,
        updated_at: now,
      });
      affected++;
    }
  }

  return c.json({ ok: true, action: body.action, affected });
});

itemsRouter.delete('/:id', (c) => {
  const ok = removeItemAndSyncVault(c.req.param('id'));
  if (!ok) return c.json({ error: 'Item not found' }, 404);
  return c.json({ deleted: true });
});

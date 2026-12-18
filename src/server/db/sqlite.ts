import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getConfig } from '../config.js';
import { computeEmbeddingContentHash } from '../vault/markdown.js';
import type {
  AttachmentRef,
  ItemRecord,
  ItemStatus,
  LocationIconKey,
  LocationRecord,
} from '../../shared/types.js';

let dbInstance: DatabaseSync | null = null;
let currentDbPath = '';

export function getDb(): DatabaseSync {
  const cfg = getConfig();
  const targetPath = path.join(cfg.vaultCacheDir, 'index.sqlite');
  if (dbInstance && currentDbPath === targetPath) {
    return dbInstance;
  }
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore
    }
  }
  const db = new DatabaseSync(targetPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = OFF;

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS locations (
      id TEXT PRIMARY KEY,
      parent_id TEXT,
      name TEXT NOT NULL,
      icon TEXT NOT NULL DEFAULT 'folder',
      breadcrumb TEXT NOT NULL,
      description TEXT NOT NULL,
      notes TEXT NOT NULL,
      tag_codes_json TEXT NOT NULL,
      photos_json TEXT NOT NULL,
      md_filename TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS items (
      id TEXT PRIMARY KEY,
      location_id TEXT,
      name TEXT NOT NULL,
      breadcrumb TEXT NOT NULL,
      status TEXT NOT NULL,
      loaned_to TEXT,
      loaned_at TEXT,
      loan_note TEXT,
      quantity REAL NOT NULL,
      unit TEXT NOT NULL,
      min_quantity REAL,
      tag_codes_json TEXT NOT NULL,
      product_barcodes_json TEXT NOT NULL,
      noun_cloud_json TEXT NOT NULL,
      purchase_vendor TEXT,
      purchase_price REAL,
      purchase_currency TEXT NOT NULL,
      purchase_date TEXT,
      estimated_price REAL,
      price_source TEXT,
      warranty_until TEXT,
      needs_review INTEGER NOT NULL DEFAULT 0,
      attachments_json TEXT NOT NULL,
      notes TEXT NOT NULL,
      md_filename TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS codes (
      code TEXT PRIMARY KEY COLLATE NOCASE,
      code_kind TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_codes_entity ON codes(entity_type, entity_id);

    CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
      id UNINDEXED,
      name,
      noun_cloud,
      notes,
      breadcrumb,
      vendor,
      codes,
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS locations_fts USING fts5(
      id UNINDEXED,
      name,
      breadcrumb,
      description,
      notes,
      codes,
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE TABLE IF NOT EXISTS item_embeddings (
      item_id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      dim INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      vector BLOB NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Seamless migrations for existing index.sqlite databases
  for (const sql of [
    `ALTER TABLE locations ADD COLUMN icon TEXT NOT NULL DEFAULT 'folder'`,
    `ALTER TABLE items ADD COLUMN estimated_price REAL`,
    `ALTER TABLE items ADD COLUMN price_source TEXT`,
    `ALTER TABLE items ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0`,
  ]) {
    try {
      db.exec(sql);
    } catch {
      // column already exists
    }
  }

  dbInstance = db;
  currentDbPath = targetPath;
  return db;
}

function parseJsonArray<T = string>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function rowToLocation(row: Record<string, unknown>): LocationRecord {
  return {
    id: String(row.id),
    parent_id: row.parent_id ? String(row.parent_id) : null,
    name: String(row.name),
    icon: ((row.icon as LocationIconKey) || 'folder'),
    breadcrumb: String(row.breadcrumb),
    description: String(row.description || ''),
    notes: String(row.notes || ''),
    tag_codes: parseJsonArray<string>(row.tag_codes_json as string),
    photos: parseJsonArray<string>(row.photos_json as string),
    md_filename: String(row.md_filename || ''),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function rowToItem(
  row: Record<string, unknown>,
  locPhotoMap?: Map<string, string | null>
): ItemRecord {
  const location_id = row.location_id ? String(row.location_id) : null;
  return {
    id: String(row.id),
    location_id,
    name: String(row.name),
    breadcrumb: String(row.breadcrumb || 'Unassigned'),
    location_photo:
      location_id && locPhotoMap ? locPhotoMap.get(location_id) ?? null : null,
    status: (row.status as ItemStatus) || 'available',
    loaned_to: row.loaned_to ? String(row.loaned_to) : null,
    loaned_at: row.loaned_at ? String(row.loaned_at) : null,
    loan_note: row.loan_note ? String(row.loan_note) : null,
    quantity: typeof row.quantity === 'number' ? row.quantity : Number(row.quantity ?? 1),
    unit: String(row.unit || 'pcs'),
    min_quantity:
      row.min_quantity !== null && row.min_quantity !== undefined
        ? Number(row.min_quantity)
        : null,
    tag_codes: parseJsonArray<string>(row.tag_codes_json as string),
    product_barcodes: parseJsonArray<string>(row.product_barcodes_json as string),
    noun_cloud: parseJsonArray<string>(row.noun_cloud_json as string),
    purchase_vendor: row.purchase_vendor ? String(row.purchase_vendor) : null,
    purchase_price:
      row.purchase_price !== null && row.purchase_price !== undefined
        ? Number(row.purchase_price)
        : null,
    purchase_currency: String(row.purchase_currency || 'EUR'),
    purchase_date: row.purchase_date ? String(row.purchase_date) : null,
    estimated_price:
      row.estimated_price !== null && row.estimated_price !== undefined
        ? Number(row.estimated_price)
        : null,
    price_source: row.price_source ? String(row.price_source) : null,
    warranty_until: row.warranty_until ? String(row.warranty_until) : null,
    needs_review: Boolean(Number(row.needs_review || 0)),
    attachments: parseJsonArray<AttachmentRef>(row.attachments_json as string),
    notes: String(row.notes || ''),
    md_filename: String(row.md_filename || ''),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function upsertLocationInDb(loc: LocationRecord): void {
  const db = getDb();
  db.prepare(
    `
    INSERT INTO locations (
      id, parent_id, name, icon, breadcrumb, description, notes,
      tag_codes_json, photos_json, md_filename, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      parent_id = excluded.parent_id,
      name = excluded.name,
      icon = excluded.icon,
      breadcrumb = excluded.breadcrumb,
      description = excluded.description,
      notes = excluded.notes,
      tag_codes_json = excluded.tag_codes_json,
      photos_json = excluded.photos_json,
      md_filename = excluded.md_filename,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
  `
  ).run(
    loc.id,
    loc.parent_id,
    loc.name,
    loc.icon || 'folder',
    loc.breadcrumb || loc.name,
    loc.description || '',
    loc.notes || '',
    JSON.stringify(loc.tag_codes || []),
    JSON.stringify(loc.photos || []),
    loc.md_filename || '',
    loc.created_at,
    loc.updated_at
  );

  db.prepare(`DELETE FROM codes WHERE entity_type = 'location' AND entity_id = ?`).run(
    loc.id
  );
  const insertCode = db.prepare(
    `INSERT OR REPLACE INTO codes (code, code_kind, entity_type, entity_id) VALUES (?, 'tag', 'location', ?)`
  );
  for (const code of loc.tag_codes || []) {
    const clean = code.trim();
    if (clean) insertCode.run(clean, loc.id);
  }

  refreshLocationFts(loc.id);
}

export function deleteLocationFromDb(id: string): void {
  const db = getDb();
  db.prepare(`DELETE FROM locations WHERE id = ?`).run(id);
  db.prepare(`DELETE FROM locations_fts WHERE id = ?`).run(id);
  db.prepare(`DELETE FROM codes WHERE entity_type = 'location' AND entity_id = ?`).run(id);
  db.prepare(`UPDATE locations SET parent_id = NULL WHERE parent_id = ?`).run(id);
  db.prepare(`UPDATE items SET location_id = NULL, breadcrumb = 'Unassigned' WHERE location_id = ?`).run(id);
}

export function upsertItemInDb(item: ItemRecord): void {
  const db = getDb();
  const locRow = item.location_id
    ? (db
        .prepare(`SELECT breadcrumb FROM locations WHERE id = ?`)
        .get(item.location_id) as { breadcrumb?: string } | undefined)
    : undefined;
  const breadcrumb = locRow?.breadcrumb || (item.location_id ? item.breadcrumb : 'Unassigned');
  const contentHash = computeEmbeddingContentHash(item);

  db.prepare(
    `
    INSERT INTO items (
      id, location_id, name, breadcrumb, status, loaned_to, loaned_at, loan_note,
      quantity, unit, min_quantity, tag_codes_json, product_barcodes_json, noun_cloud_json,
      purchase_vendor, purchase_price, purchase_currency, purchase_date,
      estimated_price, price_source, warranty_until, needs_review,
      attachments_json, notes, md_filename, content_hash, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      location_id = excluded.location_id,
      name = excluded.name,
      breadcrumb = excluded.breadcrumb,
      status = excluded.status,
      loaned_to = excluded.loaned_to,
      loaned_at = excluded.loaned_at,
      loan_note = excluded.loan_note,
      quantity = excluded.quantity,
      unit = excluded.unit,
      min_quantity = excluded.min_quantity,
      tag_codes_json = excluded.tag_codes_json,
      product_barcodes_json = excluded.product_barcodes_json,
      noun_cloud_json = excluded.noun_cloud_json,
      purchase_vendor = excluded.purchase_vendor,
      purchase_price = excluded.purchase_price,
      purchase_currency = excluded.purchase_currency,
      purchase_date = excluded.purchase_date,
      estimated_price = excluded.estimated_price,
      price_source = excluded.price_source,
      warranty_until = excluded.warranty_until,
      needs_review = excluded.needs_review,
      attachments_json = excluded.attachments_json,
      notes = excluded.notes,
      md_filename = excluded.md_filename,
      content_hash = excluded.content_hash,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
  `
  ).run(
    item.id,
    item.location_id,
    item.name,
    breadcrumb,
    item.status,
    item.loaned_to,
    item.loaned_at,
    item.loan_note,
    item.quantity,
    item.unit || 'pcs',
    item.min_quantity,
    JSON.stringify(item.tag_codes || []),
    JSON.stringify(item.product_barcodes || []),
    JSON.stringify(item.noun_cloud || []),
    item.purchase_vendor,
    item.purchase_price,
    item.purchase_currency || 'EUR',
    item.purchase_date,
    item.estimated_price ?? null,
    item.price_source || null,
    item.warranty_until,
    item.needs_review ? 1 : 0,
    JSON.stringify(item.attachments || []),
    item.notes || '',
    item.md_filename || '',
    contentHash,
    item.created_at,
    item.updated_at
  );

  db.prepare(`DELETE FROM codes WHERE entity_type = 'item' AND entity_id = ?`).run(
    item.id
  );
  const insertCode = db.prepare(
    `INSERT OR REPLACE INTO codes (code, code_kind, entity_type, entity_id) VALUES (?, ?, 'item', ?)`
  );
  for (const code of item.tag_codes || []) {
    const clean = code.trim();
    if (clean) insertCode.run(clean, 'tag', item.id);
  }
  for (const ean of item.product_barcodes || []) {
    const clean = ean.trim();
    if (clean) insertCode.run(clean, 'ean', item.id);
  }

  refreshItemFts(item.id);
}

export function deleteItemFromDb(id: string): void {
  const db = getDb();
  db.prepare(`DELETE FROM items WHERE id = ?`).run(id);
  db.prepare(`DELETE FROM items_fts WHERE id = ?`).run(id);
  db.prepare(`DELETE FROM codes WHERE entity_type = 'item' AND entity_id = ?`).run(id);
  db.prepare(`DELETE FROM item_embeddings WHERE item_id = ?`).run(id);
}

export function refreshItemFts(itemId: string): void {
  const db = getDb();
  db.prepare(`DELETE FROM items_fts WHERE id = ?`).run(itemId);
  const row = db
    .prepare(`SELECT * FROM items WHERE id = ?`)
    .get(itemId) as Record<string, unknown> | undefined;
  if (!row) return;
  const nounCloud = parseJsonArray<string>(row.noun_cloud_json as string).join(' ');
  const codes = [
    ...parseJsonArray<string>(row.tag_codes_json as string),
    ...parseJsonArray<string>(row.product_barcodes_json as string),
  ].join(' ');
  db.prepare(
    `INSERT INTO items_fts (id, name, noun_cloud, notes, breadcrumb, vendor, codes)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    String(row.id),
    String(row.name || ''),
    nounCloud,
    String(row.notes || ''),
    String(row.breadcrumb || ''),
    String(row.purchase_vendor || ''),
    codes
  );
}

export function refreshLocationFts(locationId: string): void {
  const db = getDb();
  db.prepare(`DELETE FROM locations_fts WHERE id = ?`).run(locationId);
  const row = db
    .prepare(`SELECT * FROM locations WHERE id = ?`)
    .get(locationId) as Record<string, unknown> | undefined;
  if (!row) return;
  const codes = parseJsonArray<string>(row.tag_codes_json as string).join(' ');
  db.prepare(
    `INSERT INTO locations_fts (id, name, breadcrumb, description, notes, codes)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(
    String(row.id),
    String(row.name || ''),
    String(row.breadcrumb || ''),
    String(row.description || ''),
    String(row.notes || ''),
    codes
  );
}

export function recomputeAllBreadcrumbs(): Map<string, string> {
  const db = getDb();
  const rows = db
    .prepare(`SELECT id, parent_id, name, breadcrumb FROM locations`)
    .all() as Array<{
    id: string;
    parent_id: string | null;
    name: string;
    breadcrumb: string;
  }>;

  const byId = new Map(rows.map((r) => [r.id, r]));
  const computed = new Map<string, string>();

  function buildPath(id: string, visited: Set<string>): string {
    if (computed.has(id)) return computed.get(id)!;
    const node = byId.get(id);
    if (!node) return '';
    if (visited.has(id) || !node.parent_id || !byId.has(node.parent_id)) {
      computed.set(id, node.name);
      return node.name;
    }
    visited.add(id);
    const parentPath = buildPath(node.parent_id, visited);
    const full = parentPath ? `${parentPath} > ${node.name}` : node.name;
    computed.set(id, full);
    return full;
  }

  const changedLocIds: string[] = [];
  const updateLoc = db.prepare(`UPDATE locations SET breadcrumb = ? WHERE id = ?`);
  for (const row of rows) {
    const bc = buildPath(row.id, new Set());
    if (bc !== row.breadcrumb) {
      updateLoc.run(bc, row.id);
      changedLocIds.push(row.id);
    }
  }

  for (const locId of changedLocIds) {
    refreshLocationFts(locId);
  }

  // Sync item breadcrumbs
  const itemRows = db
    .prepare(`SELECT id, location_id, breadcrumb FROM items`)
    .all() as Array<{ id: string; location_id: string | null; breadcrumb: string }>;
  const updateItem = db.prepare(`UPDATE items SET breadcrumb = ? WHERE id = ?`);
  for (const item of itemRows) {
    const targetBc =
      item.location_id && computed.has(item.location_id)
        ? computed.get(item.location_id)!
        : 'Unassigned';
    if (targetBc !== item.breadcrumb) {
      updateItem.run(targetBc, item.id);
      refreshItemFts(item.id);
    }
  }

  return computed;
}

export function getLocationPhotoMap(): Map<string, string | null> {
  const db = getDb();
  const rows = db
    .prepare(`SELECT id, photos_json FROM locations`)
    .all() as Array<{ id: string; photos_json: string }>;
  const map = new Map<string, string | null>();
  for (const r of rows) {
    const photos = parseJsonArray<string>(r.photos_json);
    map.set(r.id, photos[0] || null);
  }
  return map;
}

export function getLocationById(id: string): LocationRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM locations WHERE id = ?`)
    .get(id) as Record<string, unknown> | undefined;
  return row ? rowToLocation(row) : null;
}

export function getItemById(id: string): ItemRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM items WHERE id = ?`)
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;
  return rowToItem(row, getLocationPhotoMap());
}

export function getAllItems(): ItemRecord[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM items ORDER BY updated_at DESC, name COLLATE NOCASE ASC`)
    .all() as Array<Record<string, unknown>>;
  const photoMap = getLocationPhotoMap();
  return rows.map((r) => rowToItem(r, photoMap));
}

export function getAllLocationsWithStats(): LocationRecord[] {
  const db = getDb();
  const locRows = db
    .prepare(`SELECT * FROM locations ORDER BY breadcrumb COLLATE NOCASE ASC`)
    .all() as Array<Record<string, unknown>>;
  const locs = locRows.map(rowToLocation);

  const itemRows = db
    .prepare(
      `SELECT location_id, purchase_price, estimated_price, purchase_currency FROM items WHERE status != 'disposed'`
    )
    .all() as Array<{
    location_id: string | null;
    purchase_price: number | null;
    estimated_price: number | null;
    purchase_currency: string;
  }>;

  const childrenMap = new Map<string, string[]>();
  for (const l of locs) {
    if (l.parent_id) {
      const arr = childrenMap.get(l.parent_id) || [];
      arr.push(l.id);
      childrenMap.set(l.parent_id, arr);
    }
  }

  const directCount = new Map<string, number>();
  const directValues = new Map<string, Record<string, number>>();
  const directEstValues = new Map<string, Record<string, number>>();
  for (const item of itemRows) {
    if (!item.location_id) continue;
    directCount.set(item.location_id, (directCount.get(item.location_id) || 0) + 1);
    const cur = item.purchase_currency || 'EUR';
    if (item.purchase_price !== null && Number.isFinite(item.purchase_price)) {
      const bucket = directValues.get(item.location_id) || {};
      bucket[cur] = Number(((bucket[cur] || 0) + item.purchase_price).toFixed(2));
      directValues.set(item.location_id, bucket);
    }
    const combinedVal =
      item.purchase_price !== null && Number.isFinite(item.purchase_price)
        ? item.purchase_price
        : item.estimated_price !== null && Number.isFinite(item.estimated_price)
          ? item.estimated_price
          : null;
    if (combinedVal !== null) {
      const estBucket = directEstValues.get(item.location_id) || {};
      estBucket[cur] = Number(((estBucket[cur] || 0) + combinedVal).toFixed(2));
      directEstValues.set(item.location_id, estBucket);
    }
  }

  function collectSubtree(
    id: string,
    visited = new Set<string>()
  ): {
    count: number;
    values: Record<string, number>;
    estValues: Record<string, number>;
  } {
    if (visited.has(id)) return { count: 0, values: {}, estValues: {} };
    visited.add(id);
    let count = directCount.get(id) || 0;
    const values: Record<string, number> = { ...(directValues.get(id) || {}) };
    const estValues: Record<string, number> = {
      ...(directEstValues.get(id) || {}),
    };
    for (const childId of childrenMap.get(id) || []) {
      const sub = collectSubtree(childId, visited);
      count += sub.count;
      for (const [cur, val] of Object.entries(sub.values)) {
        values[cur] = Number(((values[cur] || 0) + val).toFixed(2));
      }
      for (const [cur, val] of Object.entries(sub.estValues)) {
        estValues[cur] = Number(((estValues[cur] || 0) + val).toFixed(2));
      }
    }
    return { count, values, estValues };
  }

  for (const l of locs) {
    l.direct_item_count = directCount.get(l.id) || 0;
    const sub = collectSubtree(l.id);
    l.recursive_item_count = sub.count;
    l.total_value_by_currency = sub.values;
    l.estimated_value_by_currency = sub.estValues;
  }

  return locs;
}

export function getDescendantLocationIds(rootId: string): string[] {
  const db = getDb();
  const rows = db
    .prepare(`SELECT id, parent_id FROM locations`)
    .all() as Array<{ id: string; parent_id: string | null }>;
  const childrenMap = new Map<string, string[]>();
  for (const r of rows) {
    if (r.parent_id) {
      const list = childrenMap.get(r.parent_id) || [];
      list.push(r.id);
      childrenMap.set(r.parent_id, list);
    }
  }
  const result: string[] = [];
  const visited = new Set<string>();
  function walk(id: string) {
    if (visited.has(id)) return;
    visited.add(id);
    result.push(id);
    for (const child of childrenMap.get(id) || []) {
      walk(child);
    }
  }
  walk(rootId);
  return result;
}

export function saveItemEmbedding(
  itemId: string,
  model: string,
  vector: number[],
  contentHash: string
): void {
  const db = getDb();
  const f32 = new Float32Array(vector);
  // Pre-normalize to unit vector for ultra-fast dot-product cosine similarity
  let normSq = 0;
  for (let i = 0; i < f32.length; i++) normSq += f32[i] * f32[i];
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < f32.length; i++) f32[i] /= norm;

  const buf = Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
  db.prepare(
    `
    INSERT INTO item_embeddings (item_id, model, dim, content_hash, vector, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(item_id) DO UPDATE SET
      model = excluded.model,
      dim = excluded.dim,
      content_hash = excluded.content_hash,
      vector = excluded.vector,
      updated_at = excluded.updated_at
  `
  ).run(itemId, model, f32.length, contentHash, buf, new Date().toISOString());

  db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('embedding_model', ?)`).run(
    model
  );
  db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('embedding_dim', ?)`).run(
    String(f32.length)
  );
}

export function getItemEmbeddingMeta(itemId: string): {
  model: string;
  content_hash: string;
} | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT model, content_hash FROM item_embeddings WHERE item_id = ?`)
    .get(itemId) as { model: string; content_hash: string } | undefined;
  return row || null;
}

export function getDbStats(): {
  locationCount: number;
  itemCount: number;
  needsReviewCount: number;
  missingPriceCount: number;
  embeddingCount: number;
  embeddingModel: string | null;
  embeddingDim: number | null;
} {
  const db = getDb();
  const locCount = (
    db.prepare(`SELECT COUNT(*) as c FROM locations`).get() as { c: number }
  ).c;
  const itemCount = (
    db.prepare(`SELECT COUNT(*) as c FROM items`).get() as { c: number }
  ).c;
  const needsReviewCount = (
    db
      .prepare(`SELECT COUNT(*) as c FROM items WHERE needs_review = 1`)
      .get() as { c: number }
  ).c;
  const missingPriceCount = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM items WHERE purchase_price IS NULL AND estimated_price IS NULL AND status != 'disposed'`
      )
      .get() as { c: number }
  ).c;
  const embCount = (
    db.prepare(`SELECT COUNT(*) as c FROM item_embeddings`).get() as { c: number }
  ).c;
  const modelRow = db
    .prepare(`SELECT value FROM meta WHERE key = 'embedding_model'`)
    .get() as { value: string } | undefined;
  const dimRow = db
    .prepare(`SELECT value FROM meta WHERE key = 'embedding_dim'`)
    .get() as { value: string } | undefined;

  return {
    locationCount: locCount,
    itemCount,
    needsReviewCount,
    missingPriceCount,
    embeddingCount: embCount,
    embeddingModel: modelRow?.value || null,
    embeddingDim: dimRow ? Number(dimRow.value) : null,
  };
}

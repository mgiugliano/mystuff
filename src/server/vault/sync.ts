import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getConfig } from '../config.js';
import {
  computeItemFilename,
  computeLocationFilename,
  parseItemMarkdown,
  parseLocationMarkdown,
  serializeItemMarkdown,
  serializeLocationMarkdown,
} from './markdown.js';
import {
  deleteItemFromDb,
  deleteLocationFromDb,
  getDb,
  getDescendantLocationIds,
  getItemById,
  getLocationById,
  recomputeAllBreadcrumbs,
  rowToItem,
  rowToLocation,
  upsertItemInDb,
  upsertLocationInDb,
} from '../db/sqlite.js';
import type { ItemRecord, LocationRecord } from '../../shared/types.js';

const recentSelfWrites = new Map<string, { hash: string; expiresAt: number }>();

function hashContent(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function markSelfWrite(absPath: string, contentOrDeleted: string): void {
  const hash =
    contentOrDeleted === '__DELETED__'
      ? '__DELETED__'
      : hashContent(contentOrDeleted);
  recentSelfWrites.set(path.resolve(absPath), {
    hash,
    expiresAt: Date.now() + 4000,
  });
}

export function isRecentSelfWrite(absPath: string, diskContent?: string): boolean {
  const resolved = path.resolve(absPath);
  const entry = recentSelfWrites.get(resolved);
  if (!entry) return false;
  if (Date.now() > entry.expiresAt) {
    recentSelfWrites.delete(resolved);
    return false;
  }
  if (diskContent === undefined) {
    return entry.hash === '__DELETED__';
  }
  return entry.hash === hashContent(diskContent);
}

function writeVaultFileAtomic(absPath: string, content: string): void {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  markSelfWrite(absPath, content);
  const tmpPath = `${absPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, absPath);
}

function removeVaultFileSafe(absPath: string): void {
  if (!fs.existsSync(absPath)) return;
  markSelfWrite(absPath, '__DELETED__');
  try {
    fs.unlinkSync(absPath);
  } catch {
    // ignore if already deleted
  }
}

export function syncVaultFromDisk(): {
  locationsLoaded: number;
  itemsLoaded: number;
} {
  const cfg = getConfig();
  const locDir = path.join(cfg.vaultPath, 'Locations');
  const itemDir = path.join(cfg.vaultPath, 'Items');
  fs.mkdirSync(locDir, { recursive: true });
  fs.mkdirSync(itemDir, { recursive: true });

  const db = getDb();

  // 1. Scan Locations/*.md
  const locFiles = fs
    .readdirSync(locDir)
    .filter((f) => f.endsWith('.md') && !f.startsWith('.'));
  const seenLocIds = new Set<string>();

  for (const file of locFiles) {
    const fullPath = path.join(locDir, file);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const loc = parseLocationMarkdown(raw, file);
    seenLocIds.add(loc.id);
    upsertLocationInDb(loc);
  }

  const existingLocs = db
    .prepare(`SELECT id FROM locations`)
    .all() as Array<{ id: string }>;
  for (const row of existingLocs) {
    if (!seenLocIds.has(row.id)) {
      deleteLocationFromDb(row.id);
    }
  }

  // 2. Scan Items/*.md
  const itemFiles = fs
    .readdirSync(itemDir)
    .filter((f) => f.endsWith('.md') && !f.startsWith('.'));
  const seenItemIds = new Set<string>();

  for (const file of itemFiles) {
    const fullPath = path.join(itemDir, file);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const item = parseItemMarkdown(raw, file);
    seenItemIds.add(item.id);
    upsertItemInDb(item);
  }

  const existingItems = db
    .prepare(`SELECT id FROM items`)
    .all() as Array<{ id: string }>;
  for (const row of existingItems) {
    if (!seenItemIds.has(row.id)) {
      deleteItemFromDb(row.id);
    }
  }

  // 3. Recompute breadcrumbs across full tree
  recomputeAllBreadcrumbs();

  return {
    locationsLoaded: seenLocIds.size,
    itemsLoaded: seenItemIds.size,
  };
}

export function saveLocationAndSyncVault(loc: LocationRecord): LocationRecord {
  const cfg = getConfig();
  const locDir = path.join(cfg.vaultPath, 'Locations');
  const itemDir = path.join(cfg.vaultPath, 'Items');
  const db = getDb();

  // Prevent self-parenting or cycles
  if (loc.parent_id) {
    const descendants = new Set(getDescendantLocationIds(loc.id));
    if (descendants.has(loc.parent_id)) {
      loc.parent_id = null;
    }
  }

  const prevLoc = getLocationById(loc.id);
  loc.md_filename = prevLoc?.md_filename || `${loc.name}.md`;
  upsertLocationInDb(loc);
  recomputeAllBreadcrumbs();

  // Determine affected locations (this location + any descendants whose breadcrumb changed)
  const affectedLocIds = getDescendantLocationIds(loc.id);
  const allLocRows = db
    .prepare(`SELECT * FROM locations ORDER BY breadcrumb COLLATE NOCASE ASC`)
    .all() as Array<Record<string, unknown>>;
  const allLocs = allLocRows.map(rowToLocation);
  const locMap = new Map(allLocs.map((l) => [l.id, l]));

  const takenFilenames = new Set<string>();
  for (const l of allLocs) {
    if (!affectedLocIds.includes(l.id) && l.md_filename) {
      takenFilenames.add(l.md_filename.toLowerCase());
    }
  }

  // Assign clean filenames for affected locations first
  const oldFilenames = new Map<string, string>();
  for (const id of affectedLocIds) {
    const record = locMap.get(id);
    if (!record) continue;
    if (record.md_filename) {
      oldFilenames.set(id, record.md_filename);
    }
    const nextFilename = computeLocationFilename(
      record.breadcrumb,
      record.id,
      takenFilenames
    );
    takenFilenames.add(nextFilename.toLowerCase());
    record.md_filename = nextFilename;
    db.prepare(`UPDATE locations SET md_filename = ? WHERE id = ?`).run(
      nextFilename,
      id
    );
  }

  // Write updated location .md files and remove renamed old files
  for (const id of affectedLocIds) {
    const record = locMap.get(id);
    if (!record || !record.md_filename) continue;
    const parent = record.parent_id ? locMap.get(record.parent_id) : null;
    const md = serializeLocationMarkdown(
      record,
      parent && parent.md_filename
        ? { breadcrumb: parent.breadcrumb, md_filename: parent.md_filename }
        : null
    );
    const targetPath = path.join(locDir, record.md_filename);
    writeVaultFileAtomic(targetPath, md);

    const prevName = oldFilenames.get(id);
    if (prevName && prevName !== record.md_filename) {
      removeVaultFileSafe(path.join(locDir, prevName));
    }
  }

  // Also rewrite items inside affected locations so their relative Location link stays accurate
  for (const locId of affectedLocIds) {
    const locRecord = locMap.get(locId);
    if (!locRecord) continue;
    const itemRows = db
      .prepare(`SELECT * FROM items WHERE location_id = ?`)
      .all(locId) as Array<Record<string, unknown>>;
    for (const r of itemRows) {
      const item = rowToItem(r);
      const filename = item.md_filename || computeItemFilename(item);
      const md = serializeItemMarkdown(item, {
        breadcrumb: locRecord.breadcrumb,
        md_filename: locRecord.md_filename || `${locRecord.name}.md`,
      });
      writeVaultFileAtomic(path.join(itemDir, filename), md);
    }
  }

  return getLocationById(loc.id)!;
}

export function removeLocationAndSyncVault(id: string): boolean {
  const cfg = getConfig();
  const locDir = path.join(cfg.vaultPath, 'Locations');
  const itemDir = path.join(cfg.vaultPath, 'Items');
  const db = getDb();

  const existing = getLocationById(id);
  if (!existing) return false;

  // Find direct children & items before deletion so we can update their .md links
  const childLocRows = db
    .prepare(`SELECT id FROM locations WHERE parent_id = ?`)
    .all(id) as Array<{ id: string }>;
  const orphanItemRows = db
    .prepare(`SELECT id FROM items WHERE location_id = ?`)
    .all(id) as Array<{ id: string }>;

  if (existing.md_filename) {
    removeVaultFileSafe(path.join(locDir, existing.md_filename));
  }
  deleteLocationFromDb(id);
  recomputeAllBreadcrumbs();

  for (const child of childLocRows) {
    const childLoc = getLocationById(child.id);
    if (childLoc) {
      saveLocationAndSyncVault(childLoc);
    }
  }

  for (const row of orphanItemRows) {
    const item = getItemById(row.id);
    if (item) {
      const filename = item.md_filename || computeItemFilename(item);
      const md = serializeItemMarkdown(item, null);
      writeVaultFileAtomic(path.join(itemDir, filename), md);
    }
  }

  return true;
}

export function saveItemAndSyncVault(item: ItemRecord): ItemRecord {
  const cfg = getConfig();
  const itemDir = path.join(cfg.vaultPath, 'Items');

  const prev = getItemById(item.id);
  const nextFilename = computeItemFilename(item);
  item.md_filename = nextFilename;

  upsertItemInDb(item);
  const saved = getItemById(item.id)!;
  const loc = saved.location_id ? getLocationById(saved.location_id) : null;

  const md = serializeItemMarkdown(
    saved,
    loc && loc.md_filename
      ? { breadcrumb: loc.breadcrumb, md_filename: loc.md_filename }
      : null
  );

  writeVaultFileAtomic(path.join(itemDir, nextFilename), md);
  if (prev?.md_filename && prev.md_filename !== nextFilename) {
    removeVaultFileSafe(path.join(itemDir, prev.md_filename));
  }

  return saved;
}

export function removeItemAndSyncVault(id: string): boolean {
  const cfg = getConfig();
  const itemDir = path.join(cfg.vaultPath, 'Items');
  const existing = getItemById(id);
  if (!existing) return false;

  if (existing.md_filename) {
    removeVaultFileSafe(path.join(itemDir, existing.md_filename));
  }
  deleteItemFromDb(id);
  return true;
}

export function handleExternalMarkdownChange(absPath: string): void {
  if (!absPath.endsWith('.md')) return;
  const base = path.basename(absPath);
  if (base.startsWith('.') || base.includes('.tmp-')) return;
  if (!fs.existsSync(absPath)) return;

  const raw = fs.readFileSync(absPath, 'utf8');
  if (isRecentSelfWrite(absPath, raw)) return;

  const cfg = getConfig();
  const rel = path.relative(cfg.vaultPath, absPath);
  const parts = rel.split(path.sep);
  if (parts.length !== 2) return;

  const [folder, filename] = parts;
  const db = getDb();

  if (folder === 'Locations') {
    const loc = parseLocationMarkdown(raw, filename);
    // If file was renamed in Obsidian, clean up any old md_filename entry for same id
    upsertLocationInDb(loc);
    recomputeAllBreadcrumbs();
  } else if (folder === 'Items') {
    const item = parseItemMarkdown(raw, filename);
    // Check if an older row with different ID had this filename (e.g. frontmatter id edited)
    const stale = db
      .prepare(`SELECT id FROM items WHERE md_filename = ? AND id != ?`)
      .get(filename, item.id) as { id: string } | undefined;
    if (stale) {
      deleteItemFromDb(stale.id);
    }
    upsertItemInDb(item);
  }
}

export function handleExternalMarkdownUnlink(absPath: string): void {
  if (!absPath.endsWith('.md')) return;
  if (isRecentSelfWrite(absPath)) return;

  const cfg = getConfig();
  const rel = path.relative(cfg.vaultPath, absPath);
  const parts = rel.split(path.sep);
  if (parts.length !== 2) return;

  const [folder, filename] = parts;
  const db = getDb();

  if (folder === 'Locations') {
    const row = db
      .prepare(`SELECT id FROM locations WHERE md_filename = ?`)
      .get(filename) as { id: string } | undefined;
    if (row) {
      deleteLocationFromDb(row.id);
      recomputeAllBreadcrumbs();
    }
  } else if (folder === 'Items') {
    const row = db
      .prepare(`SELECT id FROM items WHERE md_filename = ?`)
      .get(filename) as { id: string } | undefined;
    if (row) {
      deleteItemFromDb(row.id);
    }
  }
}

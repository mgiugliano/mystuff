import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import type {
  AttachmentRef,
  AttachmentType,
  ItemRecord,
  ItemStatus,
  LocationIconKey,
  LocationRecord,
} from '../../shared/types.js';

const NOTES_MARKER = '<!-- mystuff:notes -->';

const VALID_LOCATION_ICONS = new Set<LocationIconKey>([
  'folder',
  'house',
  'room',
  'closet',
  'bedside',
  'drawers',
  'shelf',
  'box',
  'bin',
  'toolbox',
  'kitchen',
  'bathroom',
  'bedroom',
  'living',
  'garage',
  'bag',
]);

const VALID_STATUSES = new Set<ItemStatus>([
  'available',
  'in_use',
  'lent_out',
  'in_repair',
  'missing',
  'disposed',
]);

const VALID_ATT_TYPES = new Set<AttachmentType>([
  'photo',
  'manual',
  'invoice',
  'other',
]);

export function generateId(prefix: 'loc' | 'itm'): string {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

export function sanitizeFilenamePart(input: string): string {
  const cleaned = input
    .replace(/[/\\:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  return cleaned || 'Untitled';
}

export function encodeMdPath(relPath: string): string {
  return relPath
    .split('/')
    .map((seg) =>
      seg === '..' || seg === '.' ? seg : encodeURIComponent(seg)
    )
    .join('/');
}

function splitFrontmatter(raw: string): {
  data: Record<string, unknown>;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { data: {}, body: normalized.trim() };
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  const altEndIdx =
    endIdx === -1 && normalized.endsWith('\n---')
      ? normalized.length - 4
      : endIdx;
  if (altEndIdx === -1) {
    return { data: {}, body: normalized.trim() };
  }
  const yamlBlock = normalized.slice(4, altEndIdx);
  const body = normalized.slice(altEndIdx + 4).replace(/^\n+/, '');
  try {
    const parsed = YAML.parse(yamlBlock);
    return {
      data: parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {},
      body,
    };
  } catch {
    return { data: {}, body };
  }
}

function extractUserNotes(body: string): string {
  const markerIdx = body.indexOf(NOTES_MARKER);
  if (markerIdx !== -1) {
    return body.slice(markerIdx + NOTES_MARKER.length).replace(/^\n+/, '').trimEnd();
  }
  // Fallback when a note was created/edited manually in Obsidian without the marker:
  // strip only auto-generated header lines so we never lose user prose.
  const lines = body.split('\n');
  const kept: string[] = [];
  let skippingHeader = true;
  for (const line of lines) {
    const trimmed = line.trim();
    if (
      skippingHeader &&
      (trimmed === '' ||
        trimmed.startsWith('Location: [') ||
        trimmed.startsWith('Parent: [') ||
        /^!\[.*\]\(\.\.\/attachments\/.+\)$/.test(trimmed) ||
        /^- (📄|🧾|📎) \[.*\]\(\.\.\/attachments\/.+\)/.test(trimmed))
    ) {
      continue;
    }
    skippingHeader = false;
    kept.push(line);
  }
  return kept.join('\n').trim();
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((v) => (v === null || v === undefined ? '' : String(v).trim()))
    .filter(Boolean);
}

function extractAttachmentFilename(relOrBase: string): string {
  const decoded = decodeURIComponent(relOrBase.trim());
  return path.posix.basename(decoded.replace(/\\/g, '/'));
}

export function parseLocationMarkdown(
  raw: string,
  mdFilename: string
): LocationRecord {
  const { data, body } = splitFrontmatter(raw);
  const baseNoExt = mdFilename.replace(/\.md$/i, '');
  const idMatch = baseNoExt.match(/\[(loc_[a-z0-9]+)\]$/i);

  const id =
    (typeof data.id === 'string' && data.id.trim()) ||
    (idMatch ? idMatch[1] : 'loc_' + crypto.createHash('sha1').update(mdFilename).digest('hex').slice(0, 8));

  const fallbackName = baseNoExt.replace(/\s*\[loc_[a-z0-9]+\]$/i, '').split(' - ').pop() || baseNoExt;
  const name =
    (typeof data.name === 'string' && data.name.trim()) || fallbackName;

  const rawIcon = typeof data.icon === 'string' ? (data.icon.trim() as LocationIconKey) : 'folder';
  const icon: LocationIconKey = VALID_LOCATION_ICONS.has(rawIcon) ? rawIcon : 'folder';

  const parent_id =
    typeof data.parent_id === 'string' && data.parent_id.trim()
      ? data.parent_id.trim()
      : null;

  const breadcrumb =
    typeof data.breadcrumb === 'string' && data.breadcrumb.trim()
      ? data.breadcrumb.trim()
      : name;

  const description =
    typeof data.description === 'string' ? data.description.trim() : '';

  const tag_codes = Array.from(new Set(asStringArray(data.tag_codes)));
  const photos = asStringArray(data.photos).map(extractAttachmentFilename);

  const now = new Date().toISOString();
  const created_at =
    typeof data.created_at === 'string' && data.created_at
      ? data.created_at
      : now;
  const updated_at =
    typeof data.updated_at === 'string' && data.updated_at
      ? data.updated_at
      : created_at;

  return {
    id,
    name,
    icon,
    parent_id,
    breadcrumb,
    description,
    notes: extractUserNotes(body),
    tag_codes,
    photos,
    md_filename: mdFilename,
    created_at,
    updated_at,
  };
}

export function serializeLocationMarkdown(
  loc: LocationRecord,
  parentInfo?: { breadcrumb: string; md_filename: string } | null
): string {
  const frontmatter = {
    id: loc.id,
    type: 'location',
    name: loc.name,
    icon: loc.icon || 'folder',
    parent_id: loc.parent_id || null,
    breadcrumb: loc.breadcrumb || loc.name,
    description: loc.description || '',
    tag_codes: loc.tag_codes || [],
    photos: (loc.photos || []).map((f) => `../attachments/${f}`),
    created_at: loc.created_at,
    updated_at: loc.updated_at,
  };

  const yamlStr = YAML.stringify(frontmatter, { lineWidth: 0 }).trimEnd();
  const headerLines: string[] = [];

  if (parentInfo && parentInfo.md_filename) {
    headerLines.push(
      `Parent: [${parentInfo.breadcrumb}](${encodeMdPath(parentInfo.md_filename)})`
    );
  }
  for (const photo of loc.photos || []) {
    headerLines.push(
      `![${loc.name}](../attachments/${encodeURIComponent(photo)})`
    );
  }

  const headerBlock = headerLines.length > 0 ? headerLines.join('\n') + '\n\n' : '';
  const notesBlock = loc.notes ? `\n${loc.notes.trimEnd()}\n` : '\n';

  return `---\n${yamlStr}\n---\n\n${headerBlock}${NOTES_MARKER}${notesBlock}`;
}

export function parseItemMarkdown(raw: string, mdFilename: string): ItemRecord {
  const { data, body } = splitFrontmatter(raw);
  const baseNoExt = mdFilename.replace(/\.md$/i, '');
  const idMatch = baseNoExt.match(/\[(itm_[a-z0-9]+)\]$/i);

  const id =
    (typeof data.id === 'string' && data.id.trim()) ||
    (idMatch ? idMatch[1] : 'itm_' + crypto.createHash('sha1').update(mdFilename).digest('hex').slice(0, 8));

  const fallbackName = baseNoExt.replace(/\s*\[itm_[a-z0-9]+\]$/i, '').trim() || baseNoExt;
  const name =
    (typeof data.name === 'string' && data.name.trim()) || fallbackName;

  const location_id =
    typeof data.location_id === 'string' && data.location_id.trim()
      ? data.location_id.trim()
      : null;

  const rawStatus = typeof data.status === 'string' ? (data.status as ItemStatus) : 'available';
  const status: ItemStatus = VALID_STATUSES.has(rawStatus) ? rawStatus : 'available';

  const loaned_to =
    typeof data.loaned_to === 'string' && data.loaned_to.trim()
      ? data.loaned_to.trim()
      : null;
  const loaned_at =
    typeof data.loaned_at === 'string' && data.loaned_at.trim()
      ? data.loaned_at.trim()
      : null;
  const loan_note =
    typeof data.loan_note === 'string' && data.loan_note.trim()
      ? data.loan_note.trim()
      : null;

  const quantity =
    typeof data.quantity === 'number' && Number.isFinite(data.quantity)
      ? data.quantity
      : Number.isFinite(Number(data.quantity)) && data.quantity !== null && data.quantity !== undefined && data.quantity !== ''
        ? Number(data.quantity)
        : 1;

  const unit =
    typeof data.unit === 'string' && data.unit.trim() ? data.unit.trim() : 'pcs';

  const min_quantity =
    typeof data.min_quantity === 'number' && Number.isFinite(data.min_quantity)
      ? data.min_quantity
      : data.min_quantity !== null && data.min_quantity !== undefined && data.min_quantity !== '' && Number.isFinite(Number(data.min_quantity))
        ? Number(data.min_quantity)
        : null;

  const tag_codes = Array.from(new Set(asStringArray(data.tag_codes)));
  const product_barcodes = Array.from(new Set(asStringArray(data.product_barcodes)));
  const noun_cloud = Array.from(new Set(asStringArray(data.noun_cloud)));

  const purchase_vendor =
    typeof data.purchase_vendor === 'string' && data.purchase_vendor.trim()
      ? data.purchase_vendor.trim()
      : null;

  const purchase_price =
    typeof data.purchase_price === 'number' && Number.isFinite(data.purchase_price)
      ? data.purchase_price
      : data.purchase_price !== null && data.purchase_price !== undefined && data.purchase_price !== '' && Number.isFinite(Number(data.purchase_price))
        ? Number(data.purchase_price)
        : null;

  const purchase_currency =
    typeof data.purchase_currency === 'string' && data.purchase_currency.trim()
      ? data.purchase_currency.trim().toUpperCase()
      : 'EUR';

  const purchase_date =
    typeof data.purchase_date === 'string' && data.purchase_date.trim()
      ? data.purchase_date.trim()
      : null;

  const estimated_price =
    typeof data.estimated_price === 'number' && Number.isFinite(data.estimated_price)
      ? data.estimated_price
      : data.estimated_price !== null &&
          data.estimated_price !== undefined &&
          data.estimated_price !== '' &&
          Number.isFinite(Number(data.estimated_price))
        ? Number(data.estimated_price)
        : null;

  const price_source =
    typeof data.price_source === 'string' && data.price_source.trim()
      ? data.price_source.trim()
      : null;

  const needs_review = Boolean(data.needs_review);

  const warranty_until =
    typeof data.warranty_until === 'string' && data.warranty_until.trim()
      ? data.warranty_until.trim()
      : null;

  const attachments: AttachmentRef[] = [];
  if (Array.isArray(data.attachments)) {
    for (const rawAtt of data.attachments) {
      if (rawAtt && typeof rawAtt === 'object') {
        const obj = rawAtt as Record<string, unknown>;
        const rawPath = typeof obj.path === 'string' ? obj.path : typeof obj.filename === 'string' ? obj.filename : '';
        if (!rawPath) continue;
        const filename = extractAttachmentFilename(rawPath);
        const rawType = typeof obj.type === 'string' ? (obj.type as AttachmentType) : 'other';
        const type: AttachmentType = VALID_ATT_TYPES.has(rawType) ? rawType : 'other';
        const attName =
          typeof obj.name === 'string' && obj.name.trim()
            ? obj.name.trim()
            : filename;
        attachments.push({
          type,
          path: `../attachments/${filename}`,
          filename,
          name: attName,
        });
      }
    }
  }

  const now = new Date().toISOString();
  const created_at =
    typeof data.created_at === 'string' && data.created_at
      ? data.created_at
      : now;
  const updated_at =
    typeof data.updated_at === 'string' && data.updated_at
      ? data.updated_at
      : created_at;

  return {
    id,
    name,
    location_id,
    breadcrumb: typeof data.breadcrumb === 'string' ? data.breadcrumb : 'Unassigned',
    status,
    loaned_to,
    loaned_at,
    loan_note,
    quantity,
    unit,
    min_quantity,
    tag_codes,
    product_barcodes,
    noun_cloud,
    purchase_vendor,
    purchase_price,
    purchase_currency,
    purchase_date,
    estimated_price,
    price_source,
    warranty_until,
    needs_review,
    attachments,
    notes: extractUserNotes(body),
    md_filename: mdFilename,
    created_at,
    updated_at,
  };
}

export function serializeItemMarkdown(
  item: ItemRecord,
  locationInfo?: { breadcrumb: string; md_filename: string } | null
): string {
  const frontmatter = {
    id: item.id,
    type: 'item',
    name: item.name,
    location_id: item.location_id || null,
    status: item.status,
    loaned_to: item.loaned_to || null,
    loaned_at: item.loaned_at || null,
    loan_note: item.loan_note || null,
    quantity: item.quantity,
    unit: item.unit || 'pcs',
    min_quantity: item.min_quantity ?? null,
    tag_codes: item.tag_codes || [],
    product_barcodes: item.product_barcodes || [],
    noun_cloud: item.noun_cloud || [],
    purchase_vendor: item.purchase_vendor || null,
    purchase_price: item.purchase_price ?? null,
    purchase_currency: item.purchase_currency || 'EUR',
    purchase_date: item.purchase_date || null,
    estimated_price: item.estimated_price ?? null,
    price_source: item.price_source || null,
    warranty_until: item.warranty_until || null,
    needs_review: Boolean(item.needs_review),
    attachments: (item.attachments || []).map((a) => ({
      type: a.type,
      path: `../attachments/${a.filename}`,
      name: a.name,
    })),
    created_at: item.created_at,
    updated_at: item.updated_at,
  };

  const yamlStr = YAML.stringify(frontmatter, { lineWidth: 0 }).trimEnd();
  const headerLines: string[] = [];

  if (locationInfo && locationInfo.md_filename) {
    headerLines.push(
      `Location: [${locationInfo.breadcrumb}](../Locations/${encodeMdPath(locationInfo.md_filename)})`
    );
  }

  for (const att of item.attachments || []) {
    if (att.type === 'photo') {
      headerLines.push(
        `![${item.name}](../attachments/${encodeURIComponent(att.filename)})`
      );
    } else {
      const icon = att.type === 'manual' ? '📄' : att.type === 'invoice' ? '🧾' : '📎';
      headerLines.push(
        `- ${icon} [${att.name}](../attachments/${encodeURIComponent(att.filename)}) (${att.type})`
      );
    }
  }

  const headerBlock = headerLines.length > 0 ? headerLines.join('\n') + '\n\n' : '';
  const notesBlock = item.notes ? `\n${item.notes.trimEnd()}\n` : '\n';

  return `---\n${yamlStr}\n---\n\n${headerBlock}${NOTES_MARKER}${notesBlock}`;
}

export function computeItemFilename(item: { id: string; name: string }): string {
  return `${sanitizeFilenamePart(item.name)} [${item.id}].md`;
}

export function computeLocationFilename(
  breadcrumb: string,
  id: string,
  takenFilenames: Set<string>
): string {
  const readableBase = sanitizeFilenamePart(breadcrumb.replace(/\s*>\s*/g, ' - '));
  const candidate = `${readableBase}.md`;
  if (!takenFilenames.has(candidate.toLowerCase())) {
    return candidate;
  }
  return `${readableBase} [${id}].md`;
}

export function computeEmbeddingContentHash(item: {
  name: string;
  notes: string;
  noun_cloud: string[];
}): string {
  const text = `${item.name}\n${(item.noun_cloud || []).join(', ')}\n${item.notes || ''}`;
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
}

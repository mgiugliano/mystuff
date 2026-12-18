export type ItemStatus =
  | 'available'
  | 'in_use'
  | 'lent_out'
  | 'in_repair'
  | 'missing'
  | 'disposed';

export type AttachmentType = 'photo' | 'manual' | 'invoice' | 'other';

export interface AttachmentRef {
  type: AttachmentType;
  /** Relative path from note folder, e.g. ../attachments/itm_abc_1.webp */
  path: string;
  /** Basename inside vault/attachments/ */
  filename: string;
  /** Human-readable original/display label */
  name: string;
}

export type LocationIconKey =
  | 'folder'
  | 'house'
  | 'room'
  | 'closet'
  | 'bedside'
  | 'drawers'
  | 'shelf'
  | 'box'
  | 'bin'
  | 'toolbox'
  | 'kitchen'
  | 'bathroom'
  | 'bedroom'
  | 'living'
  | 'garage'
  | 'bag';

export interface LocationRecord {
  id: string;
  name: string;
  icon?: LocationIconKey;
  parent_id: string | null;
  breadcrumb: string;
  description: string;
  notes: string;
  tag_codes: string[];
  /** Filenames inside vault/attachments/ */
  photos: string[];
  md_filename?: string;
  created_at: string;
  updated_at: string;
  direct_item_count?: number;
  recursive_item_count?: number;
  total_value_by_currency?: Record<string, number>;
  estimated_value_by_currency?: Record<string, number>;
}

export type ItemFilterType =
  | 'all'
  | 'needs_review'
  | 'lent_out'
  | 'low_stock'
  | 'warranty_expiring';

export interface ItemRecord {
  id: string;
  name: string;
  location_id: string | null;
  breadcrumb: string;
  location_photo?: string | null;
  status: ItemStatus;
  loaned_to: string | null;
  loaned_at: string | null;
  loan_note: string | null;
  quantity: number;
  unit: string;
  min_quantity: number | null;
  tag_codes: string[];
  product_barcodes: string[];
  noun_cloud: string[];
  purchase_vendor: string | null;
  purchase_price: number | null;
  purchase_currency: string;
  purchase_date: string | null;
  estimated_price: number | null;
  price_source: string | null;
  warranty_until: string | null;
  needs_review: boolean;
  attachments: AttachmentRef[];
  notes: string;
  md_filename?: string;
  created_at: string;
  updated_at: string;
  score?: number;
}

export type VisionProviderType = 'gemini' | 'openai-compat';
export type EmbeddingProviderType = 'gemini' | 'openai-compat' | 'none';

export interface AIConfig {
  visionProvider: VisionProviderType;
  geminiApiKey: string;
  geminiVisionModel: string;
  openaiCompatBaseUrl: string;
  openaiCompatApiKey: string;
  openaiCompatVisionModel: string;
  embeddingProvider: EmbeddingProviderType;
  geminiEmbeddingModel: string;
  openaiCompatEmbeddingBaseUrl: string;
  openaiCompatEmbeddingApiKey: string;
  openaiCompatEmbeddingModel: string;
}

export interface PublicAppSettings {
  vaultPath: string;
  cacheDir: string;
  vaultId: string;
  publicUrl: string;
  pinEnabled: boolean;
  agent: {
    tokenPreview: string;
    localMcpUrl: string;
    publicMcpUrl: string;
  };
  stats: {
    locationCount: number;
    itemCount: number;
    needsReviewCount: number;
    missingPriceCount: number;
    embeddingCount: number;
    embeddingModel: string | null;
    embeddingDim: number | null;
  };
  ai: {
    visionProvider: VisionProviderType;
    hasGeminiApiKey: boolean;
    geminiApiKeyPreview: string;
    geminiVisionModel: string;
    openaiCompatBaseUrl: string;
    hasOpenaiCompatApiKey: boolean;
    openaiCompatApiKeyPreview: string;
    openaiCompatVisionModel: string;
    embeddingProvider: EmbeddingProviderType;
    geminiEmbeddingModel: string;
    openaiCompatEmbeddingBaseUrl: string;
    hasOpenaiCompatEmbeddingApiKey: boolean;
    openaiCompatEmbeddingModel: string;
  };
}

export interface AIAnalyzeResult {
  name: string;
  description: string;
  noun_cloud: string[];
  purchase_vendor: string | null;
  purchase_price: number | null;
  purchase_currency: string | null;
  purchase_date: string | null;
  warranty_until: string | null;
  quantity?: number;
  unit?: string;
}

export interface LocationSuggestion {
  location: LocationRecord;
  score: number;
  sample_items: string[];
}

export interface TagResolution {
  found: boolean;
  code: string;
  code_kind?: 'tag' | 'ean';
  entity_type?: 'location' | 'item';
  location?: LocationRecord;
  item?: ItemRecord;
  location_items?: ItemRecord[];
}

export interface SyncSnapshot {
  synced_at: string;
  vault_id: string;
  public_url: string;
  locations: LocationRecord[];
  items: ItemRecord[];
}

export type CompanionShotKind = 'photo' | 'invoice' | 'barcode';

export interface CompanionShot {
  index: number;
  id: string;
  kind: CompanionShotKind;
  base64?: string;
  mimeType?: string;
  originalName?: string;
  barcode?: string;
  createdAt: string;
}

export interface PriceEstimateResult {
  estimated_price: number | null;
  currency: string;
  confidence: 'high' | 'medium' | 'low';
  price_source: string;
}

export interface CompanionSessionInfo {
  id: string;
  label: string;
  phoneConnected: boolean;
  shotCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AskMoveProposal {
  item_ids: string[];
  item_names: string[];
  target_location_id: string | null;
  target_location_breadcrumb: string;
}

export interface AskInventoryResponse {
  answer: string;
  matchedItems: ItemRecord[];
  matchedLocations: LocationRecord[];
  proposedMove: AskMoveProposal | null;
  meta: {
    provider: VisionProviderType;
    model: string;
    endpoint: string;
    elapsedMs: number;
    catalogSize: number;
  };
}

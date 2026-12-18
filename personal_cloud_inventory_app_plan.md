# My Stuff — Architecture & Engineering Plan

## 1. Product Vision & Core Principles

**My Stuff** is a personal, local-first inventory Progressive Web App (PWA) running as a lightweight single Node.js process on your Mac (and easily movable later to a Mac Mini on your Tailnet), accessible privately from your phone over **Tailscale HTTPS**, and backed directly by a **portable Markdown vault** compatible with **Obsidian** and **Zen Notes**.

### Key Architectural Guarantees
1. **Markdown Vault as Source of Truth:** Every Location and Item is a clean `.md` file with YAML frontmatter and relative attachment links inside `./vault/`. You can read, search, link, and edit notes directly in Obsidian or Zen Notes.
2. **Dropbox-Safe & 100% Relocatable:** The binary SQLite search/vector index lives *outside* the vault folder (`~/.mystuff/`), preventing Dropbox WAL file corruption and making `./vault/` trivially movable into an existing Obsidian/Zen Notes vault later by changing a single path setting.
3. **Works Offline When the Laptop Sleeps:** The mobile PWA caches the UI shell, full item/location catalog (including English + Italian AI synonyms), and thumbnails in IndexedDB (`Dexie.js`). You can search where things are, inspect closet contents, tap NFC stickers, and queue new drafts even when your laptop lid is closed.
4. **Optional Physical Tags, Bidirectional Lookup:** Natural descriptions (*"Kitchen -> Gray Closet"*, *"Bathroom -> Below the Sink"* + reference photo) work without any stickers. Optionally attach **NFC tags (NTAG213/215)**, **QR stickers**, or **1D/product barcodes (EAN/UPC/ISBN)** to closets, boxes, or items.
5. **Pluggable Multi-Provider AI:** Switch freely between **Google Gemini API** and local or Tailscale-hosted **OpenAI-compatible servers (`oMLX`, Splash, Ollama, LM Studio)** running on your laptop or Mac Mini, independently for Vision/Extraction and Embeddings.

---

## 2. System Architecture

```mermaid
flowchart LR
  subgraph Phone["Mobile Phone (Tailscale)"]
    PWA["Vite + React PWA"]
    IDB["IndexedDB Cache + Outbox"]
    Cam["Camera (Photos / QR / EAN) & NFC Tap"]
    PWA <--> IDB
    Cam --> PWA
  end

  subgraph Mac["Mac Laptop (or Mac Mini)"]
    TS["tailscale serve (HTTPS)"]
    Srv["Single Node.js Process (Hono API + Static PWA)"]
    Watch["Chokidar Vault Watcher"]
    DB[("~/.mystuff/index.sqlite (FTS5 + Vector Search)")]
    TS --> Srv
    Srv <--> DB
    Srv <--> Watch
  end

  subgraph Storage["Portable Vault (./vault -> Obsidian / Zen Notes)"]
    MD["Locations/*.md & Items/*.md"]
    Att["attachments/ (Photos, Manuals, Invoices)"]
  end

  subgraph AI["Pluggable AI Providers"]
    Gem["Gemini API (Cloud)"]
    OMLX["oMLX / OpenAI-Compatible (Local or Tailscale Mac Mini)"]
  end

  PWA <-->|"HTTPS + PIN Cookie"| TS
  Watch <-->|"Bidirectional Sync"| MD
  Srv <--> Att
  Srv --> Gem
  Srv --> OMLX
```

---

## 3. Portable Vault & Obsidian / Zen Notes Design

> [!IMPORTANT]
> Keeping `index.sqlite` in `~/.mystuff/<vault-id>/` instead of `./vault/` avoids Dropbox file-locking corruption on active SQLite WAL files and keeps your Obsidian/Zen Notes folder completely free of binary database clutter.

### Vault Folder Layout (`./vault/` initially, configurable via `MYSTUFF_VAULT_PATH`)

```text
vault/
├── .mystuff-vault.json          # Vault UUID + schema version (tracks identity across moves)
├── Locations/
│   ├── Kitchen.md
│   ├── Kitchen - Gray Closet.md
│   └── Bathroom - Below the Sink.md
├── Items/
│   ├── Bosch IXO Cordless Screwdriver [itm_8f3k2a].md
│   └── PTFE Thread Seal Tape [itm_4p9x1m].md
└── attachments/
    ├── loc_k9m2x1_photo.webp
    ├── itm_8f3k2a_1.webp
    ├── itm_8f3k2a_manual.pdf
    └── itm_8f3k2a_invoice.pdf
```

### Portability & Non-Collision Rules
* **Stable IDs + Human Filenames:** Items include their short immutable ID in brackets (`Name [itm_xxxxxx].md`) so two items with the same name never collide when moved into a large Obsidian vault, while remaining readable in Obsidian's file explorer and quick switcher. Locations use readable hierarchical names (`Kitchen - Gray Closet.md`, adding `[loc_xxxxxx]` only on collision).
* **Relative Markdown Links Only:** All cross-note links (`[Kitchen - Gray Closet](../Locations/Kitchen%20-%20Gray%20Closet.md)`) and embeds (`![Photo](../attachments/itm_8f3k2a_1.webp)`) use **relative paths**. Moving `./vault/` into `~/ObsidianVault/MyStuff/` preserves every link and image in both Obsidian and Zen Notes without reconfiguration.
* **User Prose Preservation:** Everything below a reserved `<!-- mystuff:notes -->` marker belongs to you—edits made in Obsidian/Zen Notes sync straight back into My Stuff's `notes` field within ~250 ms via `chokidar` (with write-hash debouncing to prevent feedback loops).
* **Embedding Cache Sidecar (`~/.mystuff/<vault-id>/index.sqlite`):** Stores `content_hash` per item. Rebuilding or relocating the vault only calls the embedding model for items whose text hash actually changed.

### Markdown Schemas

#### Location Note (`vault/Locations/Bathroom - Below the Sink.md`)
```markdown
---
id: loc_b7x4q9
type: location
name: Below the Sink
parent_id: loc_a1m9z2
breadcrumb: Home > Bathroom > Below the Sink
description: Double-door white cabinet under the washbasin; cleaning and plumbing supplies on left shelf.
tag_codes:
  - MS-LOC-0014
photos:
  - ../attachments/loc_b7x4q9_1.webp
created_at: 2026-12-12T16:30:00Z
updated_at: 2026-12-12T16:30:00Z
---

Parent: [Bathroom](Bathroom.md)
![Reference Photo](../attachments/loc_b7x4q9_1.webp)

<!-- mystuff:notes -->
Left plastic bin holds spare washers, PTFE tape, and faucet aerators.
```

#### Item Note (`vault/Items/PTFE Thread Seal Tape [itm_4p9x1m].md`)
```markdown
---
id: itm_4p9x1m
type: item
name: PTFE Thread Seal Tape
location_id: loc_b7x4q9
status: available            # available | in_use | lent_out | in_repair | missing | disposed
loaned_to: null
loaned_at: null
loan_note: null
quantity: 3
unit: rolls
min_quantity: 1              # Triggers Low-Stock badge when quantity <= min_quantity
tag_codes: []                # Custom QR / NFC / sticker codes
product_barcodes:            # Commercial EAN / UPC / ISBN codes
  - "8012345678905"
noun_cloud:
  - teflon tape
  - plumber tape
  - pipe thread seal
  - plumbing leak wrap
  - nastro teflon
  - nastro idraulico
  - guarnizione filettature
  - teflon per tubi
purchase_vendor: Leroy Merlin
purchase_price: 2.50
purchase_currency: EUR
purchase_date: "2026-05-18"
warranty_until: null
attachments:
  - type: photo
    path: ../attachments/itm_4p9x1m_1.webp
    name: photo-1.webp
  - type: invoice
    path: ../attachments/itm_4p9x1m_receipt.pdf
    name: leroy-merlin-receipt.pdf
created_at: 2026-12-12T16:35:00Z
updated_at: 2026-12-12T16:35:00Z
---

Location: [Home > Bathroom > Below the Sink](../Locations/Bathroom%20-%20Below%20the%20Sink.md)
![PTFE Thread Seal Tape](../attachments/itm_4p9x1m_1.webp)

<!-- mystuff:notes -->
12mm x 12m standard white rolls for water pipe threads.
```

---

## 4. SQLite Index & Hybrid Search Engine

Stored at `~/.mystuff/<vault-id>/index.sqlite`:

* **Tables:**
  * `locations` (`id`, `parent_id`, `name`, `breadcrumb`, `description`, `photos_json`, `md_path`, `mtime`, `content_hash`)
  * `items` (`id`, `location_id`, `name`, `description_notes`, `status`, `loaned_to`, `loaned_at`, `loan_note`, `quantity`, `unit`, `min_quantity`, `noun_cloud_json`, `purchase_vendor`, `purchase_price`, `purchase_currency`, `purchase_date`, `warranty_until`, `attachments_json`, `md_path`, `mtime`, `content_hash`)
  * `codes` (`code` PK, `code_kind` [`tag` | `ean`], `entity_type` [`location` | `item`], `entity_id`) — instant $O(1)$ lookup for any scanned QR, NFC slug, or product barcode.
  * `items_fts` — SQLite `FTS5` virtual table indexing `name`, `noun_cloud`, `description_notes`, `breadcrumb`, `purchase_vendor`, and `codes` with `unicode61 remove_diacritics 2` tokenizer (handles Italian accents seamlessly).
  * `item_embeddings` — Float32 vector BLOB storage keyed by `item_id`, `model`, `dim`, and `content_hash` with ultra-fast typed-array cosine similarity (supports dynamic vector dimensions across Gemini and any `oMLX` embedding model with zero native extension version friction).
* **Hybrid Search (Reciprocal Rank Fusion):**
  1. **FTS5 BM25 Search** across name, EN+IT `noun_cloud`, notes, vendor, codes, and location breadcrumbs.
  2. **Vector Cosine Similarity** across item embeddings (if online and embedding provider reachable).
  3. Merged via **RRF ($k = 60$)**. If the embedding server (e.g., `oMLX` or internet) is unreachable, search degrades gracefully and instantaneously to FTS5 over the rich bilingual `noun_cloud`.

---

## 5. Multi-Provider AI Abstraction (`Gemini` + `oMLX` / Tailscale)

Configured via `.env` defaults and live-editable in **`Settings -> AI Providers`** (persisted in `~/.mystuff/config.json` with masked API keys):

| Capability | Supported Providers | Details |
| :--- | :--- | :--- |
| **Vision & Receipt Extraction** | 1. **Gemini API** (`gemini-2.5-flash`)<br>2. **OpenAI-Compatible Vision API** (`oMLX`, Splash, LM Studio, Ollama on `localhost` or `http://<mac-mini>.<tailnet>.ts.net:<port>/v1`) | Accepts 1+ item/receipt images + optional scanned EAN metadata; outputs structured JSON: `name`, `description`, `noun_cloud` (15–25 English + Italian synonyms, colloquialisms, & functional descriptions), `purchase_vendor`, `purchase_price`, `purchase_currency`, `purchase_date`, `warranty_until`. |
| **Embeddings & Location Suggestions** | 1. **Gemini Embeddings** (`text-embedding-004`)<br>2. **OpenAI-Compatible Embeddings** (`/v1/embeddings` on `oMLX` / Tailscale)<br>3. **FTS-Only Mode** (zero embedding server required) | Embeds `name + noun_cloud + notes` for semantic search and **Top-3 Thematic Location Suggestions** (*"Similar items live in: Garage > Red Toolbox"*). Includes a **"Test Connection"** button and **"Re-index Embeddings"** background job when switching models/dimensions. |

---

## 6. Bidirectional Discovery & Optional Physical Tags

### Direction A: "Where is X?" (Item -> Location)
* Search by exact name, vague functional description, or Italian/English colloquialism (e.g., *"cacciavite piccolo per occhiali"* or *"tiny star screwdriver"*).
* Result card shows: item thumbnail, **full clickable breadcrumb** (`Home > Study > Gray Closet > Top Drawer`), **reference photo of that closet/drawer**, quantity (`+`/`-`), status badge (*Lent to Marco*, *Low Stock*, *Warranty until 2028-05*), and 1-tap links to PDF manuals/invoices.

### Direction B: "What is inside here?" (Location -> Contents)
Reachable in four interchangeable ways:
1. **Browse / Search Locations:** Tap through the room/closet tree or search *"under sink"* / *"gray closet"*.
2. **NFC Sticker Tap (NTAG213/215):** Write a URL like `https://<machine>.<tailnet>.ts.net/t/MS-0042` onto a cheap NFC sticker using Apple Shortcuts / NFC Tools (with a 1-tap *"Copy NFC URL"* helper in My Stuff). Tapping your unlocked phone on the closet door opens that closet's manifest straight away—no camera needed.
3. **QR / 1D Barcode Scan:** Scan via native iOS/Android camera (for URL QRs) or the in-app high-speed scanner (`BarcodeDetector` API with `@zxing/browser` fallback for iOS Safari).
4. **Unassigned Sticker Linking:** Stick any pre-printed blank QR/NFC tag (`/t/MS-0099`) onto a box, scan/tap it, and My Stuff prompts: *"New tag `MS-0099` — Link to an existing Location/Item or Create New?"*

### Extra Label, Barcode & Relocation Workflows
* **Printable Label Sheet Generator:** Generate print-ready A4 sticker grids or single thermal labels directly in the browser—either for selected closets/boxes (with human title + QR + short code) or a sheet of 24 pre-numbered unassigned `MS-XXXX` stickers ready to peel and stick.
* **Commercial Barcode Lookup (EAN / UPC / ISBN):** Scan a book's ISBN or product box EAN during Quick Add -> queries Open Library / Open Products facts (when online) + feeds barcode/photo to the AI to pre-fill the item.
* **Batch Put-Away Mode:** Select (or scan) a target box/closet -> continuously scan item stickers/barcodes (or multi-select items) to move them all into that location in seconds.
* **Relocation / Box Manifest:** Every location displays recursive item count, total declared purchase value by currency, and a 1-tap **Print Box Manifest / Export CSV** view for moving house or insurance.

---

## 7. Mobile Offline-First PWA, Auth & Tailscale Setup

* **Tailscale HTTPS (Isolated Port):** Run `npm run tailscale` (`tailscale serve --bg --https=3456 3456`) on your Mac so the single Node server (`127.0.0.1:3456`) is exposed privately at `https://<machine>.<tailnet>.ts.net:3456` with a valid Let's Encrypt TLS certificate—without ever touching default HTTPS port `443` or interfering with other local services (such as port `8899`).
* **Simple PIN / Password Auth:** First-visit PIN/password screen sets an `HttpOnly`, `Secure`, `SameSite=Lax` HMAC-signed cookie valid for 90 days.
* **Offline Phone Operation (Laptop Lid Closed):**
  * `vite-plugin-pwa` caches all static assets.
  * Whenever online, the PWA syncs `/api/sync/snapshot` into IndexedDB (`Dexie.js`), along with compressed thumbnails.
  * **Offline Read & Scan:** When the server is unreachable, an explicit *"Offline Snapshot (Laptop asleep)"* pill appears; searching runs locally via `MiniSearch` over all cached names, breadcrumbs, notes, and bilingual `noun_cloud` arrays, and `/t/<code>` URLs resolve locally from IndexedDB!
  * **Offline Outbox:** You can still snap photos + pick a location offline (queued in IndexedDB Outbox) or toggle item quantities/loan status; when your Mac wakes up, the PWA flushes queued updates and runs AI enrichment automatically.

---

## 8. Phased Execution Plan

1. **Phase 1:** Core Runtime, Portable Markdown Vault (`./vault/`) & External SQLite/FTS5/Vector Index + Bidirectional Watcher
2. **Phase 2:** Hierarchical Locations, Reference Photos & Relocation Box Manifests (Print + CSV)
3. **Phase 3:** Pluggable AI Layer (`Gemini` + `oMLX` / Tailscale) & Mobile Quick Add (Status/Loans, Quantities, Warranties, PDFs/Invoices)
4. **Phase 4:** Hybrid Search, Optional QR/Barcode/NFC Tags (`/t/:code`), Batch Put-Away & Label Sheet Printing
5. **Phase 5:** Offline-First Mobile PWA (`Dexie` + `MiniSearch` + Outbox) & Tailscale HTTPS Setup Helpers

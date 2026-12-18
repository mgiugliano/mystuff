# My Stuff — Personal Local-First Home Inventory PWA & MCP Server

**My Stuff** is a lightweight, single-process personal home inventory Progressive Web App (PWA) and **Model Context Protocol (MCP) server** designed for macOS (MacBook or Mac Mini) with private mobile access over **Tailscale HTTPS**, backed bidirectionally by a portable **Obsidian / Zen Notes Markdown vault**.

---

## Screenshots

### Adaptive Desktop Grid & Multi-Line Storage Breadcrumbs
![Desktop Search & Multi-Column Inventory Grid](docs/screenshots/desktop-search.png)

### Split-Pane Location Tree, Custom Icons & Desktop Drag-and-Drop Organizer
![Desktop Split-Pane Locations & Drag-and-Drop Organizer](docs/screenshots/desktop-places.png)

### Mobile PWA & Natural-Language `✨ Ask AI` (Local/Tailscale Gemma 4 on `oMLX`)
<p align="center">
  <img src="docs/screenshots/mobile-ask-ai.png" alt="Mobile PWA with Gemma 4 Natural-Language Ask AI" width="340" />
</p>

---

## Highlights

- **Portable Obsidian / Zen Notes Vault (`./vault/`):** Every Location and Item is a clean `.md` file with YAML frontmatter and relative Markdown links (`../Locations/...`, `../attachments/...`). Edit notes in Obsidian or Zen Notes and changes sync live into My Stuff via `chokidar`; move `./vault/` anywhere later without breaking a single link.
- **Cloud-Sync-Safe External Index (`~/.mystuff/`):** Uses Node's built-in `node:sqlite` (`FTS5` + Float32 vector embeddings) stored *outside* `./vault/` so binary WAL files never conflict with Dropbox, iCloud, or Syncthing, and secrets (`config.json`) never sit inside your project folder.
- **Adaptive Desktop & Mobile PWA:**
  - **Desktop / Laptop:** Persistent left sidebar, multi-column item cards with multi-line location breadcrumbs, 2-pane split-view Places tree + manifest, and **HTML5 drag-and-drop** (with hover-to-expand on collapsed rooms/closets).
  - **Mobile (iPhone / Android):** Locked viewport (no accidental pinch/input auto-zoom or horizontal drift), offline IndexedDB (`Dexie.js`) + `MiniSearch` snapshot when your Mac is asleep, and live QR / EAN / NFC tag resolution (`/t/:code`).
- **iPhone Companion Camera Mode:** Entering items on your laptop? Click **From iPhone** on Quick Add or Bulk Import—your open iPhone PWA automatically displays a 1-tap camera banner and beams photos or scanned barcodes straight into your laptop form.
- **Pluggable Local & Cloud AI (`oMLX` / Gemma 4, Ollama, LM Studio, or Google Gemini):**
  - Vision photo analysis + receipt OCR generating bilingual (**English + Italian**) `noun_cloud` search synonyms and Top-3 thematic storage suggestions.
  - **Bulk Photo Import & Review Queue:** Lazy low-memory browser staging + automatic macOS `sips` HEIC decoding fallback + direct Mac folder loader.
  - **Bulk Power-Tools:** Multi-select box-to-box bulk move, fast text-only keyword re-alignment when titles are edited, and automated market replacement value estimation.
  - **In-App Natural-Language Q&A (`✨ Ask AI`):** Ask *"Where are my radios?"*, *"How many radios do I have?"*, or *"What's in the bathroom?"* (with voice-typo tolerance and optional 1-tap move confirmation).
- **Dual-Transport MCP Server (`Streamable HTTP` + Hybrid Local `stdio`):**
  - Connect **Antigravity**, **Claude Desktop**, **Cursor**, **OpenCode**, or remote Tailscale agents to ask *"Where is X?"* or *"I'm placing X and Y in Study > Box 3"* using frontier models with zero paid API keys.

---

## Requirements

- **Node.js `>= 22.5`** (uses built-in `node:sqlite` — zero native C++ addon compilation required)
- **macOS** (optional `/usr/bin/sips` hardware HEIC decoding fallback; core server runs cross-platform)
- *(Optional)* **Tailscale** for instant private HTTPS mobile PWA access (`npm run tailscale`)
- *(Optional)* Local/Tailscale OpenAI-compatible AI server (`oMLX`, Ollama, LM Studio) or a `GEMINI_API_KEY`

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. (Optional) Copy .env.example if you prefer env vars — everything is also live-editable in Settings UI
cp .env.example .env

# 3. Build the offline PWA bundle and start the live auto-reloading server on http://127.0.0.1:3456
npm run build
npm run live
```

For production without file watching:

```bash
npm start
```

### Run Always-On in the Background (macOS `launchd` LaunchAgent)

To keep **My Stuff** running automatically on login/reboot and self-restarting in the background (with logs written outside cloud-synced folders to `~/.mystuff/mystuff.{out,err}.log`):

```bash
npm run service:install     # installs & starts ~/Library/LaunchAgents/com.mystuff.server.plist
npm run service:status      # checks launchd state & PID
npm run service:logs        # tails recent stdout/stderr logs
npm run service:restart     # restarts after pulling/building updates
npm run service:uninstall   # stops & removes the LaunchAgent
```

Run the full automated 10-suite end-to-end test harness (uses an isolated temporary directory; never touches `./vault/`):

```bash
npm test
```

---

## Mobile Access via Isolated Tailscale HTTPS

iOS Safari and Android Chrome require HTTPS for PWA home-screen installation and live camera QR/barcode scanning. Expose port `3456` on its **own dedicated Tailscale HTTPS port** (leaving default port `443` and any other local services untouched):

```bash
npm run tailscale
# runs: tailscale serve --bg --https=3456 http://127.0.0.1:3456
```

1. Copy the printed `https://<your-machine>.<tailnet>.ts.net:3456` URL into **Settings → Public Tailscale HTTPS URL** (used for printable QR sticker sheets and NFC tag URLs).
2. Open that URL on your phone (connected to Tailscale) and tap **Share → Add to Home Screen**.

---

## Connecting AI Agents via MCP

My Stuff exposes 7 natural-language inventory tools (`where_is_item`, `place_items_in_location`, `inspect_location`, `list_locations`, `create_or_update_location`, `update_item`, `inventory_summary`) over two transports:

1. **Local Hybrid `stdio` (`npm run mcp`):** Delegates through the live server on `127.0.0.1:3456` when running, and automatically falls back to direct Markdown vault + SQLite access when the web server is stopped:
   ```json
   {
     "mcpServers": {
       "my-stuff": {
         "command": "node",
         "args": [
           "/path/to/mystuff/node_modules/tsx/dist/cli.mjs",
           "/path/to/mystuff/src/mcp/stdio.ts"
         ]
       }
     }
   }
   ```
2. **Streamable HTTP (`POST /mcp`):** Available locally at `http://127.0.0.1:3456/mcp` or across Tailscale at `https://<your-machine>.<tailnet>.ts.net:3456/mcp` using `Authorization: Bearer <agentToken>` (one-click copyable in **Settings → AI Agent & MCP Server Interoperability**).

---

## Moving `./vault` into Obsidian or Zen Notes Later

1. Move `./vault` anywhere (for example, `~/Obsidian/MainVault/MyStuff`).
2. Open **Settings → Obsidian / Zen Notes Vault** in My Stuff and update **Markdown Vault Folder Path** (or set `MYSTUFF_VAULT_PATH` in `.env`).
3. Because all note links and attachments use relative paths and metadata lives in YAML frontmatter, every Obsidian link, image embed, QR sticker, and NFC tag continues working without changes.

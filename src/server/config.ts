import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { AIConfig } from '../shared/types.js';

export interface ServerConfig {
  port: number;
  host: string;
  vaultPath: string;
  cacheRootDir: string;
  vaultCacheDir: string;
  vaultId: string;
  publicUrl: string;
  pin: string;
  cookieSecret: string;
  agentToken: string;
  ai: AIConfig;
}

function expandHome(p: string): string {
  if (p.startsWith('~/') || p === '~') {
    return path.join(os.homedir(), p.slice(1));
  }
  return p;
}

function loadDotEnv(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnv();

interface PersistedSettingsFile {
  vaultPath?: string;
  publicUrl?: string;
  pin?: string;
  cookieSecret?: string;
  agentToken?: string;
  ai?: Partial<AIConfig>;
}

let currentConfig: ServerConfig | null = null;
let currentSettingsMtime = 0;

export function ensureVaultSkeleton(vaultPath: string): { vaultId: string } {
  fs.mkdirSync(path.join(vaultPath, 'Locations'), { recursive: true });
  fs.mkdirSync(path.join(vaultPath, 'Items'), { recursive: true });
  fs.mkdirSync(path.join(vaultPath, 'attachments'), { recursive: true });

  const metaPath = path.join(vaultPath, '.mystuff-vault.json');
  if (fs.existsSync(metaPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (parsed && typeof parsed.vaultId === 'string' && parsed.vaultId.length > 0) {
        return { vaultId: parsed.vaultId };
      }
    } catch {
      // regenerate below
    }
  }
  const vaultId = 'vlt_' + crypto.randomBytes(6).toString('hex');
  fs.writeFileSync(
    metaPath,
    JSON.stringify(
      {
        vaultId,
        schemaVersion: 1,
        createdAt: new Date().toISOString(),
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
  return { vaultId };
}

function getSettingsFilePath(cacheRootDir: string): string {
  return path.join(cacheRootDir, 'config.json');
}

export function initConfig(): ServerConfig {
  const cacheRootDir = path.resolve(
    expandHome(process.env.MYSTUFF_CACHE_DIR || '~/.mystuff')
  );
  fs.mkdirSync(cacheRootDir, { recursive: true });

  const settingsFile = getSettingsFilePath(cacheRootDir);
  let persisted: PersistedSettingsFile = {};
  if (fs.existsSync(settingsFile)) {
    try {
      persisted = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    } catch {
      persisted = {};
    }
  }

  const rawVaultPath =
    process.env.MYSTUFF_VAULT_PATH_OVERRIDE ||
    persisted.vaultPath ||
    process.env.MYSTUFF_VAULT_PATH ||
    './vault';
  const vaultPath = path.resolve(expandHome(rawVaultPath));
  const { vaultId } = ensureVaultSkeleton(vaultPath);

  const vaultCacheDir = path.join(cacheRootDir, vaultId);
  fs.mkdirSync(vaultCacheDir, { recursive: true });
  fs.mkdirSync(path.join(vaultCacheDir, 'thumbs'), { recursive: true });

  const cookieSecret =
    process.env.MYSTUFF_COOKIE_SECRET ||
    persisted.cookieSecret ||
    crypto.randomBytes(32).toString('hex');

  const agentToken =
    process.env.MYSTUFF_AGENT_TOKEN ||
    persisted.agentToken ||
    'ms_agent_' + crypto.randomBytes(20).toString('hex');

  const pin =
    persisted.pin !== undefined
      ? persisted.pin
      : process.env.MYSTUFF_PIN !== undefined
        ? process.env.MYSTUFF_PIN
        : '';

  const ai: AIConfig = {
    visionProvider:
      persisted.ai?.visionProvider ||
      (process.env.AI_VISION_PROVIDER as AIConfig['visionProvider']) ||
      'gemini',
    geminiApiKey: persisted.ai?.geminiApiKey ?? process.env.GEMINI_API_KEY ?? '',
    geminiVisionModel:
      persisted.ai?.geminiVisionModel ||
      process.env.GEMINI_VISION_MODEL ||
      'gemini-2.5-flash',
    openaiCompatBaseUrl:
      persisted.ai?.openaiCompatBaseUrl ||
      process.env.OPENAI_COMPAT_BASE_URL ||
      'http://127.0.0.1:8000/v1',
    openaiCompatApiKey:
      (persisted.ai?.openaiCompatApiKey &&
      persisted.ai.openaiCompatApiKey !== 'local'
        ? persisted.ai.openaiCompatApiKey
        : '') ||
      process.env.OPENAI_COMPAT_API_KEY ||
      process.env.OMLX_API_KEY ||
      '',
    openaiCompatVisionModel:
      persisted.ai?.openaiCompatVisionModel ||
      process.env.OPENAI_COMPAT_VISION_MODEL ||
      'gemma-4-26B-A4B-it-OptiQ-4bit',
    embeddingProvider:
      persisted.ai?.embeddingProvider ||
      (process.env.AI_EMBEDDING_PROVIDER as AIConfig['embeddingProvider']) ||
      'none',
    geminiEmbeddingModel:
      persisted.ai?.geminiEmbeddingModel ||
      process.env.GEMINI_EMBEDDING_MODEL ||
      'text-embedding-004',
    openaiCompatEmbeddingBaseUrl:
      persisted.ai?.openaiCompatEmbeddingBaseUrl ||
      process.env.OPENAI_COMPAT_EMBEDDING_BASE_URL ||
      'http://127.0.0.1:8000/v1',
    openaiCompatEmbeddingApiKey:
      persisted.ai?.openaiCompatEmbeddingApiKey ??
      process.env.OPENAI_COMPAT_EMBEDDING_API_KEY ??
      'local',
    openaiCompatEmbeddingModel:
      persisted.ai?.openaiCompatEmbeddingModel ||
      process.env.OPENAI_COMPAT_EMBEDDING_MODEL ||
      'mlx-community/bge-m3',
  };

  if (!persisted.cookieSecret || !persisted.agentToken) {
    savePersistedSettings(cacheRootDir, {
      ...persisted,
      cookieSecret,
      agentToken,
    });
  }

  try {
    currentSettingsMtime = fs.existsSync(settingsFile)
      ? fs.statSync(settingsFile).mtimeMs
      : 0;
  } catch {
    currentSettingsMtime = 0;
  }

  currentConfig = {
    port: Number(process.env.PORT || 3456),
    host: process.env.HOST || '127.0.0.1',
    vaultPath,
    cacheRootDir,
    vaultCacheDir,
    vaultId,
    publicUrl: persisted.publicUrl ?? process.env.MYSTUFF_PUBLIC_URL ?? '',
    pin,
    cookieSecret,
    agentToken,
    ai,
  };
  return currentConfig;
}

function savePersistedSettings(
  cacheRootDir: string,
  data: PersistedSettingsFile
): void {
  const settingsFile = getSettingsFilePath(cacheRootDir);
  fs.writeFileSync(settingsFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export function getConfig(): ServerConfig {
  if (!currentConfig) {
    return initConfig();
  }
  const settingsFile = getSettingsFilePath(currentConfig.cacheRootDir);
  try {
    const mtime = fs.existsSync(settingsFile)
      ? fs.statSync(settingsFile).mtimeMs
      : 0;
    if (mtime !== currentSettingsMtime) {
      return initConfig();
    }
  } catch {
    // ignore
  }
  return currentConfig;
}

export function updateConfig(patch: {
  vaultPath?: string;
  publicUrl?: string;
  pin?: string;
  ai?: Partial<AIConfig>;
}): ServerConfig {
  const cfg = getConfig();
  const settingsFile = getSettingsFilePath(cfg.cacheRootDir);
  let persisted: PersistedSettingsFile = {};
  if (fs.existsSync(settingsFile)) {
    try {
      persisted = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    } catch {
      persisted = {};
    }
  }

  if (patch.vaultPath !== undefined && patch.vaultPath.trim()) {
    persisted.vaultPath = path.resolve(expandHome(patch.vaultPath.trim()));
  }
  if (patch.publicUrl !== undefined) {
    persisted.publicUrl = patch.publicUrl.trim().replace(/\/+$/, '');
  }
  if (patch.pin !== undefined) {
    persisted.pin = patch.pin;
  }
  if (patch.ai) {
    persisted.ai = {
      ...(persisted.ai || cfg.ai),
      ...patch.ai,
    };
  }
  persisted.cookieSecret = cfg.cookieSecret;
  persisted.agentToken = persisted.agentToken || cfg.agentToken;
  savePersistedSettings(cfg.cacheRootDir, persisted);
  return initConfig();
}

export function rotateAgentToken(): ServerConfig {
  const cfg = getConfig();
  const settingsFile = getSettingsFilePath(cfg.cacheRootDir);
  let persisted: PersistedSettingsFile = {};
  if (fs.existsSync(settingsFile)) {
    try {
      persisted = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    } catch {
      persisted = {};
    }
  }
  persisted.cookieSecret = cfg.cookieSecret;
  persisted.agentToken = 'ms_agent_' + crypto.randomBytes(20).toString('hex');
  savePersistedSettings(cfg.cacheRootDir, persisted);
  return initConfig();
}

export function maskSecret(secret: string): string {
  if (!secret) return '';
  if (secret.length <= 6) return '••••••';
  return `${secret.slice(0, 3)}••••${secret.slice(-3)}`;
}

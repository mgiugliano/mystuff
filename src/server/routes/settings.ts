import { Hono } from 'hono';
import {
  getConfig,
  maskSecret,
  rotateAgentToken,
  updateConfig,
} from '../config.js';
import { issueSessionCookie } from '../auth.js';
import { getDbStats } from '../db/sqlite.js';
import { syncVaultFromDisk } from '../vault/sync.js';
import { startVaultWatcher } from '../vault/watcher.js';
import type { AIConfig, PublicAppSettings } from '../../shared/types.js';

export const settingsRouter = new Hono();

function buildPublicSettings(): PublicAppSettings {
  const cfg = getConfig();
  const stats = getDbStats();
  const localOrigin = `http://${cfg.host}:${cfg.port}`;
  const cleanPub = cfg.publicUrl ? cfg.publicUrl.replace(/\/+$/, '') : '';

  return {
    vaultPath: cfg.vaultPath,
    cacheDir: cfg.vaultCacheDir,
    vaultId: cfg.vaultId,
    publicUrl: cfg.publicUrl,
    pinEnabled: Boolean(cfg.pin),
    agent: {
      tokenPreview: maskSecret(cfg.agentToken),
      localMcpUrl: `${localOrigin}/mcp`,
      publicMcpUrl: cleanPub ? `${cleanPub}/mcp` : `${localOrigin}/mcp`,
    },
    stats,
    ai: {
      visionProvider: cfg.ai.visionProvider,
      hasGeminiApiKey: Boolean(cfg.ai.geminiApiKey),
      geminiApiKeyPreview: maskSecret(cfg.ai.geminiApiKey),
      geminiVisionModel: cfg.ai.geminiVisionModel,
      openaiCompatBaseUrl: cfg.ai.openaiCompatBaseUrl,
      hasOpenaiCompatApiKey: Boolean(cfg.ai.openaiCompatApiKey),
      openaiCompatApiKeyPreview: maskSecret(cfg.ai.openaiCompatApiKey),
      openaiCompatVisionModel: cfg.ai.openaiCompatVisionModel,
      embeddingProvider: cfg.ai.embeddingProvider,
      geminiEmbeddingModel: cfg.ai.geminiEmbeddingModel,
      openaiCompatEmbeddingBaseUrl: cfg.ai.openaiCompatEmbeddingBaseUrl,
      hasOpenaiCompatEmbeddingApiKey: Boolean(cfg.ai.openaiCompatEmbeddingApiKey),
      openaiCompatEmbeddingModel: cfg.ai.openaiCompatEmbeddingModel,
    },
  };
}

settingsRouter.get('/', (c) => {
  return c.json(buildPublicSettings());
});

settingsRouter.get('/agent-token', (c) => {
  const cfg = getConfig();
  return c.json({ agentToken: cfg.agentToken });
});

settingsRouter.post('/agent-token/rotate', (c) => {
  const cfg = rotateAgentToken();
  return c.json({
    agentToken: cfg.agentToken,
    settings: buildPublicSettings(),
  });
});

settingsRouter.put('/', async (c) => {
  const prevCfg = getConfig();
  const body = (await c.req.json()) as {
    vaultPath?: string;
    publicUrl?: string;
    newPin?: string;
    clearPin?: boolean;
    ai?: Partial<AIConfig>;
  };

  const aiPatch: Partial<AIConfig> = {};
  if (body.ai) {
    if (body.ai.visionProvider) aiPatch.visionProvider = body.ai.visionProvider;
    if (body.ai.geminiVisionModel !== undefined)
      aiPatch.geminiVisionModel = body.ai.geminiVisionModel.trim();
    if (
      body.ai.geminiApiKey !== undefined &&
      body.ai.geminiApiKey !== '__UNCHANGED__'
    ) {
      aiPatch.geminiApiKey = body.ai.geminiApiKey.trim();
    }
    if (body.ai.openaiCompatBaseUrl !== undefined)
      aiPatch.openaiCompatBaseUrl = body.ai.openaiCompatBaseUrl.trim();
    if (
      body.ai.openaiCompatApiKey !== undefined &&
      body.ai.openaiCompatApiKey !== '__UNCHANGED__'
    ) {
      aiPatch.openaiCompatApiKey = body.ai.openaiCompatApiKey.trim();
    }
    if (body.ai.openaiCompatVisionModel !== undefined)
      aiPatch.openaiCompatVisionModel = body.ai.openaiCompatVisionModel.trim();

    if (body.ai.embeddingProvider)
      aiPatch.embeddingProvider = body.ai.embeddingProvider;
    if (body.ai.geminiEmbeddingModel !== undefined)
      aiPatch.geminiEmbeddingModel = body.ai.geminiEmbeddingModel.trim();
    if (body.ai.openaiCompatEmbeddingBaseUrl !== undefined)
      aiPatch.openaiCompatEmbeddingBaseUrl =
        body.ai.openaiCompatEmbeddingBaseUrl.trim();
    if (
      body.ai.openaiCompatEmbeddingApiKey !== undefined &&
      body.ai.openaiCompatEmbeddingApiKey !== '__UNCHANGED__'
    ) {
      aiPatch.openaiCompatEmbeddingApiKey =
        body.ai.openaiCompatEmbeddingApiKey.trim();
    }
    if (body.ai.openaiCompatEmbeddingModel !== undefined)
      aiPatch.openaiCompatEmbeddingModel =
        body.ai.openaiCompatEmbeddingModel.trim();
  }

  let nextPin: string | undefined;
  if (body.clearPin) {
    nextPin = '';
  } else if (typeof body.newPin === 'string' && body.newPin.trim().length > 0) {
    nextPin = body.newPin.trim();
  }

  const nextCfg = updateConfig({
    vaultPath: body.vaultPath,
    publicUrl: body.publicUrl,
    pin: nextPin,
    ai: Object.keys(aiPatch).length > 0 ? aiPatch : undefined,
  });

  if (nextPin !== undefined && nextCfg.pin) {
    issueSessionCookie(c);
  }

  if (nextCfg.vaultPath !== prevCfg.vaultPath) {
    syncVaultFromDisk();
    await startVaultWatcher();
  }

  return c.json(buildPublicSettings());
});

import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Coins,
  Copy,
  Cpu,
  Database,
  Eye,
  FolderSync,
  Loader2,
  Lock,
  Printer,
  RefreshCw,
  Save,
  Server,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { flushOutboxAndSync } from '../db/offline';
import {
  LabelSheetPrint,
  type PrintableLabel,
} from '../components/LabelSheetPrint';
import type {
  EmbeddingProviderType,
  ItemRecord,
  PublicAppSettings,
  VisionProviderType,
} from '../../shared/types';

export const SettingsPage: React.FC = () => {
  const [settings, setSettings] = useState<PublicAppSettings | null>(null);
  const [loading, setLoading] = useState(true);

  // Editable fields
  const [vaultPath, setVaultPath] = useState('');
  const [publicUrl, setPublicUrl] = useState('');
  const [newPin, setNewPin] = useState('');

  // AI Vision
  const [visionProvider, setVisionProvider] =
    useState<VisionProviderType>('gemini');
  const [geminiApiKey, setGeminiApiKey] = useState('__UNCHANGED__');
  const [geminiVisionModel, setGeminiVisionModel] =
    useState('gemini-2.5-flash');
  const [openaiCompatBaseUrl, setOpenaiCompatBaseUrl] = useState(
    'http://127.0.0.1:8000/v1'
  );
  const [openaiCompatApiKey, setOpenaiCompatApiKey] = useState('__UNCHANGED__');
  const [openaiCompatVisionModel, setOpenaiCompatVisionModel] = useState(
    'gemma-4-26B-A4B-it-OptiQ-4bit'
  );
  const [visionModelsList, setVisionModelsList] = useState<string[]>([]);

  // AI Embeddings
  const [embeddingProvider, setEmbeddingProvider] =
    useState<EmbeddingProviderType>('none');
  const [geminiEmbeddingModel, setGeminiEmbeddingModel] =
    useState('text-embedding-004');
  const [openaiCompatEmbeddingBaseUrl, setOpenaiCompatEmbeddingBaseUrl] =
    useState('http://127.0.0.1:8000/v1');
  const [openaiCompatEmbeddingApiKey, setOpenaiCompatEmbeddingApiKey] =
    useState('__UNCHANGED__');
  const [openaiCompatEmbeddingModel, setOpenaiCompatEmbeddingModel] =
    useState('');
  const [embModelsList, setEmbModelsList] = useState<string[]>([]);

  // Status feedback
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [visionTestMsg, setVisionTestMsg] = useState<string | null>(null);
  const [embTestMsg, setEmbTestMsg] = useState<string | null>(null);
  const [reindexMsg, setReindexMsg] = useState<string | null>(null);
  const [rescanMsg, setRescanMsg] = useState<string | null>(null);

  // Sticker sheet generator
  const [labelCount, setLabelCount] = useState(24);
  const [labelPrefix, setLabelPrefix] = useState('MS');
  const [generatedLabels, setGeneratedLabels] = useState<PrintableLabel[]>([]);

  // Vault-wide bulk AI runners (keywords re-alignment & cost estimation)
  const [bulkJobRunning, setBulkJobRunning] = useState(false);
  const [bulkJobProgress, setBulkJobProgress] = useState<string | null>(null);
  const stopBulkRef = useRef(false);

  // Agent & MCP token copy/rotate feedback
  const [agentCopiedLabel, setAgentCopiedLabel] = useState<string | null>(null);

  const handleCopyAgentToken = async () => {
    try {
      const res = await apiFetch<{ agentToken: string }>(
        '/api/settings/agent-token'
      );
      await navigator.clipboard.writeText(res.agentToken);
      setAgentCopiedLabel('token');
      setTimeout(() => setAgentCopiedLabel(null), 2200);
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const handleRotateAgentToken = async () => {
    if (
      !confirm(
        'Rotate Agent Bearer Token? Remote HTTP/Tailscale MCP clients using the old token will need the new one.'
      )
    ) {
      return;
    }
    try {
      const res = await apiFetch<{
        agentToken: string;
        settings: PublicAppSettings;
      }>('/api/settings/agent-token/rotate', { method: 'POST' });
      applyLoaded(res.settings);
      await navigator.clipboard.writeText(res.agentToken);
      setAgentCopiedLabel('rotated');
      setTimeout(() => setAgentCopiedLabel(null), 2800);
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const handleCopyMcpSnippet = async (mode: 'stdio' | 'http') => {
    try {
      const projectDir = vaultPath.replace(/\/vault\/?$/, '');
      if (mode === 'stdio') {
        const snippet = JSON.stringify(
          {
            mcpServers: {
              'my-stuff': {
                command: 'node',
                args: [
                  `${projectDir}/node_modules/tsx/dist/cli.mjs`,
                  `${projectDir}/src/mcp/stdio.ts`,
                ],
              },
            },
          },
          null,
          2
        );
        await navigator.clipboard.writeText(snippet);
        setAgentCopiedLabel('stdio');
      } else {
        const tok = await apiFetch<{ agentToken: string }>(
          '/api/settings/agent-token'
        );
        const url =
          settings?.agent?.publicMcpUrl ||
          settings?.agent?.localMcpUrl ||
          `${window.location.origin}/mcp`;
        const snippet = JSON.stringify(
          {
            mcpServers: {
              'my-stuff': {
                url,
                headers: {
                  Authorization: `Bearer ${tok.agentToken}`,
                },
              },
            },
          },
          null,
          2
        );
        await navigator.clipboard.writeText(snippet);
        setAgentCopiedLabel('http');
      }
      setTimeout(() => setAgentCopiedLabel(null), 2400);
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const applyLoaded = (s: PublicAppSettings) => {
    setSettings(s);
    setVaultPath(s.vaultPath);
    setPublicUrl(s.publicUrl);
    setVisionProvider(s.ai.visionProvider);
    setGeminiApiKey('__UNCHANGED__');
    setGeminiVisionModel(s.ai.geminiVisionModel);
    setOpenaiCompatBaseUrl(s.ai.openaiCompatBaseUrl);
    setOpenaiCompatApiKey('__UNCHANGED__');
    setOpenaiCompatVisionModel(s.ai.openaiCompatVisionModel);

    setEmbeddingProvider(s.ai.embeddingProvider);
    setGeminiEmbeddingModel(s.ai.geminiEmbeddingModel);
    setOpenaiCompatEmbeddingBaseUrl(s.ai.openaiCompatEmbeddingBaseUrl);
    setOpenaiCompatEmbeddingApiKey('__UNCHANGED__');
    setOpenaiCompatEmbeddingModel(s.ai.openaiCompatEmbeddingModel);
  };

  useEffect(() => {
    apiFetch<PublicAppSettings>('/api/settings')
      .then(applyLoaded)
      .catch((err) => console.error(err))
      .finally(() => setLoading(false));
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMsg(null);
    try {
      const updated = await apiFetch<PublicAppSettings>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          vaultPath,
          publicUrl,
          newPin: newPin.trim() || undefined,
          ai: {
            visionProvider,
            geminiApiKey,
            geminiVisionModel,
            openaiCompatBaseUrl,
            openaiCompatApiKey,
            openaiCompatVisionModel,
            embeddingProvider,
            geminiEmbeddingModel,
            openaiCompatEmbeddingBaseUrl,
            openaiCompatEmbeddingApiKey,
            openaiCompatEmbeddingModel,
          },
        }),
      });
      applyLoaded(updated);
      setNewPin('');
      setSaveMsg('Settings saved!');
      void flushOutboxAndSync();
    } catch (err) {
      setSaveMsg(`Error: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };

  const handleTestAi = async (target: 'vision' | 'embedding') => {
    if (target === 'vision') setVisionTestMsg('Testing connection...');
    else setEmbTestMsg('Testing embedding...');

    try {
      const res = await apiFetch<{
        ok: boolean;
        message: string;
        models?: string[];
      }>('/api/ai/test', {
        method: 'POST',
        body: JSON.stringify({
          target,
          aiDraft: {
            visionProvider,
            geminiApiKey,
            geminiVisionModel,
            openaiCompatBaseUrl,
            openaiCompatApiKey,
            openaiCompatVisionModel,
            embeddingProvider,
            geminiEmbeddingModel,
            openaiCompatEmbeddingBaseUrl,
            openaiCompatEmbeddingApiKey,
            openaiCompatEmbeddingModel,
          },
        }),
      });

      if (target === 'vision') {
        setVisionTestMsg(`✓ ${res.message}`);
        if (res.models?.length) setVisionModelsList(res.models);
      } else {
        setEmbTestMsg(`✓ ${res.message}`);
        if (res.models?.length) setEmbModelsList(res.models);
      }
    } catch (err) {
      const msg = `✗ ${(err as Error).message}`;
      if (target === 'vision') setVisionTestMsg(msg);
      else setEmbTestMsg(msg);
    }
  };

  const handleReindexEmbeddings = async () => {
    setReindexMsg('Re-indexing all item embeddings...');
    try {
      const res = await apiFetch<{
        total: number;
        updated: number;
        skipped: number;
        failed: number;
        modelId: string | null;
      }>('/api/ai/reindex', {
        method: 'POST',
        timeoutMs: 120000,
        body: JSON.stringify({ force: true }),
      });
      setReindexMsg(
        `Done: ${res.updated}/${res.total} embedded (${res.failed} failed) via ${
          res.modelId || 'none'
        }`
      );
      const fresh = await apiFetch<PublicAppSettings>('/api/settings');
      applyLoaded(fresh);
    } catch (err) {
      setReindexMsg(`Error: ${(err as Error).message}`);
    }
  };

  const handleRescanVault = async () => {
    setRescanMsg('Scanning Markdown files on disk...');
    try {
      const res = await apiFetch<{
        locationsLoaded: number;
        itemsLoaded: number;
      }>('/api/sync/rescan', { method: 'POST' });
      setRescanMsg(
        `Synced ${res.locationsLoaded} location notes & ${res.itemsLoaded} item notes from disk.`
      );
      void flushOutboxAndSync();
    } catch (err) {
      setRescanMsg(`Error: ${(err as Error).message}`);
    }
  };

  const handleBulkReviseAllKeywords = async () => {
    stopBulkRef.current = false;
    setBulkJobRunning(true);
    setBulkJobProgress('Loading all items...');
    try {
      const res = await apiFetch<{ items: ItemRecord[] }>('/api/items');
      const all = res.items;
      let updated = 0;
      for (let i = 0; i < all.length; i++) {
        if (stopBulkRef.current) break;
        const item = all[i];
        setBulkJobProgress(
          `Re-aligning keywords from title (${i + 1}/${all.length}): "${item.name}"...`
        );
        try {
          await apiFetch('/api/ai/revise-keywords', {
            method: 'POST',
            timeoutMs: 60000,
            body: JSON.stringify({ itemId: item.id }),
          });
          updated++;
        } catch (err) {
          console.warn('Keyword revision error:', item.id, err);
        }
      }
      setBulkJobProgress(
        `✓ Re-aligned EN/IT keywords against titles for ${updated}/${all.length} items.`
      );
      void flushOutboxAndSync();
      const fresh = await apiFetch<PublicAppSettings>('/api/settings');
      applyLoaded(fresh);
    } catch (err) {
      setBulkJobProgress(`Error: ${(err as Error).message}`);
    } finally {
      setBulkJobRunning(false);
    }
  };

  const handleBulkEstimateMissingPrices = async (includeAll = false) => {
    stopBulkRef.current = false;
    setBulkJobRunning(true);
    setBulkJobProgress('Checking items needing cost estimates...');
    try {
      const res = await apiFetch<{ items: ItemRecord[] }>('/api/items');
      const targets = includeAll
        ? res.items
        : res.items.filter(
            (i) =>
              i.purchase_price === null &&
              i.estimated_price === null &&
              i.status !== 'disposed'
          );

      if (targets.length === 0) {
        setBulkJobProgress('All items already have a declared or estimated price!');
        setBulkJobRunning(false);
        return;
      }

      let updated = 0;
      for (let i = 0; i < targets.length; i++) {
        if (stopBulkRef.current) break;
        const item = targets[i];
        setBulkJobProgress(
          `Estimating cost (${i + 1}/${targets.length}): "${item.name}"...`
        );
        try {
          await apiFetch('/api/ai/estimate-value', {
            method: 'POST',
            timeoutMs: 60000,
            body: JSON.stringify({ itemId: item.id }),
          });
          updated++;
        } catch (err) {
          console.warn('Price estimate error:', item.id, err);
        }
      }

      setBulkJobProgress(
        `✓ Estimated market cost for ${updated}/${targets.length} items.`
      );
      void flushOutboxAndSync();
      const fresh = await apiFetch<PublicAppSettings>('/api/settings');
      applyLoaded(fresh);
    } catch (err) {
      setBulkJobProgress(`Error: ${(err as Error).message}`);
    } finally {
      setBulkJobRunning(false);
    }
  };

  const handleGenerateBlankSheet = async () => {
    try {
      const res = await apiFetch<{ codes: string[] }>(
        '/api/tags/generate-codes',
        {
          method: 'POST',
          body: JSON.stringify({ count: labelCount, prefix: labelPrefix }),
        }
      );
      const baseOrigin = (publicUrl || window.location.origin).replace(
        /\/+$/,
        ''
      );
      setGeneratedLabels(
        res.codes.map((code) => ({
          code,
          url: `${baseOrigin}/t/${encodeURIComponent(code)}`,
        }))
      );
    } catch (err) {
      alert((err as Error).message);
    }
  };

  if (loading) {
    return (
      <div className="py-16 text-center text-sm text-slate-400">
        Loading settings...
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-10 max-w-4xl">
      <div>
        <h1 className="text-xl font-bold text-slate-100">Settings</h1>
        <p className="text-xs text-slate-400">
          AI providers (Gemini &amp; local/Tailscale oMLX), QR/NFC sticker sheets,
          and Obsidian vault path
        </p>
      </div>

      {/* Bulk AI Maintenance: Keyword Re-alignment, Cost Estimation & Review Queue */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Sparkles className="w-4 h-4 text-amber-400" />
            Bulk AI Maintenance (Keywords &amp; Market Value)
          </div>
          {(settings?.stats.needsReviewCount ?? 0) > 0 && (
            <Link
              to="/?filter=needs_review"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-500/50 text-xs font-semibold text-amber-300"
            >
              <Eye className="w-3.5 h-3.5" />
              {settings?.stats.needsReviewCount} Needs Review →
            </Link>
          )}
        </div>

        <p className="text-xs text-slate-400">
          Re-align every item&rsquo;s English + Italian search keywords strictly
          against its current Title &amp; Notes (fast text-only AI — purges wrong
          keywords from earlier vision misclassifications), or estimate missing
          item costs automatically.
        </p>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={bulkJobRunning || (settings?.stats.itemCount ?? 0) === 0}
            onClick={() => void handleBulkReviseAllKeywords()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 font-semibold text-xs"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Re-align All Keywords from Titles ({settings?.stats.itemCount ?? 0})
          </button>

          <button
            type="button"
            disabled={bulkJobRunning || (settings?.stats.itemCount ?? 0) === 0}
            onClick={() => void handleBulkEstimateMissingPrices(false)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-teal-300 font-semibold text-xs"
          >
            <Coins className="w-3.5 h-3.5" />
            Estimate Missing Costs ({settings?.stats.missingPriceCount ?? 0})
          </button>
        </div>

        {bulkJobProgress && (
          <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-2 text-xs text-amber-200">
            <span className="flex items-center gap-2 min-w-0 truncate">
              {bulkJobRunning && (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              )}
              <span className="truncate">{bulkJobProgress}</span>
            </span>
            {bulkJobRunning && (
              <button
                type="button"
                onClick={() => {
                  stopBulkRef.current = true;
                }}
                className="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold shrink-0"
              >
                Stop
              </button>
            )}
          </div>
        )}
      </div>

      {/* Printable Blank QR Sticker Sheet Generator */}
      <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
          <Printer className="w-4 h-4 text-amber-400" />
          Pre-Printed QR Sticker Sheet Generator
        </div>
        <p className="text-xs text-slate-400">
          Print a sheet of unique QR stickers once, peel &amp; stick one onto any
          closet or box whenever needed, then scan it with your phone to assign it
          on the spot.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Prefix
            </label>
            <input
              type="text"
              value={labelPrefix}
              onChange={(e) => setLabelPrefix(e.target.value.toUpperCase())}
              className="w-20 px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Stickers
            </label>
            <input
              type="number"
              min={1}
              max={120}
              value={labelCount}
              onChange={(e) => setLabelCount(Number(e.target.value))}
              className="w-20 px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
            />
          </div>
          <button
            type="button"
            onClick={handleGenerateBlankSheet}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs"
          >
            <Printer className="w-3.5 h-3.5" />
            Generate Printable Sticker Sheet
          </button>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-5">
        {/* Vision / Multimodal AI Provider */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Cpu className="w-4 h-4 text-amber-400" />
              Vision &amp; Receipt AI Provider
            </div>
            <button
              type="button"
              onClick={() => handleTestAi('vision')}
              className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-amber-300"
            >
              Test / Fetch Models
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setVisionProvider('gemini')}
              className={`p-2.5 rounded-xl border text-xs font-medium text-left ${
                visionProvider === 'gemini'
                  ? 'bg-amber-500/15 border-amber-500 text-amber-200'
                  : 'bg-slate-950 border-slate-800 text-slate-400'
              }`}
            >
              <div className="font-semibold text-slate-100">Google Gemini API</div>
              <div className="text-[11px] opacity-80">Cloud multimodal &amp; OCR</div>
            </button>

            <button
              type="button"
              onClick={() => setVisionProvider('openai-compat')}
              className={`p-2.5 rounded-xl border text-xs font-medium text-left ${
                visionProvider === 'openai-compat'
                  ? 'bg-amber-500/15 border-amber-500 text-amber-200'
                  : 'bg-slate-950 border-slate-800 text-slate-400'
              }`}
            >
              <div className="font-semibold text-slate-100">
                Local / Tailscale oMLX
              </div>
              <div className="text-[11px] opacity-80">
                Laptop, Mac Mini, Splash, Ollama
              </div>
            </button>
          </div>

          {visionProvider === 'gemini' ? (
            <div className="space-y-2.5">
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Gemini API Key{' '}
                  {settings?.ai.hasGeminiApiKey && (
                    <span className="text-emerald-400">
                      (Saved: {settings.ai.geminiApiKeyPreview})
                    </span>
                  )}
                </label>
                <input
                  type="password"
                  value={geminiApiKey === '__UNCHANGED__' ? '' : geminiApiKey}
                  onChange={(e) => setGeminiApiKey(e.target.value)}
                  placeholder={
                    settings?.ai.hasGeminiApiKey
                      ? 'Leave blank to keep existing key'
                      : 'AIza...'
                  }
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Gemini Vision Model
                </label>
                <input
                  type="text"
                  value={geminiVisionModel}
                  onChange={(e) => setGeminiVisionModel(e.target.value)}
                  placeholder="gemini-2.5-flash"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  OpenAI-Compatible Base URL (Laptop localhost or Tailscale Mac Mini)
                </label>
                <input
                  type="text"
                  value={openaiCompatBaseUrl}
                  onChange={(e) => setOpenaiCompatBaseUrl(e.target.value)}
                  placeholder="http://127.0.0.1:8000/v1 or http://mac-mini.ts.net:8000/v1"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Vision Model Name
                  </label>
                  <input
                    type="text"
                    value={openaiCompatVisionModel}
                    onChange={(e) => setOpenaiCompatVisionModel(e.target.value)}
                    placeholder="mlx-community/Qwen2.5-VL-7B-Instruct-4bit"
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    API Key{' '}
                    {settings?.ai.hasOpenaiCompatApiKey ? (
                      <span className="text-emerald-400">
                        (Saved: {settings.ai.openaiCompatApiKeyPreview})
                      </span>
                    ) : (
                      <span className="text-rose-400">(Blank — required by oMLX)</span>
                    )}
                  </label>
                  <input
                    type="password"
                    value={
                      openaiCompatApiKey === '__UNCHANGED__'
                        ? ''
                        : openaiCompatApiKey
                    }
                    onChange={(e) => setOpenaiCompatApiKey(e.target.value)}
                    placeholder={
                      settings?.ai.hasOpenaiCompatApiKey
                        ? 'Leave blank to keep saved key'
                        : 'Enter oMLX API key'
                    }
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
                  />
                </div>
              </div>

              {visionModelsList.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] text-slate-400">
                    Models available on server (tap to select):
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {visionModelsList.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setOpenaiCompatVisionModel(m)}
                        className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-[11px] font-mono text-amber-300 hover:border-amber-400"
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {visionTestMsg && (
            <div className="text-xs text-slate-300 bg-slate-950 p-2.5 rounded-xl border border-slate-800">
              {visionTestMsg}
            </div>
          )}
        </div>

        {/* Embeddings & Semantic Search Provider */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Sparkles className="w-4 h-4 text-amber-400" />
              Embeddings &amp; Semantic Search
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => handleTestAi('embedding')}
                className="px-2.5 py-1 rounded-lg bg-slate-800 text-xs text-amber-300"
              >
                Test
              </button>
              {embeddingProvider !== 'none' && (
                <button
                  type="button"
                  onClick={handleReindexEmbeddings}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 text-xs text-sky-300"
                >
                  <RefreshCw className="w-3 h-3" />
                  Re-index ({settings?.stats.embeddingCount ?? 0}/
                  {settings?.stats.itemCount ?? 0})
                </button>
              )}
            </div>
          </div>

          <select
            value={embeddingProvider}
            onChange={(e) =>
              setEmbeddingProvider(e.target.value as EmbeddingProviderType)
            }
            className="w-full px-3 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs"
          >
            <option value="none">
              Bilingual FTS5 Noun-Cloud Search Only (Zero embedding server needed)
            </option>
            <option value="gemini">
              Google Gemini Embeddings + Hybrid FTS5 Search
            </option>
            <option value="openai-compat">
              Local / Tailscale oMLX Embeddings (/v1/embeddings) + Hybrid FTS5
            </option>
          </select>

          {embeddingProvider === 'gemini' && (
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Gemini Embedding Model
              </label>
              <input
                type="text"
                value={geminiEmbeddingModel}
                onChange={(e) => setGeminiEmbeddingModel(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
              />
            </div>
          )}

          {embeddingProvider === 'openai-compat' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Embedding Base URL
                </label>
                <input
                  type="text"
                  value={openaiCompatEmbeddingBaseUrl}
                  onChange={(e) =>
                    setOpenaiCompatEmbeddingBaseUrl(e.target.value)
                  }
                  placeholder="http://127.0.0.1:8000/v1"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Embedding Model Name
                </label>
                <input
                  type="text"
                  value={openaiCompatEmbeddingModel}
                  onChange={(e) =>
                    setOpenaiCompatEmbeddingModel(e.target.value)
                  }
                  placeholder="mlx-community/bge-m3"
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
                />
              </div>
              {embModelsList.length > 0 && (
                <div className="sm:col-span-2 flex flex-wrap gap-1.5">
                  {embModelsList.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setOpenaiCompatEmbeddingModel(m)}
                      className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-[11px] font-mono text-amber-300"
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {embTestMsg && (
            <div className="text-xs text-slate-300 bg-slate-950 p-2.5 rounded-xl border border-slate-800">
              {embTestMsg}
            </div>
          )}
          {reindexMsg && (
            <div className="text-xs text-sky-300 bg-slate-950 p-2.5 rounded-xl border border-slate-800">
              {reindexMsg}
            </div>
          )}
        </div>

        {/* Portable Obsidian / Zen Notes Vault & Tailscale URL */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Database className="w-4 h-4 text-emerald-400" />
              Obsidian / Zen Notes Vault &amp; Tailscale URL
            </div>
            <button
              type="button"
              onClick={handleRescanVault}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 text-xs text-emerald-300"
            >
              <FolderSync className="w-3.5 h-3.5" />
              Rescan .md Vault
            </button>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">
              Markdown Vault Folder Path (Relocatable anytime into Obsidian / Zen Notes)
            </label>
            <input
              type="text"
              value={vaultPath}
              onChange={(e) => setVaultPath(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
            />
            <div className="text-[11px] text-slate-500 mt-1">
              Vault ID: <span className="font-mono">{settings?.vaultId}</span> •{' '}
              {settings?.stats.locationCount} locations •{' '}
              {settings?.stats.itemCount} items • External SQLite cache:{' '}
              <span className="font-mono">{settings?.cacheDir}</span>
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">
              Public Tailscale HTTPS URL (used in printed QR stickers &amp; NFC URLs)
            </label>
            <input
              type="text"
              value={publicUrl}
              onChange={(e) => setPublicUrl(e.target.value)}
              placeholder="https://your-macbook.tail12345.ts.net:3456"
              className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono"
            />
          </div>

          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-400 space-y-1">
            <div className="font-semibold text-slate-300 flex items-center gap-1.5">
              <Server className="w-3.5 h-3.5 text-amber-400" />
              Expose on dedicated HTTPS port 3456 (leaves port 443 &amp; other local services untouched):
            </div>
            <code className="block font-mono text-[11px] text-amber-300 select-all">
              npm run tailscale   # runs: tailscale serve --bg --https=3456 3456
            </code>
          </div>

          {rescanMsg && (
            <div className="text-xs text-emerald-300">{rescanMsg}</div>
          )}
        </div>

        {/* Agent & MCP Server Interoperability */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Terminal className="w-4 h-4 text-amber-400" />
              AI Agent &amp; MCP Server Interoperability
            </div>
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-medium text-emerald-300">
              Streamable HTTP + Local Stdio Ready
            </span>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed">
            Ask Antigravity, Claude Desktop, OpenCode, or any MCP agent{' '}
            <em>&ldquo;Where is my soldering iron?&rdquo;</em> or{' '}
            <em>&ldquo;I&rsquo;m placing the bike light in Hallway Closet&rdquo;</em>.
            Works live over HTTP/Tailscale and offline via local{' '}
            <code className="font-mono text-amber-300">npm run mcp</code>.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
            <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-400">
                Local Streamable HTTP Endpoint
              </div>
              <div className="font-mono text-amber-300 break-all select-all">
                {settings?.agent?.localMcpUrl || 'http://127.0.0.1:3456/mcp'}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1">
              <div className="text-[11px] text-slate-400">
                Tailscale HTTPS MCP Endpoint
              </div>
              <div className="font-mono text-emerald-300 break-all select-all">
                {settings?.agent?.publicMcpUrl || 'Set Tailscale URL above'}
              </div>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs">
              <span className="text-slate-400">Agent Bearer Token: </span>
              <span className="font-mono text-slate-200">
                {settings?.agent?.tokenPreview || 'ms_••••'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopyAgentToken()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200"
              >
                <Copy className="w-3.5 h-3.5 text-amber-400" />
                {agentCopiedLabel === 'token'
                  ? 'Copied Token!'
                  : agentCopiedLabel === 'rotated'
                    ? 'Rotated & Copied!'
                    : 'Copy Token'}
              </button>
              <button
                type="button"
                onClick={() => void handleRotateAgentToken()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-rose-950/60 text-xs text-slate-300 hover:text-rose-200"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Rotate
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleCopyMcpSnippet('stdio')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-xs font-medium text-amber-200"
            >
              <Copy className="w-3.5 h-3.5" />
              {agentCopiedLabel === 'stdio'
                ? 'Copied Local Stdio JSON!'
                : 'Copy Antigravity / Claude Stdio JSON'}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyMcpSnippet('http')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-emerald-300"
            >
              <Copy className="w-3.5 h-3.5" />
              {agentCopiedLabel === 'http'
                ? 'Copied Remote HTTP JSON!'
                : 'Copy Remote Tailscale /mcp JSON'}
            </button>
          </div>
        </div>

        {/* Simple PIN / Password Cookie Security */}
        <div className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Lock className="w-4 h-4 text-amber-400" />
            Access PIN / Shared Password
          </div>
          <p className="text-xs text-slate-400">
            Status:{' '}
            {settings?.pinEnabled ? (
              <strong className="text-emerald-400">PIN Protection Active</strong>
            ) : (
              <strong className="text-slate-300">
                No PIN set (open to your private Tailnet)
              </strong>
            )}
          </p>
          <input
            type="password"
            value={newPin}
            onChange={(e) => setNewPin(e.target.value)}
            placeholder="Enter new PIN or password to set / update..."
            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs"
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="w-full py-3.5 rounded-2xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm flex items-center justify-center gap-2"
        >
          {saveMsg?.startsWith('Settings saved') ? (
            <Check className="w-4 h-4" />
          ) : (
            <Save className="w-4 h-4" />
          )}
          {saving ? 'Saving Settings...' : 'Save All Settings'}
        </button>

        {saveMsg && (
          <div className="text-center text-xs text-amber-300">{saveMsg}</div>
        )}
      </form>

      <LabelSheetPrint
        open={generatedLabels.length > 0}
        labels={generatedLabels}
        onClose={() => setGeneratedLabels([])}
      />
    </div>
  );
};

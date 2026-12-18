import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import { getConfig } from '../config.js';
import {
  handleExternalMarkdownChange,
  handleExternalMarkdownUnlink,
} from './sync.js';

let activeWatcher: FSWatcher | null = null;
let watchedVaultPath = '';

export async function startVaultWatcher(): Promise<void> {
  const cfg = getConfig();
  if (activeWatcher && watchedVaultPath === cfg.vaultPath) {
    return;
  }
  if (activeWatcher) {
    await activeWatcher.close();
    activeWatcher = null;
  }

  const locDir = path.join(cfg.vaultPath, 'Locations');
  const itemDir = path.join(cfg.vaultPath, 'Items');

  const debounceTimers = new Map<string, NodeJS.Timeout>();

  const scheduleChange = (filePath: string) => {
    const prev = debounceTimers.get(filePath);
    if (prev) clearTimeout(prev);
    debounceTimers.set(
      filePath,
      setTimeout(() => {
        debounceTimers.delete(filePath);
        try {
          handleExternalMarkdownChange(filePath);
        } catch (err) {
          console.error('[VaultWatcher] Failed handling change:', filePath, err);
        }
      }, 180)
    );
  };

  activeWatcher = chokidar.watch([locDir, itemDir], {
    ignoreInitial: true,
    depth: 1,
    ignored: /(^|[/\\])\../, // ignore dotfiles and .tmp
    awaitWriteFinish: {
      stabilityThreshold: 120,
      pollInterval: 40,
    },
  });

  activeWatcher.on('add', scheduleChange);
  activeWatcher.on('change', scheduleChange);
  activeWatcher.on('unlink', (filePath) => {
    const prev = debounceTimers.get(filePath);
    if (prev) {
      clearTimeout(prev);
      debounceTimers.delete(filePath);
    }
    try {
      handleExternalMarkdownUnlink(filePath);
    } catch (err) {
      console.error('[VaultWatcher] Failed handling unlink:', filePath, err);
    }
  });

  watchedVaultPath = cfg.vaultPath;
}

export async function stopVaultWatcher(): Promise<void> {
  if (activeWatcher) {
    await activeWatcher.close();
    activeWatcher = null;
    watchedVaultPath = '';
  }
}

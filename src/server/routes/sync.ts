import { Hono } from 'hono';
import { getConfig } from '../config.js';
import { getAllItems, getAllLocationsWithStats } from '../db/sqlite.js';
import { syncVaultFromDisk } from '../vault/sync.js';
import type { SyncSnapshot } from '../../shared/types.js';

export const syncRouter = new Hono();

syncRouter.get('/snapshot', (c) => {
  const cfg = getConfig();
  const locations = getAllLocationsWithStats();
  const items = getAllItems();

  const snapshot: SyncSnapshot = {
    synced_at: new Date().toISOString(),
    vault_id: cfg.vaultId,
    public_url: cfg.publicUrl,
    locations,
    items,
  };

  return c.json(snapshot);
});

syncRouter.post('/rescan', (c) => {
  const result = syncVaultFromDisk();
  return c.json({
    ok: true,
    ...result,
    synced_at: new Date().toISOString(),
  });
});

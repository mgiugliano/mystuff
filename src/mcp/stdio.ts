import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

// Redirect any accidental console.log from server/AI modules to stderr so stdout
// remains strictly clean JSON-RPC 2.0 frames for MCP stdio clients.
const writeStderr = (...args: unknown[]) => {
  process.stderr.write(
    args
      .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
      .join(' ') + '\n'
  );
};
console.log = writeStderr;
console.info = writeStderr;

// Ensure cwd defaults to the project root so ./vault resolves identically to `npm run live`
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');
process.chdir(projectRoot);

import { getConfig, initConfig } from '../server/config.js';
import { syncVaultFromDisk } from '../server/vault/sync.js';
import {
  createInventoryMcpServer,
  directLocalToolExecutor,
  type McpToolName,
  type ToolExecutionOutput,
  type ToolExecutor,
} from '../server/mcp/server.js';

let directVaultSynced = false;

const hybridToolExecutor: ToolExecutor = async (
  tool: McpToolName,
  args: Record<string, unknown>
): Promise<ToolExecutionOutput> => {
  const cfg = getConfig();
  const baseUrl = `http://${cfg.host}:${cfg.port}`;

  // 1. Prefer delegating to the running live My Stuff server if online:
  // avoids two processes writing SQLite concurrently and updates live UI state immediately.
  try {
    const res = await fetch(`${baseUrl}/api/agent/tool`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.agentToken}`,
      },
      body: JSON.stringify({ tool, args }),
      signal: AbortSignal.timeout(15000),
    });

    if (res.ok) {
      const json = (await res.json()) as {
        ok: boolean;
        result: ToolExecutionOutput;
      };
      if (json && json.result) {
        directVaultSynced = false;
        return json.result;
      }
    }
  } catch {
    // Live server is not running — fall back seamlessly to direct vault + SQLite access!
  }

  // 2. Direct local fallback when web server on port 3456 is stopped
  if (!directVaultSynced) {
    syncVaultFromDisk();
    directVaultSynced = true;
  }
  return directLocalToolExecutor(tool, args);
};

async function main() {
  initConfig();
  const server = createInventoryMcpServer(hybridToolExecutor);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`Fatal error starting My Stuff MCP stdio server: ${String(err)}\n`);
  process.exit(1);
});

#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

const mode = process.argv[2] || 'on';
const port = Number(process.env.PORT || 3456);

if (!Number.isInteger(port) || port <= 0 || port === 443 || port === 8899) {
  console.error(
    `Refusing to use reserved/conflicting port ${port}. Set PORT to a dedicated port like 3456.`
  );
  process.exit(1);
}

if (mode === 'off') {
  execFileSync('tailscale', ['serve', `--https=${port}`, 'off'], {
    stdio: 'inherit',
  });
  process.exit(0);
}

// Inspect existing tailscale serve config so we NEVER overwrite another service
let rawJson = '{}';
try {
  rawJson = execFileSync('tailscale', ['serve', 'status', '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch {
  // proceed if status empty
}

const firstBrace = rawJson.indexOf('{');
if (firstBrace !== -1) {
  try {
    const status = JSON.parse(rawJson.slice(firstBrace));
    const web = status.Web || {};
    for (const [hostPort, cfg] of Object.entries(web)) {
      if (hostPort.endsWith(`:${port}`)) {
        const existingProxy = cfg?.Handlers?.['/']?.Proxy || '';
        if (
          existingProxy &&
          !existingProxy.endsWith(`:${port}`) &&
          !existingProxy.endsWith(`:${port}/`)
        ) {
          console.error(
            `Aborting: Tailscale HTTPS port ${port} (${hostPort}) is already serving ${existingProxy}.`
          );
          process.exit(1);
        }
      }
    }
  } catch {
    // ignore JSON parse issues
  }
}

console.log(
  `Configuring isolated Tailscale HTTPS port ${port} -> http://127.0.0.1:${port} (leaving port 443 and all other services untouched)...`
);
execFileSync(
  'tailscale',
  ['serve', '--bg', `--https=${port}`, `http://127.0.0.1:${port}`],
  { stdio: 'inherit' }
);

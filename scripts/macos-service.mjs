#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

if (process.platform !== 'darwin') {
  console.error('This helper manages macOS launchd LaunchAgents (darwin only).');
  process.exit(1);
}

const action = (process.argv[2] || 'status').toLowerCase();
const label = process.env.MYSTUFF_LAUNCHD_LABEL || 'com.mystuff.server';
const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
const domainTarget = `gui/${uid}`;
const serviceTarget = `${domainTarget}/${label}`;

function resolveStableNodeBinary() {
  for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    try {
      if (
        fs.existsSync(candidate) &&
        fs.realpathSync(candidate) === fs.realpathSync(process.execPath)
      ) {
        return candidate;
      }
    } catch {
      // fall through
    }
  }
  return process.execPath;
}

const homeDir = os.homedir();
const projectDir = process.cwd();
const nodeBin = resolveStableNodeBinary();
const tsxCli = path.join(projectDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const serverEntry = path.join(projectDir, 'src', 'server', 'index.ts');
const distClientDir = path.join(projectDir, 'dist', 'client');

const launchAgentsDir = path.join(homeDir, 'Library', 'LaunchAgents');
const plistPath = path.join(launchAgentsDir, `${label}.plist`);

const cacheDir = path.resolve(
  (process.env.MYSTUFF_CACHE_DIR || path.join(homeDir, '.mystuff')).replace(
    /^~(?=$|\/)/,
    homeDir
  )
);
const outLogPath = path.join(cacheDir, 'mystuff.out.log');
const errLogPath = path.join(cacheDir, 'mystuff.err.log');

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildPlistXml() {
  const nodeDir = path.dirname(nodeBin);
  const envPath = Array.from(
    new Set([
      nodeDir,
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
      '/usr/sbin',
      '/sbin',
    ])
  ).join(':');

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodeBin)}</string>
    <string>${escapeXml(tsxCli)}</string>
    <string>${escapeXml(serverEntry)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(projectDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key>
    <string>production</string>
    <key>PATH</key>
    <string>${escapeXml(envPath)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>StandardOutPath</key>
  <string>${escapeXml(outLogPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(errLogPath)}</string>
</dict>
</plist>
`;
}

function tryBootout() {
  try {
    execFileSync('launchctl', ['bootout', serviceTarget], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    // ignore if not currently loaded
  }
}

function bootstrapWithRetry() {
  let lastErr = null;
  for (let i = 0; i < 12; i++) {
    try {
      execFileSync('launchctl', ['bootstrap', domainTarget, plistPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return;
    } catch (err) {
      lastErr = err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
  throw lastErr;
}

if (action === 'install') {
  if (!fs.existsSync(tsxCli)) {
    console.error('Missing dependencies. Run `npm install` first.');
    process.exit(1);
  }
  if (!fs.existsSync(distClientDir)) {
    console.log('Building production PWA bundle (`npm run build`)...');
    execFileSync('npm', ['run', 'build'], {
      cwd: projectDir,
      stdio: 'inherit',
    });
  }

  fs.mkdirSync(launchAgentsDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  tryBootout();
  fs.writeFileSync(plistPath, buildPlistXml(), 'utf8');
  bootstrapWithRetry();
  execFileSync('launchctl', ['kickstart', '-k', serviceTarget], {
    stdio: 'inherit',
  });

  console.log(`\n✓ Installed & started LaunchAgent: ${label}`);
  console.log(`  Plist: ${plistPath}`);
  console.log(`  Logs:  ${outLogPath}`);
  console.log(`         ${errLogPath}`);
  process.exit(0);
}

if (action === 'restart') {
  if (!fs.existsSync(plistPath)) {
    console.error(
      `LaunchAgent plist not found at ${plistPath}. Run \`npm run service:install\` first.`
    );
    process.exit(1);
  }
  execFileSync('launchctl', ['kickstart', '-k', serviceTarget], {
    stdio: 'inherit',
  });
  console.log(`✓ Restarted ${label}`);
  process.exit(0);
}

if (action === 'uninstall' || action === 'remove' || action === 'stop') {
  tryBootout();
  if (action !== 'stop' && fs.existsSync(plistPath)) {
    fs.unlinkSync(plistPath);
    console.log(`✓ Stopped & removed ${plistPath}`);
  } else {
    console.log(`✓ Stopped ${label}`);
  }
  process.exit(0);
}

if (action === 'logs') {
  for (const [title, file] of [
    ['STDOUT', outLogPath],
    ['STDERR', errLogPath],
  ]) {
    console.log(`=== ${title} (${file}) ===`);
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
      console.log(lines.slice(-40).join('\n') || '(empty)');
    } else {
      console.log('(not created yet)');
    }
  }
  process.exit(0);
}

if (action === 'status') {
  console.log(`LaunchAgent: ${label}`);
  console.log(`Plist:       ${plistPath} (${fs.existsSync(plistPath) ? 'installed' : 'not installed'})`);
  try {
    const out = execFileSync('launchctl', ['print', serviceTarget], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stateMatch = out.match(/state\s*=\s*([^\n]+)/);
    const pidMatch = out.match(/pid\s*=\s*([^\n]+)/);
    console.log(
      `launchd:     ${stateMatch ? stateMatch[1].trim() : 'loaded'}${
        pidMatch ? ` (pid ${pidMatch[1].trim()})` : ''
      }`
    );
  } catch {
    console.log('launchd:     not running');
  }
  process.exit(0);
}

console.error(
  `Unknown action "${action}". Usage: node scripts/macos-service.mjs [install|status|restart|logs|stop|uninstall]`
);
process.exit(1);

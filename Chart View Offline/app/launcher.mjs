#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OFFLINE_ROOT = path.resolve(__dirname, '..');
const SERVER_ENTRY = path.join(__dirname, 'server.cjs');
const PUBLIC_DIR = path.join(__dirname, 'public');
const USER_DATA_DIR = path.join(OFFLINE_ROOT, 'user-data');
const LOGS_DIR = path.join(USER_DATA_DIR, 'logs');
const BACKUPS_DIR = path.join(OFFLINE_ROOT, 'backups');
const RUNTIME_LOCK_PATH = path.join(USER_DATA_DIR, 'runtime.json');
const LOG_FILE_PATH = path.join(LOGS_DIR, 'server.log');
const HOST = '127.0.0.1';
const BASE_PORT = Number(process.env.CHART_VIEW_PORT || 3131);

function ensureRuntimeDirs() {
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

function readRuntimeLock() {
  try {
    if (!fs.existsSync(RUNTIME_LOCK_PATH)) return null;
    const raw = fs.readFileSync(RUNTIME_LOCK_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.port === 'number' && typeof parsed.pid === 'number') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeRuntimeLock(info) {
  ensureRuntimeDirs();
  fs.writeFileSync(RUNTIME_LOCK_PATH, JSON.stringify(info, null, 2) + '\n', 'utf-8');
}

function removeRuntimeLock() {
  try {
    if (fs.existsSync(RUNTIME_LOCK_PATH)) fs.unlinkSync(RUNTIME_LOCK_PATH);
  } catch {
    // Ignore
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function probeHealth(port) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`http://${HOST}:${port}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    return json && json.ok ? json : null;
  } catch {
    return null;
  }
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => resolve(false));
    srv.listen(port, HOST, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function findFreePort(startPort = BASE_PORT, maxPort = BASE_PORT + 25) {
  for (let p = startPort; p <= maxPort; p++) {
    if (await isPortFree(p)) return p;
  }
  throw new Error(`No free TCP port found between ${startPort} and ${maxPort}`);
}

function openBrowser(url) {
  if (process.env.CHART_VIEW_NO_BROWSER === '1') return;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Ignore
  }
}

async function startCommand() {
  ensureRuntimeDirs();

  if (!fs.existsSync(SERVER_ENTRY) || !fs.existsSync(path.join(PUBLIC_DIR, 'index.html'))) {
    console.error('Chart View Offline files are incomplete in app/. Please rebuild or restore app/.');
    process.exit(1);
  }

  const existing = readRuntimeLock();
  if (existing && isPidAlive(existing.pid)) {
    const health = await probeHealth(existing.port);
    if (health) {
      const url = `http://${HOST}:${existing.port}/`;
      console.log(`Chart View Offline is already running at ${url} (PID ${existing.pid})`);
      openBrowser(url);
      return;
    }
  }
  removeRuntimeLock();

  const port = await findFreePort();
  const url = `http://${HOST}:${port}/`;

  const logFd = fs.openSync(LOG_FILE_PATH, 'a');
  const childEnv = {
    ...process.env,
    NODE_ENV: 'production',
    CHART_VIEW_OFFLINE: '1',
    CHART_VIEW_HOST: HOST,
    PORT: String(port),
    CHART_VIEW_DATA_DIR: USER_DATA_DIR,
    CHART_VIEW_BACKUPS_DIR: BACKUPS_DIR,
    CHART_VIEW_PUBLIC_DIR: PUBLIC_DIR,
  };

  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: OFFLINE_ROOT,
    env: childEnv,
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });
  child.unref();
  fs.closeSync(logFd);

  const deadline = Date.now() + 20_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (!isPidAlive(child.pid)) {
      break;
    }
    const health = await probeHealth(port);
    if (health) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  if (!ready) {
    console.error(`Failed to start Chart View Offline server on port ${port}. Check log: ${LOG_FILE_PATH}`);
    try {
      process.kill(child.pid, 'SIGTERM');
    } catch {
      // Ignore
    }
    process.exit(1);
  }

  writeRuntimeLock({
    pid: child.pid,
    port,
    host: HOST,
    url,
    startedAt: Date.now(),
    rootDir: OFFLINE_ROOT,
  });

  console.log(`Chart View Offline started at ${url} (PID ${child.pid})`);
  openBrowser(url);
}

async function stopCommand() {
  const existing = readRuntimeLock();
  if (!existing) {
    console.log('Chart View Offline is not currently running.');
    return;
  }

  const health = await probeHealth(existing.port);
  if (health) {
    try {
      await fetch(`http://${HOST}:${existing.port}/api/system/shutdown`, {
        method: 'POST',
      });
    } catch {
      // Ignore shutdown socket close
    }
  }

  const waitUntil = Date.now() + 5000;
  while (Date.now() < waitUntil && isPidAlive(existing.pid)) {
    await new Promise((r) => setTimeout(r, 150));
  }

  if (isPidAlive(existing.pid)) {
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(existing.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        process.kill(existing.pid, 'SIGTERM');
      }
    } catch {
      // Ignore
    }
  }

  removeRuntimeLock();
  console.log('Chart View Offline stopped cleanly.');
}

async function statusCommand() {
  const existing = readRuntimeLock();
  if (!existing || !isPidAlive(existing.pid)) {
    console.log(JSON.stringify({ running: false }));
    return;
  }
  const health = await probeHealth(existing.port);
  console.log(
    JSON.stringify({
      running: Boolean(health),
      pid: existing.pid,
      port: existing.port,
      url: existing.url,
    })
  );
}

const cmd = process.argv[2] || 'start';
if (cmd === 'start') {
  startCommand().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else if (cmd === 'stop') {
  stopCommand().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else if (cmd === 'status') {
  statusCommand().catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  console.error(`Unknown command: ${cmd}`);
  process.exit(1);
}

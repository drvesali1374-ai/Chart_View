#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OFFLINE_DIR = path.join(ROOT_DIR, 'Chart View Offline');
const APP_DIR = path.join(OFFLINE_DIR, 'app');
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const RUNTIME_WIN_DIR = path.join(OFFLINE_DIR, 'runtime', 'win-x64');
const USER_DATA_DIR = path.join(OFFLINE_DIR, 'user-data');
const BACKUPS_DIR = path.join(OFFLINE_DIR, 'backups');

const NODE_WIN_VERSION = 'v22.24.0';
const NODE_WIN_ZIP_URL = `https://nodejs.org/dist/${NODE_WIN_VERSION}/node-${NODE_WIN_VERSION}-win-x64.zip`;
const NODE_WIN_SHASUMS_URL = `https://nodejs.org/dist/${NODE_WIN_VERSION}/SHASUMS256.txt`;
const NODE_EXE_ZIP_PATH = path.join(RUNTIME_WIN_DIR, 'node.exe.zip');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function cleanDirContentsPreservePath(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

async function ensurePortableWindowsNodeZip() {
  ensureDir(RUNTIME_WIN_DIR);
  if (fs.existsSync(NODE_EXE_ZIP_PATH) && fs.statSync(NODE_EXE_ZIP_PATH).size > 10_000_000) {
    console.log(`Portable Windows Node runtime already present: ${NODE_EXE_ZIP_PATH}`);
    return;
  }
  if (process.env.SKIP_WIN_NODE_DOWNLOAD === '1') {
    console.log('Skipping Windows Node download because SKIP_WIN_NODE_DOWNLOAD=1');
    return;
  }

  console.log(`Downloading official Node.js ${NODE_WIN_VERSION} win-x64 runtime for 100% offline Windows execution...`);
  const tmpDir = fs.mkdtempSync('/tmp/cv-win-node-');
  try {
    const zipFilename = `node-${NODE_WIN_VERSION}-win-x64.zip`;
    const downloadedZip = path.join(tmpDir, zipFilename);

    const [shasumRes, zipRes] = await Promise.all([
      fetch(NODE_WIN_SHASUMS_URL),
      fetch(NODE_WIN_ZIP_URL),
    ]);
    if (!shasumRes.ok || !zipRes.ok) {
      throw new Error(`Failed downloading Windows Node runtime (status ${zipRes.status})`);
    }
    const shasumsText = await shasumRes.text();
    const expectedLine = shasumsText
      .split('\n')
      .find((line) => line.trim().endsWith(zipFilename));
    const expectedHash = expectedLine ? expectedLine.trim().split(/\s+/)[0] : null;

    const zipArrayBuf = await zipRes.arrayBuffer();
    const zipBuf = Buffer.from(zipArrayBuf);
    fs.writeFileSync(downloadedZip, zipBuf);

    if (expectedHash) {
      const actualHash = crypto.createHash('sha256').update(zipBuf).digest('hex');
      if (actualHash !== expectedHash) {
        throw new Error(`SHA256 mismatch for ${zipFilename}: expected ${expectedHash}, got ${actualHash}`);
      }
      console.log(`Verified SHA256 (${actualHash.slice(0, 16)}...)`);
    }

    const innerEntry = `node-${NODE_WIN_VERSION}-win-x64/node.exe`;
    const pyScript = `
import zipfile
with zipfile.ZipFile(${JSON.stringify(downloadedZip)}, 'r') as zin:
  data = zin.read(${JSON.stringify(innerEntry)})
with zipfile.ZipFile(${JSON.stringify(NODE_EXE_ZIP_PATH)}, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zout:
  zout.writestr('node.exe', data)
`;
    execFileSync('python3', ['-c', pyScript], { stdio: 'inherit' });
    const sizeMb = (fs.statSync(NODE_EXE_ZIP_PATH).size / (1024 * 1024)).toFixed(2);
    console.log(`Packaged portable Windows runtime: ${NODE_EXE_ZIP_PATH} (${sizeMb} MB)`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function writeLauncherFiles() {
  ensureDir(APP_DIR);

  fs.writeFileSync(
    path.join(APP_DIR, 'package.json'),
    JSON.stringify(
      {
        name: 'chart-view-offline-runtime',
        private: true,
        version: '1.0.0',
        type: 'module',
      },
      null,
      2
    ) + '\n',
    'utf-8'
  );

  const launcherCode = `#!/usr/bin/env node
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
  fs.writeFileSync(RUNTIME_LOCK_PATH, JSON.stringify(info, null, 2) + '\\n', 'utf-8');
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
    const res = await fetch(\`http://\${HOST}:\${port}/api/health\`, { signal: controller.signal });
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
  throw new Error(\`No free TCP port found between \${startPort} and \${maxPort}\`);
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
      const url = \`http://\${HOST}:\${existing.port}/\`;
      console.log(\`Chart View Offline is already running at \${url} (PID \${existing.pid})\`);
      openBrowser(url);
      return;
    }
  }
  removeRuntimeLock();

  const port = await findFreePort();
  const url = \`http://\${HOST}:\${port}/\`;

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
    console.error(\`Failed to start Chart View Offline server on port \${port}. Check log: \${LOG_FILE_PATH}\`);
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

  console.log(\`Chart View Offline started at \${url} (PID \${child.pid})\`);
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
      await fetch(\`http://\${HOST}:\${existing.port}/api/system/shutdown\`, {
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
  console.error(\`Unknown command: \${cmd}\`);
  process.exit(1);
}
`;
  fs.writeFileSync(path.join(APP_DIR, 'launcher.mjs'), launcherCode, 'utf-8');

  const startBat = [
    '@echo off',
    'setlocal EnableExtensions',
    'chcp 65001 >nul 2>nul',
    'set "ROOT=%~dp0"',
    'set "WIN_NODE=%ROOT%runtime\\win-x64\\node.exe"',
    'set "WIN_NODE_ZIP=%ROOT%runtime\\win-x64\\node.exe.zip"',
    '',
    'if not exist "%WIN_NODE%" (',
    '  if exist "%WIN_NODE_ZIP%" (',
    '    echo Extracting portable Node.js runtime offline for first launch...',
    '    tar -xf "%WIN_NODE_ZIP%" -C "%ROOT%runtime\\win-x64" >nul 2>nul',
    '    if not exist "%WIN_NODE%" (',
    '      powershell -NoProfile -Command "Expand-Archive -LiteralPath \'%WIN_NODE_ZIP%\' -DestinationPath \'%ROOT%runtime\\win-x64\' -Force" >nul 2>nul',
    '    )',
    '  )',
    ')',
    '',
    'if exist "%WIN_NODE%" (',
    '  set "NODE_BIN=%WIN_NODE%"',
    ') else (',
    '  where node >nul 2>nul',
    '  if errorlevel 1 (',
    '    echo [Error] Portable Node.js runtime not found in runtime\\win-x64 and Node.js is not installed on system.',
    '    pause',
    '    exit /b 1',
    '  )',
    '  set "NODE_BIN=node"',
    ')',
    '',
    '"%NODE_BIN%" "%ROOT%app\\launcher.mjs" start',
    'if errorlevel 1 (',
    '  echo.',
    '  echo Failed to start Chart View Offline. See user-data\\logs\\server.log',
    '  pause',
    '  exit /b 1',
    ')',
    'exit /b 0',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(OFFLINE_DIR, 'Start Chart View Offline.bat'), startBat, 'utf-8');

  const stopBat = [
    '@echo off',
    'setlocal EnableExtensions',
    'chcp 65001 >nul 2>nul',
    'set "ROOT=%~dp0"',
    'set "WIN_NODE=%ROOT%runtime\\win-x64\\node.exe"',
    'if exist "%WIN_NODE%" (',
    '  set "NODE_BIN=%WIN_NODE%"',
    ') else (',
    '  set "NODE_BIN=node"',
    ')',
    '"%NODE_BIN%" "%ROOT%app\\launcher.mjs" stop',
    'if errorlevel 1 pause',
    'exit /b 0',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(OFFLINE_DIR, 'Stop Chart View Offline.bat'), stopBat, 'utf-8');

  const startSh = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

NODE_BIN=""
for candidate in \\
  "\${SCRIPT_DIR}/runtime/linux-x64/bin/node" \\
  "\${SCRIPT_DIR}/runtime/darwin-arm64/bin/node" \\
  "\${SCRIPT_DIR}/runtime/darwin-x64/bin/node"; do
  if [ -x "$candidate" ]; then
    NODE_BIN="$candidate"
    break
  fi
done

if [ -z "$NODE_BIN" ]; then
  if command -v node >/dev/null 2>&1; then
    NODE_BIN="$(command -v node)"
  else
    echo "Error: Node.js >= 22 is required to launch Chart View Offline on Linux/macOS." >&2
    exit 1
  fi
fi

"$NODE_BIN" "\${SCRIPT_DIR}/app/launcher.mjs" start
`;
  const stopSh = `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"

NODE_BIN=""
for candidate in \\
  "\${SCRIPT_DIR}/runtime/linux-x64/bin/node" \\
  "\${SCRIPT_DIR}/runtime/darwin-arm64/bin/node" \\
  "\${SCRIPT_DIR}/runtime/darwin-x64/bin/node"; do
  if [ -x "$candidate" ]; then
    NODE_BIN="$candidate"
    break
  fi
done

if [ -z "$NODE_BIN" ]; then
  NODE_BIN="$(command -v node)"
fi

"$NODE_BIN" "\${SCRIPT_DIR}/app/launcher.mjs" stop
`;
  const startShPath = path.join(OFFLINE_DIR, 'start-offline.sh');
  const stopShPath = path.join(OFFLINE_DIR, 'stop-offline.sh');
  fs.writeFileSync(startShPath, startSh, 'utf-8');
  fs.writeFileSync(stopShPath, stopSh, 'utf-8');
  fs.chmodSync(startShPath, 0o755);
  fs.chmodSync(stopShPath, 0o755);

  const entryHtml = `<!doctype html>
<html lang="fa" dir="rtl" class="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Chart View Offline — ورود به نسخه مستقل</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
        background: #0b0f17;
        color: #f1f5f9;
        font-family: Tahoma, Arial, sans-serif;
      }
      .card {
        width: 100%;
        max-width: 680px;
        background: #111827;
        border: 1px solid #1e293b;
        border-radius: 16px;
        padding: 28px;
        line-height: 1.85;
      }
      h1 {
        margin: 0 0 8px;
        font-size: 20px;
        color: #38bdf8;
      }
      .sub {
        color: #94a3b8;
        font-size: 13px;
        margin: 0 0 18px;
      }
      .status {
        padding: 12px 14px;
        border-radius: 10px;
        background: #0b0f17;
        border: 1px solid #1e293b;
        font-size: 13px;
        margin-bottom: 18px;
        color: #cbd5e1;
      }
      .box {
        background: #0b0f17;
        border: 1px solid #1e293b;
        border-radius: 10px;
        padding: 14px 16px;
        margin-bottom: 14px;
        font-size: 13px;
      }
      code {
        direction: ltr;
        display: inline-block;
        background: #1e293b;
        color: #7dd3fc;
        padding: 2px 8px;
        border-radius: 6px;
        font-family: monospace;
      }
      button {
        background: #38bdf8;
        color: #09111f;
        border: none;
        border-radius: 8px;
        padding: 10px 18px;
        font-size: 13px;
        font-weight: bold;
        cursor: pointer;
      }
      button:hover { background: #7dd3fc; }
    </style>
  </head>
  <body>
    <main class="card">
      <h1>Chart View Offline</h1>
      <p class="sub">نسخه مستقل و آفلاین پلتفرم تحلیل بازار، کندل‌شناسی و بک‌تست استراتژی</p>

      <div id="status" class="status">در حال جستجوی سرور محلی Chart View Offline روی این سیستم...</div>

      <div class="box">
        <strong>راه‌اندازی یک‌کلیک در ویندوز:</strong><br />
        روی فایل <code>Start Chart View Offline.bat</code> در همین پوشه دوبار کلیک کنید تا برنامه به‌صورت خودکار اجرا و در مرورگر باز شود. برای بستن امن از <code>Stop Chart View Offline.bat</code> یا دکمه «بستن امن سرور محلی» داخل برنامه استفاده کنید.
      </div>

      <div class="box">
        <strong>راه‌اندازی در لینوکس یا مک:</strong><br />
        دستور <code>./start-offline.sh</code> را اجرا کنید و برای توقف از <code>./stop-offline.sh</code> استفاده نمایید.
      </div>

      <button id="retry-btn" type="button">تلاش مجدد برای اتصال به سرور محلی</button>
    </main>

    <script>
      const statusEl = document.getElementById('status');
      const retryBtn = document.getElementById('retry-btn');

      async function detectRunningServer() {
        statusEl.textContent = 'در حال بررسی پورت‌های محلی (3131 تا 3150)...';
        for (let port = 3131; port <= 3150; port++) {
          const url = 'http://127.0.0.1:' + port + '/api/health';
          try {
            const ctrl = new AbortController();
            const t = setTimeout(() => ctrl.abort(), 350);
            const res = await fetch(url, { signal: ctrl.signal });
            clearTimeout(t);
            if (res.ok) {
              const data = await res.json();
              if (data && data.ok) {
                statusEl.textContent = 'سرور محلی یافت شد (' + port + ') — در حال انتقال به برنامه...';
                window.location.href = 'http://127.0.0.1:' + port + '/';
                return;
              }
            }
          } catch {}
        }
        statusEl.textContent = 'سرور محلی هنوز اجرا نشده است. لطفاً فایل Start Chart View Offline.bat (ویندوز) یا start-offline.sh (لینوکس/مک) را اجرا کنید.';
      }

      retryBtn.addEventListener('click', detectRunningServer);
      detectRunningServer();
    </script>
  </body>
</html>
`;
  fs.writeFileSync(path.join(OFFLINE_DIR, 'index.html'), entryHtml, 'utf-8');
}

function writeReadmeFa() {
  const readme = `# راهنمای کامل نسخه آفلاین Chart View (Chart View Offline)

این پوشه شامل **نسخه مستقل، پرتابل و آفلاین** پلتفرم \`Chart View\` است که تمام امکانات نسخه اصلی (مدیریت داده، نمودار تعاملی و ابزارهای ترسیمی، استراتژی \`trend_staged_v1\`، استراتژی \`fake_breakout_v1\` با مدیریت چندمرحله‌ای \`P1/P2/P3\` و فیک بریک‌اوت کمکی، تحلیل چرخه‌ها، بهینه‌ساز + هیت‌مپ + Walk-Forward، پریست‌ها و اجراهای سنجاق‌شده) را بدون نیاز به کدنویسی، VS Code یا سرویس‌های آنلاین روی سیستم شخصی اجرا می‌کند.

---

## ۱. ساختار پوشه‌ها و تفکیک برنامه از داده‌های کاربر

\`\`\`
Chart View Offline/
├── index.html                    ← صفحه ورودی و راهنمای اتصال خودکار به سرور محلی
├── Start Chart View Offline.bat  ← اجرای یک‌کلیک در ویندوز (راه‌اندازی و باز کردن مرورگر)
├── Stop Chart View Offline.bat   ← بستن ایمن سرور محلی در ویندوز
├── start-offline.sh              ← اجرای یک‌کلیک در لینوکس و مک
├── stop-offline.sh               ← بستن ایمن سرور در لینوکس و مک
├── README-FA.md                  ← همین راهنما
├── app/                          ← هسته اجرایی برنامه و فایل‌های کامپایل‌شده (تغییر ندهید)
│   ├── launcher.mjs
│   ├── server.cjs
│   └── public/
├── runtime/                      ← موتور اجرای محلی (Node.js پرتابل بدون نیاز به نصب)
│   └── win-x64/node.exe.zip
├── user-data/                    ← دیتابیس اختصاصی کاربر (داده‌های بازار، ترسیم‌ها، تنظیمات)
│   └── chart_view.db
└── backups/                      ← پوشه ذخیره‌سازی فایل‌های پشتیبان کامل (.cvbackup.json)
\`\`\`

> **نکته بسیار مهم:** ساختار \`app/\` و \`runtime/\` کاملاً از \`user-data/\` و \`backups/\` جدا است. در به‌روزرسانی‌های آینده فقط فایل‌های برنامه جایگزین می‌شوند و داده‌های شما در \`user-data/\` و \`backups/\` دست‌نخورده باقی می‌مانند.

---

## ۲. نحوه اجرای برنامه

### در ویندوز (کاملاً بدون نیاز به نصب Node.js)
1. وارد پوشه \`Chart View Offline\` شوید.
2. روی فایل **\`Start Chart View Offline.bat\`** دوبار کلیک کنید.
3. در اولین اجرا، موتور پرتابل \`node.exe\` به‌صورت کاملاً آفلاین از \`runtime\\win-x64\\node.exe.zip\` استخراج می‌شود.
4. سرور محلی فقط روی آدرس امن \`127.0.0.1\` (پورت \`3131\` یا اولین پورت آزاد بعدی) بالا می‌آید و مرورگر به‌طور خودکار باز می‌شود.
5. اگر برنامه از قبل باز باشد و دوباره روی فایل کلیک کنید، نمونه تکراری اجرا نمی‌شود و همان برنامه فعال باز می‌شود.

### در لینوکس یا مک
- در ترمینال داخل پوشه \`Chart View Offline\` دستور زیر را اجرا کنید:
\`\`\`bash
./start-offline.sh
\`\`\`
*(پیش‌نیاز روی لینوکس/مک: وجود Node.js نسخه ۲۲ به بالا روی سیستم یا قرار دادن باینری \`node\` در \`runtime/linux-x64/bin/node\` یا \`runtime/darwin-arm64/bin/node\`.)*

### بستن ایمن برنامه
- در ویندوز: دوبار کلیک روی **\`Stop Chart View Offline.bat\`**
- در لینوکس/مک: اجرای **\`./stop-offline.sh\`**
- یا از داخل خود برنامه در تب **مدیریت داده** ← دکمه **«بستن امن سرور محلی»**

> پیش از خاموش شدن سرور، عملیات‌های دانلود در حال اجرا به‌صورت امن \`paused\` می‌شوند و فایل دیتابیس SQLite checkpoint و بسته می‌شود تا هیچ داده‌ای آسیب نبیند.

---

## ۳. محل ذخیره داده‌ها (کاربر و پشتیبان)

- تمامی کندل‌ها، نمادها، ترسیم‌های نمودار، پریست‌ها، اجراهای سنجاق‌شده و آخرین وضعیت صفحات شما در فایل:
  - \`Chart View Offline/user-data/chart_view.db\`
  ذخیره می‌شوند.
- فایل‌های بکاپ دستی و بکاپ‌های اضطراری پیش از بازیابی در پوشه:
  - \`Chart View Offline/backups/\`
  ذخیره می‌شوند.

---

## ۴. چه بخش‌هایی کاملاً آفلاین کار می‌کنند و چه بخش‌هایی اینترنت می‌خواهند؟

### کاملاً آفلاین (بدون نیاز به اینترنت):
- مشاهده نمودارها، پیمایش، تغییر تایم‌فریم‌ها از داده پایه و تمامی ابزارهای ترسیمی
- اجرای کامل استراتژی‌های \`trend_staged_v1\` و \`fake_breakout_v1\` روی داده‌های ذخیره‌شده
- اجرای بهینه‌ساز (Sweep)، هیت‌مپ پارامترها و Walk-Forward
- بررسی جدول چرخه‌ها، معاملات، منحنی سرمایه و شاخص‌های آماری
- ساخت، ویرایش و مدیریت پریست‌ها و اجراهای سنجاق‌شده
- شبیه‌ساز محلی تولید داده (\`simulator\`) برای آزمایش سریع بدون اینترنت
- خروجی گرفتن و وارد کردن بسته‌های داده (\`.cvdata.json\`) و پشتیبان‌گیری/بازیابی کامل (\`.cvbackup.json\`)

### نیازمند اینترنت:
- دریافت کندل‌های جدید یا تاریخی از صرافی‌های آنلاین (Binance Spot/Futures، OKX، Bybit)

> در صورت قطع بودن اینترنت، داده‌های قبلی هیچ آسیبی نمی‌بینند و پیام شفاف وضعیت آفلاین نمایش داده می‌شود.

---

## ۵. دریافت داده هوشمند وقتی به اینترنت متصل هستید

در حالت اتصال به اینترنت، دریافت داده با حداکثر صرفه‌جویی انجام می‌شود:
- **دریافت افزایشی (Incremental):** پیش از دانلود، بازه‌های زمانی موجود در دیتابیس محلی بررسی می‌شوند و **فقط بازه‌های جدید یا شکاف‌های خالی** از صرافی دریافت می‌شوند.
- **پیشنهاد استفاده از تایم‌فریم پایه کوچک‌تر:** اگر داده تایم‌فریم کوچک‌تر (مثلاً \`5m\`) از قبل روی سیستم ذخیره باشد، برنامه اعلام می‌کند تایم‌فریم بالاتر (مثلاً \`15m\` یا \`1h\`) بدون دانلود مجدد مستقیماً قابل ساخت و تحلیل است.
- **مدیریت Rate Limit:** در صورت محدودیت نرخ درخواست صرافی (\`429/418\`) صبر هوشمند با \`Retry-After\` انجام می‌شود.

---

## ۶. انتقال داده از نسخه آنلاین یا جابه‌جایی به لپ‌تاپ دیگر

### روش الف) انتقال یک نماد مشخص (\`.cvdata.json\`)
1. در جدول «مجموعه داده‌های ذخیره‌شده» دکمه **«خروجی»** کنار نماد موردنظر را بزنید.
2. فایل \`.cvdata.json\` شامل کندل‌ها، فراداده و ترسیم‌های همان نماد ذخیره می‌شود.
3. در لپ‌تاپ دیگر یا نسخه آفلاین، از بخش **«وارد کردن بسته مجموعه داده»** فایل را انتخاب و حالت \`ادغام\` یا \`جایگزینی\` را برگزینید.

### روش ب) انتقال کل برنامه و بکاپ کامل (\`.cvbackup.json\`)
1. در بخش مدیریت بکاپ، **«دانلود بکاپ کامل»** یا **«ذخیره در پوشه Backups»** را بزنید.
2. فایل \`.cvbackup.json\` را به سیستم جدید منتقل کرده و با **«بازیابی از فایل روی سیستم»** (در حالت ادغام ایمن یا جایگزینی کامل) بازیابی کنید.
   - در حالت جایگزینی کامل، برنامه پیش از اعمال تغییرات به‌صورت خودکار یک بکاپ اضطراری در \`backups/\` ایجاد می‌کند.

### روش ج) کپی مستقیم کل پوشه
چون مسیرها نسبی هستند، با کپی کردن کامل پوشه \`Chart View Offline\` روی یک فلش یا لپ‌تاپ دیگر و اجرای \`Start Chart View Offline.bat\`، تمام داده‌ها و ترسیم‌های قبلی آماده اجرا هستند.

---

## ۷. عیب‌یابی سریع و اشغال بودن پورت

- **اگر پورت پیش‌فرض \`3131\` اشغال بود:** لانچر به‌صورت خودکار اولین پورت آزاد بین \`3131\` تا \`3150\` را انتخاب می‌کند و برنامه بدون خطا باز می‌شود.
- **اگر مرورگر باز نشد:** فایل \`index.html\` را باز کنید تا به‌صورت خودکار به سرور فعال وصل شود، یا آدرس نمایش‌داده‌شده در \`user-data/logs/server.log\` را در مرورگر وارد کنید.
- **اگر نیاز به لاگ خطا داشتید:** فایل متنی \`Chart View Offline/user-data/logs/server.log\` جزئیات را ثبت می‌کند.

---

## ۸. به‌روزرسانی نسخه برنامه در آینده (برای توسعه‌دهندگان)

در مخزن اصلی پروژه، اجرای دستور زیر:
\`\`\`bash
npm run build:offline
\`\`\`
فقط فایل‌های اجرایی \`Chart View Offline/app/\`، اسکریپت‌های اجرا و راهنما را به‌روزرسانی می‌کند و **هرگز به پوشه‌های \`user-data/\` و \`backups/\` دست نمی‌زند.**
`;
  fs.writeFileSync(path.join(OFFLINE_DIR, 'README-FA.md'), readme, 'utf-8');
}

function ensureUserDataDirectories() {
  ensureDir(USER_DATA_DIR);
  ensureDir(BACKUPS_DIR);
  const keepUser = path.join(USER_DATA_DIR, '.gitkeep');
  const keepBackups = path.join(BACKUPS_DIR, '.gitkeep');
  if (!fs.existsSync(keepUser)) fs.writeFileSync(keepUser, '', 'utf-8');
  if (!fs.existsSync(keepBackups)) fs.writeFileSync(keepBackups, '', 'utf-8');
}

function copyDirRecursive(src, dst) {
  ensureDir(dst);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

async function main() {
  console.log('Building Chart View Offline standalone edition...');
  ensureDir(OFFLINE_DIR);
  ensureUserDataDirectories();

  console.log('1/4 Building React + Tailwind frontend bundle...');
  const viteBin = path.join(ROOT_DIR, 'node_modules', '.bin', 'vite');
  execFileSync(viteBin, ['build'], { cwd: ROOT_DIR, stdio: 'inherit' });

  cleanDirContentsPreservePath(PUBLIC_DIR);
  copyDirRecursive(path.join(ROOT_DIR, 'dist'), PUBLIC_DIR);

  console.log('2/4 Bundling standalone server (app/server.cjs)...');
  const esbuildBin = path.join(ROOT_DIR, 'node_modules', '.bin', 'esbuild');
  const serverBundleOut = path.join(APP_DIR, 'server.cjs');
  execFileSync(
    esbuildBin,
    [
      path.join(ROOT_DIR, 'server.ts'),
      '--bundle',
      '--platform=node',
      '--target=node22',
      '--format=cjs',
      '--external:vite',
      '--external:node:sqlite',
      `--outfile=${serverBundleOut}`,
    ],
    { cwd: ROOT_DIR, stdio: 'inherit' }
  );

  console.log('3/4 Generating launchers, entry HTML, and README-FA.md...');
  writeLauncherFiles();
  writeReadmeFa();

  console.log('4/4 Checking portable Windows Node.js runtime...');
  await ensurePortableWindowsNodeZip();

  console.log('Done! Chart View Offline package built cleanly at:', OFFLINE_DIR);
}

main().catch((err) => {
  console.error('build-offline failed:', err);
  process.exit(1);
});

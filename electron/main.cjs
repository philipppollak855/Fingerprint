const { app, BrowserWindow, shell, dialog, ipcMain } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

let mainWindow = null;
let serverProcess = null;
let embeddedServerPort = 3000;
let latestRemoteUpdate = null;
let updateCheckInterval = null;

function readLocalBuildInfo() {
  const fallback = {
    channel: 'buero',
    version: app.getVersion() || '1.0.0',
    buildNumber: 0,
    commitSha: '',
    builtAt: '',
    repo: '',
    runtime: 'electron',
  };
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...fallback,
      ...parsed,
      channel: 'buero',
      runtime: 'electron',
      buildNumber: Number.isFinite(Number(parsed.buildNumber)) ? Number(parsed.buildNumber) : 0,
    };
  } catch {
    return fallback;
  }
}

const LOCAL_BUILD_INFO = readLocalBuildInfo();

function sendUpdaterStatus(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('abdruck-updater:status', payload);
  }
}

function compareSemver(a, b) {
  const parse = (v) =>
    String(v || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .split('.')
      .slice(0, 3)
      .map((part) => {
        const n = Number.parseInt(part.replace(/[^0-9].*$/, ''), 10);
        return Number.isFinite(n) ? n : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function isNewerRemote(local, remote) {
  if (!remote || !remote.downloadUrl) return false;
  if (remote.channel && remote.channel !== 'buero') return false;
  if (remote.buildNumber > 0 && local.buildNumber > 0) {
    if (remote.buildNumber > local.buildNumber) return true;
    if (remote.buildNumber < local.buildNumber) return false;
  }
  const sem = compareSemver(remote.version, local.version);
  if (sem > 0) return true;
  if (sem < 0) return false;
  if (
    remote.commitSha &&
    local.commitSha &&
    remote.commitSha.slice(0, 7).toLowerCase() !== local.commitSha.slice(0, 7).toLowerCase()
  ) {
    return remote.buildNumber >= local.buildNumber;
  }
  return false;
}

function isAllowedUpdateHost(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'github.com' ||
      host === 'api.github.com' ||
      host.endsWith('.githubusercontent.com') ||
      host === 'objects.githubusercontent.com'
    );
  } catch {
    return false;
  }
}

function fetchJsonHttps(url, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    if (!isAllowedUpdateHost(url)) {
      reject(new Error('Ungültige Update-URL.'));
      return;
    }
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': `AbdruckAtelier-Desktop/${LOCAL_BUILD_INFO.version}`,
          Accept: 'application/json, application/vnd.github+json',
          'Cache-Control': 'no-cache',
        },
        timeout: 15000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Zu viele Weiterleitungen beim Update-Abruf.'));
            return;
          }
          const nextUrl = new URL(res.headers.location, url).toString();
          fetchJsonHttps(nextUrl, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Update-Server antwortete mit HTTP ${status}.`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve(JSON.parse(text));
          } catch {
            reject(new Error('Update-Antwort konnte nicht gelesen werden.'));
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('Zeitüberschreitung bei der Update-Suche.'));
    });
    req.on('error', reject);
  });
}

function parseReleaseFallback(rel) {
  if (!rel || typeof rel !== 'object') return null;
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const exeAsset = assets.find(
    (a) =>
      typeof a?.name === 'string' &&
      a.name.toLowerCase().endsWith('.exe') &&
      typeof a.browser_download_url === 'string' &&
      isAllowedUpdateHost(a.browser_download_url),
  );
  if (!exeAsset) return null;

  let meta = {};
  if (typeof rel.body === 'string') {
    const match = /<!--\s*abdruck-update-meta:(\{[\s\S]*?\})\s*-->/.exec(rel.body);
    if (match?.[1]) {
      try {
        meta = JSON.parse(match[1]);
      } catch {
        meta = {};
      }
    }
  }
  const buildMatch = typeof rel.name === 'string' ? /Build\s*#?(\d+)/i.exec(rel.name) : null;
  const buildNumber = Number(meta.buildNumber) || (buildMatch ? Number(buildMatch[1]) : 0) || 0;
  return {
    channel: 'buero',
    version: String(meta.version || (buildNumber > 0 ? `1.0.${buildNumber}` : '1.0.0')),
    buildNumber,
    commitSha: String(meta.commitSha || ''),
    publishedAt: String(meta.publishedAt || rel.published_at || ''),
    downloadUrl: exeAsset.browser_download_url,
    assetName: exeAsset.name || 'AbdruckAtelier-Buero-Setup.exe',
    sha256: typeof meta.sha256 === 'string' ? meta.sha256.toLowerCase() : undefined,
    sizeBytes: typeof exeAsset.size === 'number' ? exeAsset.size : undefined,
    notes: typeof meta.notes === 'string' ? meta.notes : undefined,
    releaseUrl: typeof rel.html_url === 'string' ? rel.html_url : undefined,
  };
}

async function checkRemoteDesktopUpdate() {
  const repo = LOCAL_BUILD_INFO.repo;
  if (!repo) {
    return {
      ok: true,
      available: false,
      local: LOCAL_BUILD_INFO,
      remote: null,
    };
  }

  let remote = null;
  const manifestUrl = `https://github.com/${repo}/releases/download/buero-latest/update-manifest.json?t=${Date.now()}`;
  try {
    const raw = await fetchJsonHttps(manifestUrl);
    if (raw && typeof raw.downloadUrl === 'string' && isAllowedUpdateHost(raw.downloadUrl)) {
      remote = {
        channel: 'buero',
        version: String(raw.version || '1.0.0'),
        buildNumber: Number(raw.buildNumber) || 0,
        commitSha: String(raw.commitSha || ''),
        publishedAt: String(raw.publishedAt || ''),
        downloadUrl: raw.downloadUrl,
        assetName: String(raw.assetName || 'AbdruckAtelier-Buero-Setup.exe'),
        sha256: typeof raw.sha256 === 'string' ? raw.sha256.toLowerCase() : undefined,
        sizeBytes: typeof raw.sizeBytes === 'number' ? raw.sizeBytes : undefined,
        notes: typeof raw.notes === 'string' ? raw.notes : undefined,
        releaseUrl: typeof raw.releaseUrl === 'string' ? raw.releaseUrl : undefined,
      };
    }
  } catch {
    // Fall back to GitHub Releases API
  }

  if (!remote) {
    const apiUrl = `https://api.github.com/repos/${repo}/releases/tags/buero-latest`;
    const releasePayload = await fetchJsonHttps(apiUrl);
    remote = parseReleaseFallback(releasePayload);
  }

  const available = isNewerRemote(LOCAL_BUILD_INFO, remote);
  latestRemoteUpdate = available ? remote : null;

  return {
    ok: true,
    available,
    local: LOCAL_BUILD_INFO,
    remote: available ? remote : null,
  };
}

function downloadFileWithProgress(url, destPath, onProgress, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    if (!isAllowedUpdateHost(url)) {
      reject(new Error('Download-URL ist nicht freigegeben.'));
      return;
    }
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': `AbdruckAtelier-Desktop/${LOCAL_BUILD_INFO.version}`,
        },
        timeout: 60000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('Zu viele Weiterleitungen beim Download.'));
            return;
          }
          const nextUrl = new URL(res.headers.location, url).toString();
          downloadFileWithProgress(nextUrl, destPath, onProgress, redirectsLeft - 1).then(
            resolve,
            reject,
          );
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`Download fehlgeschlagen (HTTP ${status}).`));
          return;
        }

        const totalBytes = Number(res.headers['content-length'] || 0);
        let receivedBytes = 0;
        const hash = crypto.createHash('sha256');
        const outStream = fs.createWriteStream(destPath);

        res.on('data', (chunk) => {
          receivedBytes += chunk.length;
          hash.update(chunk);
          if (totalBytes > 0) {
            const pct = Math.min(99, Math.round((receivedBytes / totalBytes) * 100));
            onProgress(pct);
          }
        });

        res.pipe(outStream);

        outStream.on('finish', () => {
          outStream.close(() => {
            resolve({
              sha256: hash.digest('hex').toLowerCase(),
              bytes: receivedBytes,
            });
          });
        });

        outStream.on('error', (err) => {
          try {
            fs.unlinkSync(destPath);
          } catch {
            // ignore
          }
          reject(err);
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Zeitüberschreitung beim Herunterladen des Updates.'));
    });
    req.on('error', reject);
  });
}

async function performDesktopUpdateInstall(remoteArg) {
  const target = remoteArg || latestRemoteUpdate;
  if (!target || !target.downloadUrl || !isAllowedUpdateHost(target.downloadUrl)) {
    return { ok: false, error: 'Keine gültige Update-Datei gefunden.' };
  }

  const safeBuild = String(target.buildNumber || Date.now()).replace(/[^0-9a-zA-Z_-]/g, '');
  const installerPath = path.join(os.tmpdir(), `AbdruckAtelier-Buero-Setup-${safeBuild}.exe`);

  sendUpdaterStatus({
    phase: 'downloading',
    remote: target,
    progressPercent: 1,
    message: 'Neuer Windows-Installer wird heruntergeladen…',
  });

  try {
    let lastSentPct = -1;
    const { sha256 } = await downloadFileWithProgress(target.downloadUrl, installerPath, (pct) => {
      if (pct !== lastSentPct) {
        lastSentPct = pct;
        sendUpdaterStatus({
          phase: 'downloading',
          remote: target,
          progressPercent: pct,
          message: `Update wird heruntergeladen… ${pct} %`,
        });
      }
    });

    if (target.sha256 && sha256 !== target.sha256.toLowerCase()) {
      try {
        fs.unlinkSync(installerPath);
      } catch {
        // ignore
      }
      throw new Error(
        'Prüfsumme der heruntergeladenen Update-Datei stimmt nicht überein. Update wurde abgebrochen.',
      );
    }

    sendUpdaterStatus({
      phase: 'installing',
      remote: target,
      progressPercent: 100,
      message: 'Installer wird gestartet – AbdruckAtelier startet danach automatisch neu…',
    });

    // Launch NSIS installer detached and quit this app so files can be updated cleanly
    const installerProc = spawn(installerPath, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    installerProc.unref();

    setTimeout(() => {
      stopEmbeddedServer();
      app.quit();
    }, 650);

    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Update-Download fehlgeschlagen.';
    sendUpdaterStatus({
      phase: 'error',
      remote: target,
      progressPercent: 0,
      message: msg,
    });
    return { ok: false, error: msg };
  }
}

function registerUpdaterIpc() {
  ipcMain.handle('abdruck-updater:get-build-info', async () => LOCAL_BUILD_INFO);

  ipcMain.handle('abdruck-updater:check', async () => {
    try {
      return await checkRemoteDesktopUpdate();
    } catch (err) {
      return {
        ok: false,
        available: false,
        local: LOCAL_BUILD_INFO,
        remote: null,
        error: err instanceof Error ? err.message : 'Update-Prüfung fehlgeschlagen.',
      };
    }
  });

  ipcMain.handle('abdruck-updater:download-and-install', async (_event, remote) => {
    return performDesktopUpdateInstall(remote);
  });

  ipcMain.handle('abdruck-desktop:select-directory', async (_event, defaultPath) => {
    try {
      const result = await dialog.showOpenDialog(mainWindow || undefined, {
        title: 'Globalen Firmenarchiv-Ordner auswählen',
        defaultPath: typeof defaultPath === 'string' && defaultPath.trim() ? defaultPath.trim() : undefined,
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
        return { ok: false, cancelled: true, path: '' };
      }
      return { ok: true, cancelled: false, path: result.filePaths[0] };
    } catch (err) {
      return {
        ok: false,
        cancelled: false,
        path: '',
        error: err instanceof Error ? err.message : 'Ordner-Auswahl fehlgeschlagen.',
      };
    }
  });

  ipcMain.handle('abdruck-desktop:open-external-auth', async (_event, sessionId) => {
    const cleanId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!/^[a-f0-9]{32,128}$/i.test(cleanId)) {
      return { ok: false, error: 'Ungültige Anmelde-Sitzung.' };
    }
    try {
      const authUrl = `http://localhost:${embeddedServerPort}/buero?desktopAuth=${encodeURIComponent(cleanId)}`;
      await shell.openExternal(authUrl);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Standard-Browser konnte nicht geöffnet werden.',
      };
    }
  });

  ipcMain.handle('abdruck-desktop:focus-window', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    return { ok: true };
  });
}

function scheduleBackgroundUpdateChecks() {
  if (!LOCAL_BUILD_INFO.repo) return;

  const runSilentCheck = async () => {
    try {
      const result = await checkRemoteDesktopUpdate();
      if (result.ok && result.available && result.remote) {
        sendUpdaterStatus({
          phase: 'available',
          remote: result.remote,
          progressPercent: 0,
          message: `Neue Büro-Version v${result.remote.version} (Build #${result.remote.buildNumber}) ist verfügbar.`,
          checkedAt: new Date().toISOString(),
        });
      }
    } catch {
      // Silent background check never interrupts office work when offline
    }
  };

  setTimeout(runSilentCheck, 6000);
  updateCheckInterval = setInterval(runSilentCheck, 30 * 60 * 1000);
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '127.0.0.1');
  });
}

async function pickServerPort() {
  if (await isPortAvailable(3000)) return 3000;
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3001;
      srv.close(() => resolve(port));
    });
  });
}

function waitForHealth(port, timeoutMs = 15000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const probe = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else {
          retry();
        }
      });
      req.on('error', retry);
      req.setTimeout(1500, () => {
        req.destroy();
        retry();
      });
    };

    const retry = () => {
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error('Lokaler AbdruckAtelier-Dienst konnte nicht rechtzeitig gestartet werden.'));
        return;
      }
      setTimeout(probe, 180);
    };

    probe();
  });
}

function startEmbeddedServer(port) {
  const serverScript = path.join(__dirname, 'server-bundle.cjs');
  const staticDir = path.join(__dirname, 'dist-buero');
  const dataDir = path.join(app.getPath('userData'), 'data');

  const child = spawn(process.execPath, [serverScript, '--prod'], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(port),
      HOST: '127.0.0.1',
      STATIC_DIR: staticDir,
      DATA_DIR: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  child.stdout?.on('data', (chunk) => {
    process.stdout.write(`[server] ${chunk}`);
  });
  child.stderr?.on('data', (chunk) => {
    process.stderr.write(`[server] ${chunk}`);
  });

  return child;
}

function isAuthPopupUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === 'accounts.google.com' ||
      host === 'accounts.youtube.com' ||
      host.endsWith('.google.com') ||
      host.endsWith('.gstatic.com') ||
      host.endsWith('.firebaseapp.com') ||
      host.endsWith('.web.app') ||
      host.endsWith('.googleapis.com')
    );
  } catch {
    return false;
  }
}

function getCleanChromeUserAgent() {
  const raw = app.userAgentFallback || '';
  return raw
    .replace(/\s+Electron\/[^\s]+/gi, '')
    .replace(/\s+abdruckatelier-buero\/[^\s]+/gi, '')
    .trim();
}

function createMainWindow(port) {
  const iconPath = path.join(__dirname, 'icon.png');
  const preloadPath = path.join(__dirname, 'preload.cjs');
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'AbdruckAtelier – Büro-App',
    icon: iconPath,
    backgroundColor: '#F7F5F0',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.session.clearCache().catch(() => {});

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAuthPopupUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(`http://localhost:${port}/buero`);
}

function stopEmbeddedServer() {
  if (updateCheckInterval) {
    clearInterval(updateCheckInterval);
    updateCheckInterval = null;
  }
  if (serverProcess && !serverProcess.killed) {
    try {
      serverProcess.kill();
    } catch {
      // ignore cleanup error
    }
  }
  serverProcess = null;
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const cleanUa = getCleanChromeUserAgent();
      if (cleanUa) {
        app.userAgentFallback = cleanUa;
      }
      registerUpdaterIpc();
      const port = await pickServerPort();
      embeddedServerPort = port;
      serverProcess = startEmbeddedServer(port);
      await waitForHealth(port);
      createMainWindow(port);
      scheduleBackgroundUpdateChecks();
    } catch (err) {
      dialog.showErrorBox(
        'AbdruckAtelier konnte nicht gestartet werden',
        err instanceof Error ? err.message : String(err),
      );
      stopEmbeddedServer();
      app.quit();
    }
  });

  app.on('before-quit', () => {
    stopEmbeddedServer();
  });

  app.on('window-all-closed', () => {
    stopEmbeddedServer();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}

import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import { resolveCurrentRepoVersion } from './resolve-app-version.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'desktop-build');

const buildNumber = Number.parseInt(
  process.env.VITE_APP_BUILD_NUMBER || process.env.GITHUB_RUN_NUMBER || '0',
  10,
) || 0;
const appVersion = (process.env.VITE_APP_VERSION || '').trim() || resolveCurrentRepoVersion();
const commitSha = (process.env.VITE_APP_COMMIT_SHA || process.env.GITHUB_SHA || '').trim().slice(0, 40);
const updateRepo = (process.env.VITE_UPDATE_REPO || process.env.GITHUB_REPOSITORY || '').trim();
const builtAt = (process.env.VITE_APP_BUILD_DATE || new Date().toISOString()).trim();

// 1. Build office web bundle (dist-buero) with embedded build & auto-update metadata
console.log(`1/4 Baue Büro-Oberfläche (dist-buero) Version ${appVersion} (Build #${buildNumber})...`);
execSync('npm run build:buero', {
  cwd: rootDir,
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_APP_VERSION: appVersion,
    VITE_APP_BUILD_NUMBER: String(buildNumber),
    VITE_APP_COMMIT_SHA: commitSha,
    VITE_APP_BUILD_DATE: builtAt,
    VITE_UPDATE_REPO: updateRepo,
  },
});

// 2. Prepare clean desktop-build staging folder
console.log('2/4 Bereite Desktop-Paket vor...');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 3. Bundle server.ts into a standalone CommonJS script (zero runtime node_modules required!)
console.log('3/4 Bündle lokalen Büro-Server (server-bundle.cjs)...');
await esbuild({
  entryPoints: [path.join(rootDir, 'server.ts')],
  outfile: path.join(outDir, 'server-bundle.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  external: ['vite'],
  logLevel: 'info',
});

// 4. Copy Electron shell, preload, build metadata, built office frontend, icon, and minimal package.json
console.log('4/4 Kopiere Electron-Dateien & Frontend...');
fs.copyFileSync(path.join(rootDir, 'electron', 'main.cjs'), path.join(outDir, 'main.cjs'));
fs.copyFileSync(path.join(rootDir, 'electron', 'preload.cjs'), path.join(outDir, 'preload.cjs'));
fs.copyFileSync(
  path.join(rootDir, 'public', 'pwa-512x512.png'),
  path.join(outDir, 'icon.png'),
);
fs.cpSync(path.join(rootDir, 'dist-buero'), path.join(outDir, 'dist-buero'), {
  recursive: true,
});
const serverAssetsSrc = path.join(rootDir, 'server', 'assets');
if (fs.existsSync(serverAssetsSrc)) {
  fs.cpSync(serverAssetsSrc, path.join(outDir, 'server', 'assets'), {
    recursive: true,
  });
}

const buildInfo = {
  channel: 'buero',
  version: appVersion,
  buildNumber,
  commitSha,
  builtAt,
  repo: updateRepo,
};
fs.writeFileSync(
  path.join(outDir, 'build-info.json'),
  `${JSON.stringify(buildInfo, null, 2)}\n`,
  'utf8',
);

const desktopPkg = {
  name: 'abdruckatelier-buero',
  version: appVersion,
  description: 'AbdruckAtelier – Desktop-Büro-Software für Fingerabdrücke',
  author: 'AbdruckAtelier',
  main: 'main.cjs',
  private: true,
};
fs.writeFileSync(
  path.join(outDir, 'package.json'),
  `${JSON.stringify(desktopPkg, null, 2)}\n`,
  'utf8',
);

console.log(`Fertig: Desktop-Staging liegt bereit unter ${outDir} (Repo: ${updateRepo || 'lokal'})`);

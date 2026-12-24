import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.join(rootDir, 'desktop-build');

// 1. Build office web bundle (dist-buero)
console.log('1/4 Baue Büro-Oberfläche (dist-buero)...');
execSync('npm run build:buero', { cwd: rootDir, stdio: 'inherit' });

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

// 4. Copy Electron shell, built office frontend, icon, and minimal package.json
console.log('4/4 Kopiere Electron-Dateien & Frontend...');
fs.copyFileSync(path.join(rootDir, 'electron', 'main.cjs'), path.join(outDir, 'main.cjs'));
fs.copyFileSync(
  path.join(rootDir, 'public', 'pwa-512x512.png'),
  path.join(outDir, 'icon.png'),
);
fs.cpSync(path.join(rootDir, 'dist-buero'), path.join(outDir, 'dist-buero'), {
  recursive: true,
});

const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const desktopPkg = {
  name: 'abdruckatelier-buero',
  version: rootPkg.version && rootPkg.version !== '0.0.0' ? rootPkg.version : '1.0.0',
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

console.log(`Fertig: Desktop-Staging liegt bereit unter ${outDir}`);

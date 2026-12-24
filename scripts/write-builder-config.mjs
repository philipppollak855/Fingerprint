import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const baseConfigPath = path.join(rootDir, 'electron', 'electron-builder.json');
const electronPkgPath = path.join(rootDir, 'node_modules', 'electron', 'package.json');
const outConfigPath = path.join(rootDir, 'electron-builder-ci.json');
const releaseDir = path.join(rootDir, 'release-exe');

const cfg = JSON.parse(fs.readFileSync(baseConfigPath, 'utf8'));
const electronPkg = JSON.parse(fs.readFileSync(electronPkgPath, 'utf8'));

cfg.electronVersion = electronPkg.version;
cfg.directories = {
  ...(cfg.directories || {}),
  output: releaseDir,
};

fs.writeFileSync(outConfigPath, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
console.log(`electron-builder Konfiguration erstellt: Electron ${cfg.electronVersion} -> ${releaseDir}`);

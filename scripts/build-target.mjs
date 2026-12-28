import { build } from 'vite';
import { resolveCurrentRepoVersion } from './resolve-app-version.mjs';

const target = (process.argv[2] || '').trim().toLowerCase();
if (target !== 'buero' && target !== 'mobil') {
  console.error('Bitte Ziel angeben: "buero" oder "mobil"');
  process.exit(1);
}

process.env.VITE_APP_TARGET = target;
if (!process.env.VITE_APP_VERSION) {
  process.env.VITE_APP_VERSION = resolveCurrentRepoVersion();
}

await build({
  build: {
    outDir: `dist-${target}`,
    emptyOutDir: true,
  },
});

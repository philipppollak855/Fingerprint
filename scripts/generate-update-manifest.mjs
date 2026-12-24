import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [channelArg, binaryPathArg, outDirArg] = process.argv.slice(2);
const channel = (channelArg || '').trim().toLowerCase();

if (channel !== 'buero' && channel !== 'mobil') {
  console.error('Verwendung: node scripts/generate-update-manifest.mjs <buero|mobil> <binaryPath> <outDir>');
  process.exit(1);
}

const binaryPath = path.resolve(binaryPathArg || '');
const outDir = path.resolve(outDirArg || path.dirname(binaryPath));

if (!fs.existsSync(binaryPath)) {
  console.error(`Fehler: Datei nicht gefunden: ${binaryPath}`);
  process.exit(1);
}

const stat = fs.statSync(binaryPath);
const hash = crypto.createHash('sha256').update(fs.readFileSync(binaryPath)).digest('hex');

const buildNumber = Number.parseInt(process.env.GITHUB_RUN_NUMBER || '1', 10) || 1;
const version = (process.env.APP_VERSION || '').trim() || `1.0.${buildNumber}`;
const commitSha = (process.env.GITHUB_SHA || '').trim();
const repo = (process.env.GITHUB_REPOSITORY || '').trim();
const publishedAt = new Date().toISOString();
const tag = channel === 'buero' ? 'buero-latest' : 'mobil-latest';
const assetName = path.basename(binaryPath);

const downloadUrl = repo
  ? `https://github.com/${repo}/releases/download/${tag}/${assetName}`
  : '';
const releaseUrl = repo ? `https://github.com/${repo}/releases/tag/${tag}` : '';

const manifest = {
  channel,
  version,
  buildNumber,
  commitSha,
  publishedAt,
  assetName,
  downloadUrl,
  releaseUrl,
  sha256: hash,
  sizeBytes: stat.size,
  notes:
    channel === 'buero'
      ? `Automatischer Büro-Build #${buildNumber} (AbdruckAtelier Windows-Installer).`
      : `Automatischer Außenteam-Build #${buildNumber} (AbdruckMobil Android-APK).`,
};

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'update-manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);

const embeddedMeta = JSON.stringify({
  version,
  buildNumber,
  commitSha: commitSha.slice(0, 12),
  publishedAt,
  sha256: hash,
  notes: manifest.notes,
});

const releaseBody =
  channel === 'buero'
    ? [
        `Automatisch gebauter Windows-Installer (**AbdruckAtelier** – Version \`v${version}\`, Build #${buildNumber}).`,
        '',
        '**Installation / Update auf Windows-Büro-PCs (Windows 10 / 11):**',
        '- Bereits installierte Versionen prüfen automatisch beim Start auf dieses Update und starten den Installer per Klick.',
        '- Für eine Erstinstallation einfach `AbdruckAtelier-Buero-Setup.exe` unten herunterladen und per Doppelklick starten.',
        '',
        `<!-- abdruck-update-meta:${embeddedMeta} -->`,
      ].join('\n')
    : [
        `Automatisch gebaute Android-App (**AbdruckMobil** – Version \`v${version}\`, Build #${buildNumber}).`,
        '',
        '**Installation / Update auf Android-Smartphones:**',
        '- Bereits installierte Versionen suchen automatisch nach Updates und öffnen den Android-Installer direkt aus der App.',
        '- Für eine Erstinstallation einfach `AbdruckMobil-Android.apk` unten herunterladen und auf dem Smartphone öffnen.',
        '',
        `<!-- abdruck-update-meta:${embeddedMeta} -->`,
      ].join('\n');

fs.writeFileSync(path.join(outDir, 'release-body.md'), `${releaseBody}\n`, 'utf8');
console.log(
  `Update-Manifest erstellt: ${path.join(outDir, 'update-manifest.json')} (v${version}, Build #${buildNumber}, SHA-256 ${hash.slice(0, 12)}…)`,
);

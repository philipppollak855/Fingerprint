import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatFriendlyVersion, resolveCurrentRepoVersion } from './resolve-app-version.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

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

function formatGermanDate(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || '').trim());
  if (!match) return String(isoDate || '').trim();
  return `${match[3]}.${match[2]}.${match[1]}`;
}

function loadChangelogEntries() {
  const changelogPath = path.join(rootDir, 'src', 'data', 'changelog.json');
  if (!fs.existsSync(changelogPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(changelogPath, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === 'object' && typeof item.version === 'string')
      .map((item) => ({
        version: String(item.version).trim(),
        date: String(item.date || '').trim(),
        title: String(item.title || '').trim(),
        summary: String(item.summary || '').trim(),
        highlights: Array.isArray(item.highlights)
          ? item.highlights.map((h) => String(h || '').trim()).filter(Boolean)
          : [],
      }));
  } catch {
    return [];
  }
}

function buildVersionLogMarkdown(entries) {
  const lines = [
    '# Versionsverlauf – AbdruckAtelier & AbdruckMobil',
    '',
    'Hier finden Sie alle Neuerungen und Verbesserungen jeder Version verständlich und ohne Fachbegriffe zusammengefasst.',
    '',
  ];
  for (const entry of entries) {
    const label = formatFriendlyVersion(entry.version);
    const datePart = entry.date ? ` (${formatGermanDate(entry.date)})` : '';
    const titlePart = entry.title ? ` – ${entry.title}` : '';
    lines.push(`## Version ${label}${datePart}${titlePart}`);
    lines.push('');
    if (entry.summary) {
      lines.push(entry.summary);
      lines.push('');
    }
    for (const h of entry.highlights) {
      lines.push(`- ${h}`);
    }
    lines.push('');
  }
  return `${lines.join('\n').trim()}\n`;
}

const stat = fs.statSync(binaryPath);
const hash = crypto.createHash('sha256').update(fs.readFileSync(binaryPath)).digest('hex');

const buildNumber = Number.parseInt(process.env.GITHUB_RUN_NUMBER || '1', 10) || 1;
const version = (process.env.APP_VERSION || '').trim() || resolveCurrentRepoVersion();
const friendlyVersion = formatFriendlyVersion(version);
const commitSha = (process.env.GITHUB_SHA || '').trim();
const repo = (process.env.GITHUB_REPOSITORY || '').trim();
const publishedAt = new Date().toISOString();
const publishedDate = publishedAt.slice(0, 10);
const tag = channel === 'buero' ? 'buero-latest' : 'mobil-latest';
const assetName = path.basename(binaryPath);

// Resolve plain-language release notes from src/data/changelog.json (zero tech jargon!)
const changelogEntries = loadChangelogEntries();
const exactEntry = changelogEntries.find((e) => e.version === version);
const activeEntry = exactEntry || {
  version,
  date: publishedDate,
  title: `Aktualisierung auf Version ${friendlyVersion}`,
  summary:
    changelogEntries[0]?.summary ||
    'Diese Aktualisierung bringt Verbesserungen für eine noch ruhigere und zuverlässigere Bedienung im Alltag.',
  highlights:
    changelogEntries[0]?.highlights?.length > 0
      ? changelogEntries[0].highlights
      : ['Allgemeine Verbesserungen bei Bedienung, Darstellung und Zuverlässigkeit.'],
};

const fullChangelogForManifest = exactEntry
  ? changelogEntries.slice(0, 20)
  : [activeEntry, ...changelogEntries].slice(0, 20);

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
  title: activeEntry.title,
  notes: activeEntry.summary,
  highlights: activeEntry.highlights,
  changelog: fullChangelogForManifest,
};

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'update-manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);

// Always generate a readable plain-language Versionsverlauf file alongside every release
const versionLogMd = buildVersionLogMarkdown(fullChangelogForManifest);
fs.writeFileSync(path.join(outDir, 'versionsverlauf.md'), versionLogMd, 'utf8');

const embeddedMeta = JSON.stringify({
  version,
  buildNumber,
  commitSha: commitSha.slice(0, 12),
  publishedAt,
  sha256: hash,
  title: activeEntry.title,
  notes: activeEntry.summary,
  highlights: activeEntry.highlights,
});

const highlightBullets = activeEntry.highlights.map((h) => `- ${h}`);

const releaseBody =
  channel === 'buero'
    ? [
        `## AbdruckAtelier Büro – Version ${friendlyVersion}`,
        '',
        activeEntry.summary,
        '',
        '### Was ist neu?',
        ...highlightBullets,
        '',
        '**So erhalten Sie das Update auf Ihrem Büro-PC:**',
        '- Wenn AbdruckAtelier bereits installiert ist, meldet sich das Programm automatisch und führt die Aktualisierung mit einem Klick durch.',
        '- Für eine neue Installation einfach `AbdruckAtelier-Buero-Setup.exe` herunterladen und per Doppelklick starten.',
        '',
        `<!-- abdruck-update-meta:${embeddedMeta} -->`,
      ].join('\n')
    : [
        `## AbdruckMobil Außenteam – Version ${friendlyVersion}`,
        '',
        activeEntry.summary,
        '',
        '### Was ist neu?',
        ...highlightBullets,
        '',
        '**So erhalten Sie das Update auf Ihrem Smartphone:**',
        '- Wenn AbdruckMobil bereits installiert ist, weist die App automatisch auf das Update hin und startet die Installation direkt aus der App.',
        '- Für eine neue Installation einfach `AbdruckMobil-Android.apk` herunterladen und auf dem Smartphone antippen.',
        '',
        `<!-- abdruck-update-meta:${embeddedMeta} -->`,
      ].join('\n');

fs.writeFileSync(path.join(outDir, 'release-body.md'), `${releaseBody}\n`, 'utf8');
console.log(
  `Update-Manifest & Versionsverlauf erstellt: Version ${friendlyVersion} (${version}, SHA-256 ${hash.slice(0, 12)}…)`,
);

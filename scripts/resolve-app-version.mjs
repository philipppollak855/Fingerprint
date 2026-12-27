import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

/**
 * Computes a clean semver starting at `baseVersion` (e.g. `1.0.0` from package.json):
 * - If a git tag `vX.Y.Z` or `vX.Y` is provided, uses that exact version.
 * - Otherwise adds `commitsSinceBase` to the patch number so the commit that sets
 *   `"version": "1.0.0"` builds as `1.0.0`, the next commit as `1.0.1`, etc.
 */
export function resolveVersionFromBase(baseVersion, commitsSinceBase = 0, tagRef = '') {
  const cleanTag = String(tagRef || '').trim().replace(/^refs\/tags\//i, '').replace(/^v/i, '');
  if (/^\d+\.\d+(?:\.\d+)?$/.test(cleanTag)) {
    const parts = cleanTag.split('.').map((n) => Number.parseInt(n, 10) || 0);
    return `${parts[0]}.${parts[1]}.${parts[2] ?? 0}`;
  }

  const baseParts = String(baseVersion || '1.0.0')
    .trim()
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const major = Math.max(1, baseParts[0] || 1);
  const minor = Math.max(0, baseParts[1] || 0);
  const basePatch = Math.max(0, baseParts[2] || 0);
  const offset = Number.isFinite(commitsSinceBase) && commitsSinceBase > 0 ? Math.floor(commitsSinceBase) : 0;

  return `${major}.${minor}.${basePatch + offset}`;
}

export function formatFriendlyVersion(version) {
  const clean = String(version || '1.0.0').trim().replace(/^v/i, '');
  const parts = clean.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
    if (parts[2] === 0) return `${parts[0]}.${parts[1]}`;
    return `${parts[0]}.${parts[1]}.${parts[2]}`;
  }
  return clean || '1.0';
}

export function resolveCurrentRepoVersion() {
  const pkgPath = path.join(rootDir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const baseVersion = String(pkg.version || '1.0.0').trim();

  const refType = (process.env.GITHUB_REF_TYPE || '').trim().toLowerCase();
  const refName = (process.env.GITHUB_REF_NAME || '').trim();
  if (refType === 'tag' && /^v?\d+\.\d+/i.test(refName)) {
    return resolveVersionFromBase(baseVersion, 0, refName);
  }

  let commitsSinceBase = 0;
  try {
    const anchorHash = execFileSync(
      'git',
      ['log', '-n', '1', '--format=%H', '-S', `"version": "${baseVersion}"`, '--', 'package.json'],
      { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();

    if (anchorHash) {
      const countRaw = execFileSync(
        'git',
        ['rev-list', '--count', `${anchorHash}..HEAD`],
        { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      const parsed = Number.parseInt(countRaw, 10);
      if (Number.isFinite(parsed) && parsed >= 0) {
        commitsSinceBase = parsed;
      }
    }
  } catch {
    // Non-git environment or shallow clone without history: stay at baseVersion (1.0.0)
  }

  return resolveVersionFromBase(baseVersion, commitsSinceBase, '');
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isCli) {
  const version = resolveCurrentRepoVersion();
  const friendly = formatFriendlyVersion(version);
  if (process.argv.includes('--github-env') && process.env.GITHUB_ENV) {
    fs.appendFileSync(
      process.env.GITHUB_ENV,
      `APP_VERSION=${version}\nAPP_FRIENDLY_VERSION=${friendly}\n`,
      'utf8',
    );
  }
  console.log(version);
}

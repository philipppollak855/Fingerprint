import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareSemver,
  formatBuildLabel,
  formatChangelogDate,
  formatUserVersion,
  getGitHubReleaseApiUrl,
  getManifestDownloadUrl,
  isNewerUpdate,
  makeVersionKey,
  mergeChangelogEntries,
  normalizeRepoSlug,
  parseChangelogEntries,
  parseGitHubReleaseResponse,
  parseUpdateManifest,
  readBuildInfoFromEnv,
  shouldThrottleAutoCheck,
  type LocalBuildInfo,
  type RemoteUpdateInfo,
} from './appUpdater';
import {
  formatFriendlyVersion,
  resolveVersionFromBase,
} from '../../scripts/resolve-app-version.mjs';

const baseLocalBuero: LocalBuildInfo = {
  channel: 'buero',
  version: '1.0.10',
  buildNumber: 10,
  commitSha: 'aaaa111',
  builtAt: '2026-12-23T10:00:00Z',
  repo: 'owner/Fingerprint',
  runtime: 'electron',
};

const baseRemoteBuero: RemoteUpdateInfo = {
  channel: 'buero',
  version: '1.0.11',
  buildNumber: 11,
  commitSha: 'bbbb222',
  publishedAt: '2026-12-23T12:00:00Z',
  downloadUrl: 'https://github.com/owner/Fingerprint/releases/download/buero-latest/AbdruckAtelier-Buero-Setup.exe',
  assetName: 'AbdruckAtelier-Buero-Setup.exe',
};

test('compareSemver orders major, minor, and patch versions accurately', () => {
  assert.equal(compareSemver('1.0.11', '1.0.10'), 1);
  assert.equal(compareSemver('v1.2.0', '1.1.99'), 1);
  assert.equal(compareSemver('1.0.10', '1.0.10'), 0);
  assert.equal(compareSemver('1.0.9', '1.0.10'), -1);
});

test('isNewerUpdate detects newer buildNumber, semver, and commitSha safely', () => {
  assert.equal(isNewerUpdate(baseLocalBuero, baseRemoteBuero), true);

  // Same buildNumber and same commit -> not newer
  assert.equal(
    isNewerUpdate(baseLocalBuero, {
      ...baseRemoteBuero,
      version: '1.0.10',
      buildNumber: 10,
      commitSha: 'aaaa111',
    }),
    false,
  );

  // Older buildNumber -> never downgrade
  assert.equal(
    isNewerUpdate(baseLocalBuero, {
      ...baseRemoteBuero,
      version: '1.0.9',
      buildNumber: 9,
      commitSha: 'cccc333',
    }),
    false,
  );

  // Wrong channel -> ignored
  assert.equal(
    isNewerUpdate(baseLocalBuero, {
      ...baseRemoteBuero,
      channel: 'mobil',
      buildNumber: 99,
    }),
    false,
  );

  // Different commit on same buildNumber (e.g. re-run or manual release) -> update available
  assert.equal(
    isNewerUpdate(baseLocalBuero, {
      ...baseRemoteBuero,
      version: '1.0.10',
      buildNumber: 10,
      commitSha: 'dddd444',
    }),
    true,
  );
});

test('parseUpdateManifest validates HTTPS download URL, sha256, and plain-language highlights/changelog', () => {
  const valid = parseUpdateManifest(
    {
      channel: 'mobil',
      version: '1.0.0',
      buildNumber: 15,
      commitSha: '1234567',
      publishedAt: '2026-12-27T20:00:00Z',
      downloadUrl: 'https://github.com/owner/Fingerprint/releases/download/mobil-latest/AbdruckMobil-Android.apk',
      assetName: 'AbdruckMobil-Android.apk',
      sha256: 'a'.repeat(64),
      sizeBytes: 12345678,
      title: 'Startausgabe 1.0',
      notes: 'Neue ruhige Startseite und eigene Teamverwaltung.',
      highlights: ['Neue Startseite ohne Scrollen', 'Beitritt per Team-ID'],
      changelog: [
        {
          version: '1.0.0',
          date: '2026-12-27',
          title: 'Startausgabe 1.0',
          summary: 'Erste Vollversion',
          highlights: ['Neue Startseite ohne Scrollen'],
        },
      ],
    },
    'mobil',
  );
  assert.ok(valid);
  assert.equal(valid.buildNumber, 15);
  assert.equal(valid.sha256, 'a'.repeat(64));
  assert.equal(valid.sizeBytes, 12345678);
  assert.equal(valid.title, 'Startausgabe 1.0');
  assert.deepEqual(valid.highlights, ['Neue Startseite ohne Scrollen', 'Beitritt per Team-ID']);
  assert.equal(valid.changelog?.length, 1);

  // Rejects non-HTTPS download URLs
  const insecure = parseUpdateManifest(
    {
      channel: 'buero',
      buildNumber: 20,
      downloadUrl: 'http://evil.example.com/setup.exe',
    },
    'buero',
  );
  assert.equal(insecure, null);
});

test('parseGitHubReleaseResponse extracts embedded metadata, highlights, and channel-specific asset', () => {
  const apiPayload = {
    tag_name: 'mobil-latest',
    name: 'AbdruckMobil Außenteam – Version 1.0',
    html_url: 'https://github.com/owner/Fingerprint/releases/tag/mobil-latest',
    published_at: '2026-12-27T22:00:00Z',
    body: [
      '## Was ist neu in Version 1.0?',
      `<!-- abdruck-update-meta:{"version":"1.0.0","buildNumber":18,"commitSha":"ef99001","sha256":"${'b'.repeat(64)}","title":"Startausgabe 1.0","notes":"Kamera-Update","highlights":["Ruhigere Auslösung"]} -->`,
    ].join('\n'),
    assets: [
      {
        name: 'update-manifest.json',
        browser_download_url: 'https://github.com/owner/Fingerprint/releases/download/mobil-latest/update-manifest.json',
        size: 320,
      },
      {
        name: 'AbdruckMobil-Android.apk',
        browser_download_url: 'https://github.com/owner/Fingerprint/releases/download/mobil-latest/AbdruckMobil-Android.apk',
        size: 8450000,
      },
    ],
  };

  const parsed = parseGitHubReleaseResponse(apiPayload, 'mobil');
  assert.ok(parsed);
  assert.equal(parsed.version, '1.0.0');
  assert.equal(parsed.buildNumber, 18);
  assert.equal(parsed.commitSha, 'ef99001');
  assert.equal(parsed.sha256, 'b'.repeat(64));
  assert.equal(parsed.assetName, 'AbdruckMobil-Android.apk');
  assert.equal(parsed.title, 'Startausgabe 1.0');
  assert.equal(parsed.notes, 'Kamera-Update');
  assert.deepEqual(parsed.highlights, ['Ruhigere Auslösung']);

  // Calling with 'buero' on a mobil release (no .exe asset) returns null cleanly
  assert.equal(parseGitHubReleaseResponse(apiPayload, 'buero'), null);
});

test('repo normalization, URL builders, friendly version formatting, and changelog merging work cleanly', () => {
  assert.equal(normalizeRepoSlug('https://github.com/my-org/Fingerprint.git'), 'my-org/Fingerprint');
  assert.equal(normalizeRepoSlug('bad slug/with spaces'), '');
  assert.equal(
    getManifestDownloadUrl('my-org/Fingerprint', 'buero'),
    'https://github.com/my-org/Fingerprint/releases/download/buero-latest/update-manifest.json',
  );
  assert.equal(
    getGitHubReleaseApiUrl('my-org/Fingerprint', 'mobil'),
    'https://api.github.com/repos/my-org/Fingerprint/releases/tags/mobil-latest',
  );
  assert.equal(formatBuildLabel({ version: '1.0.12', buildNumber: 12 }), 'v1.0.12 (Build #12)');
  assert.equal(formatUserVersion('1.0.0'), 'Version 1.0');
  assert.equal(formatUserVersion('1.0.1'), 'Version 1.0.1');
  assert.equal(formatUserVersion('v1.2.0'), 'Version 1.2');
  assert.equal(formatChangelogDate('2026-12-27'), '27.12.2026');
  assert.equal(makeVersionKey(baseRemoteBuero), 'buero:11:bbbb222');

  assert.equal(resolveVersionFromBase('1.0.0', 0), '1.0.0');
  assert.equal(resolveVersionFromBase('1.0.0', 3), '1.0.3');
  assert.equal(formatFriendlyVersion('1.0.0'), '1.0');
  assert.equal(formatFriendlyVersion('1.0.3'), '1.0.3');

  const merged = mergeChangelogEntries(
    [
      {
        version: '1.0.0',
        date: '2026-12-27',
        title: 'Startausgabe 1.0',
        summary: 'Basis',
        highlights: ['Punkt A'],
      },
    ],
    [
      {
        version: '1.0.1',
        date: '2027-01-05',
        title: 'Feinschliff',
        summary: 'Verbesserungen',
        highlights: ['Punkt B'],
      },
    ],
  );
  assert.deepEqual(
    merged.map((e) => e.version),
    ['1.0.1', '1.0.0'],
  );

  assert.equal(shouldThrottleAutoCheck(0, 1000), false);
  assert.equal(shouldThrottleAutoCheck(1000, 1000 + 5 * 60 * 1000), true);
  assert.equal(shouldThrottleAutoCheck(1000, 1000 + 20 * 60 * 1000), false);
});

test('package.json starts at version 1.0+ and has a matching plain-language changelog entry', () => {
  const rootDir = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
    version?: string;
  };
  assert.ok(pkg.version, 'package.json must declare a version');
  assert.ok(
    compareSemver(pkg.version, '1.0.0') >= 0,
    `Expected version >= 1.0.0, got ${pkg.version}`,
  );

  const rawChangelog = JSON.parse(
    fs.readFileSync(path.join(rootDir, 'src/releaseNotes.json'), 'utf8'),
  );
  const entries = parseChangelogEntries(rawChangelog);
  const currentEntry = entries.find((e) => e.version === pkg.version);
  assert.ok(
    currentEntry,
    `src/releaseNotes.json must contain a plain-language entry for version ${pkg.version}`,
  );
  assert.ok(currentEntry.title.length >= 4);
  assert.ok(currentEntry.summary.length >= 12);
  assert.ok(currentEntry.highlights.length >= 1);

  // Every released version must have a plain-language entry in releaseNotes.json
  for (const requiredVersion of ['1.2.0', '1.1.0', '1.0.2', '1.0.1', '1.0.0']) {
    const found = entries.find((e) => e.version === requiredVersion);
    assert.ok(found, `Missing changelog entry for version ${requiredVersion}`);
    assert.ok(found.highlights.length >= 1);
  }

  // Fallback build info without VITE_APP_VERSION must match package.json version
  assert.equal(readBuildInfoFromEnv('buero').version, pkg.version);
  assert.equal(readBuildInfoFromEnv('mobil').version, pkg.version);
});


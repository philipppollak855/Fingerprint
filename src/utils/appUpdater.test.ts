import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareSemver,
  formatBuildLabel,
  getGitHubReleaseApiUrl,
  getManifestDownloadUrl,
  isNewerUpdate,
  makeVersionKey,
  normalizeRepoSlug,
  parseGitHubReleaseResponse,
  parseUpdateManifest,
  shouldThrottleAutoCheck,
  type LocalBuildInfo,
  type RemoteUpdateInfo,
} from './appUpdater';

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

test('parseUpdateManifest validates HTTPS download URL and optional sha256', () => {
  const valid = parseUpdateManifest(
    {
      channel: 'mobil',
      version: '1.0.15',
      buildNumber: 15,
      commitSha: '1234567',
      publishedAt: '2026-12-23T20:00:00Z',
      downloadUrl: 'https://github.com/owner/Fingerprint/releases/download/mobil-latest/AbdruckMobil-Android.apk',
      assetName: 'AbdruckMobil-Android.apk',
      sha256: 'a'.repeat(64),
      sizeBytes: 12345678,
    },
    'mobil',
  );
  assert.ok(valid);
  assert.equal(valid.buildNumber, 15);
  assert.equal(valid.sha256, 'a'.repeat(64));
  assert.equal(valid.sizeBytes, 12345678);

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

test('parseGitHubReleaseResponse extracts embedded metadata and channel-specific asset', () => {
  const apiPayload = {
    tag_name: 'mobil-latest',
    name: 'AbdruckMobil Android APK – v1.0.18 (Build #18)',
    html_url: 'https://github.com/owner/Fingerprint/releases/tag/mobil-latest',
    published_at: '2026-12-23T22:00:00Z',
    body: [
      'Automatisch gebaute Android-App.',
      `<!-- abdruck-update-meta:{"version":"1.0.18","buildNumber":18,"commitSha":"ef99001","sha256":"${'b'.repeat(64)}","notes":"Kamera-Update"} -->`,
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
  assert.equal(parsed.version, '1.0.18');
  assert.equal(parsed.buildNumber, 18);
  assert.equal(parsed.commitSha, 'ef99001');
  assert.equal(parsed.sha256, 'b'.repeat(64));
  assert.equal(parsed.assetName, 'AbdruckMobil-Android.apk');
  assert.equal(parsed.notes, 'Kamera-Update');

  // Calling with 'buero' on a mobil release (no .exe asset) returns null cleanly
  assert.equal(parseGitHubReleaseResponse(apiPayload, 'buero'), null);
});

test('repo normalization, URL builders, version keys, and cooldown throttling work cleanly', () => {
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
  assert.equal(makeVersionKey(baseRemoteBuero), 'buero:11:bbbb222');

  assert.equal(shouldThrottleAutoCheck(0, 1000), false);
  assert.equal(shouldThrottleAutoCheck(1000, 1000 + 5 * 60 * 1000), true);
  assert.equal(shouldThrottleAutoCheck(1000, 1000 + 20 * 60 * 1000), false);
});

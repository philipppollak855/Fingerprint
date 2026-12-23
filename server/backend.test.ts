import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildAllowedOrigins,
  isBlockedSystemDrive,
  isOriginAllowed,
  resolveConfinedPath,
  verifyBearerToken,
} from './security';
import { createDiskStore } from './store';
import { writeCaseToLocalArchive } from './localFs';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('CORS allowlist allows Capacitor https://localhost & configured origins, blocks unknown origins', () => {
  const list = buildAllowedOrigins({
    appUrl: 'https://office.example.de',
    allowedOriginsEnv: 'https://vpn.example.de, http://192.168.1.10:3000',
  });

  assert.equal(isOriginAllowed('https://localhost', list), true);
  assert.equal(isOriginAllowed('capacitor://localhost', list), true);
  assert.equal(isOriginAllowed('https://office.example.de', list), true);
  assert.equal(isOriginAllowed('https://vpn.example.de', list), true);
  assert.equal(
    isOriginAllowed('https://demo-abc.trycloudflare.com', list, 'demo-abc.trycloudflare.com'),
    true,
  );
  assert.equal(
    isOriginAllowed('https://evil.example.com', list, 'demo-abc.trycloudflare.com'),
    false,
  );
  assert.equal(isOriginAllowed('https://evil.example.com', list), false);
});

test('Bearer token verification enforces strict timing-safe token when configured', () => {
  assert.equal(verifyBearerToken(undefined, '').ok, true);
  assert.equal(verifyBearerToken(undefined, 'geheim-123').ok, false);
  assert.equal(verifyBearerToken('Bearer falsch', 'geheim-123').ok, false);
  assert.equal(verifyBearerToken('Bearer geheim-123', 'geheim-123').ok, true);
});

test('System drive blocklist blocks C:\\ and POSIX system directories, allows removable/data paths', () => {
  assert.equal(isBlockedSystemDrive('C:\\'), true);
  assert.equal(isBlockedSystemDrive('c:'), true);
  assert.equal(isBlockedSystemDrive('C:\\Windows\\System32'), true);
  assert.equal(isBlockedSystemDrive('/'), true);
  assert.equal(isBlockedSystemDrive('/etc'), true);
  assert.equal(isBlockedSystemDrive('E:\\'), false);
  assert.equal(isBlockedSystemDrive('/Volumes/USB_STICK'), false);
});

test('resolveConfinedPath blocks directory traversal attempts', () => {
  const base = path.join(os.tmpdir(), 'abdruck-confine-test');
  const safe = resolveConfinedPath(base, '2026', 'Mustermann_Max');
  assert.ok(safe.startsWith(path.resolve(base) + path.sep));
  assert.throws(() => resolveConfinedPath(base, '..', '..', 'etc', 'passwd'));
});

test('DiskStore persists cases across reload and merges additional fingers onto existing caseId', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abdruck-store-'));
  try {
    const store1 = createDiskStore(tmpDir);
    const first = store1.upsertSyncedFieldCase({
      caseId: 'FA-2026-501',
      lastName: 'Mustermann',
      firstName: 'Max',
      captures: [
        {
          captureId: 'cap-1',
          fingerLabel: 'Daumen rechts',
          originalDataUrl: TINY_PNG_DATA_URL,
        },
      ],
    });
    assert.equal(first.totalCaptures, 1);
    assert.equal(first.addedCaptures, 1);

    // Simulate server restart by creating a brand-new DiskStore pointing to same folder
    const store2 = createDiskStore(tmpDir);
    // Append a second finger to the same caseId + re-send cap-1 (should deduplicate)
    const second = store2.upsertSyncedFieldCase({
      caseId: 'FA-2026-501',
      lastName: 'Mustermann',
      firstName: 'Max',
      captures: [
        {
          captureId: 'cap-1',
          fingerLabel: 'Daumen rechts',
          originalDataUrl: TINY_PNG_DATA_URL,
        },
        {
          captureId: 'cap-2',
          fingerLabel: 'Zeigefinger rechts',
          originalDataUrl: TINY_PNG_DATA_URL,
        },
      ],
    });
    assert.equal(second.totalCaptures, 2);
    assert.equal(second.addedCaptures, 1);

    const hydrated = store2.listHydratedFieldCases();
    assert.equal(hydrated.length, 1);
    assert.equal(hydrated[0].captures.length, 2);
    assert.ok(hydrated[0].captures[1].originalDataUrl.startsWith('data:image/png;base64,'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('writeCaseToLocalArchive writes 01_Original and 02_Fertig strictly inside archiveBaseDir', () => {
  const tmpArchive = fs.mkdtempSync(path.join(os.tmpdir(), 'abdruck-archive-'));
  try {
    const res = writeCaseToLocalArchive({
      archiveBaseDir: tmpArchive,
      segments: ['2026', 'Mustermann_Max_2026-12-23'],
      originalFiles: [{ filename: 'orig.png', dataUrl: TINY_PNG_DATA_URL }],
      finishedFiles: [{ filename: 'fertig.png', dataUrl: TINY_PNG_DATA_URL }],
    });
    assert.equal(res.fileCount, 2);
    assert.equal(fs.existsSync(path.join(res.archivePath, '01_Original', 'orig.png')), true);
    assert.equal(fs.existsSync(path.join(res.archivePath, '02_Fertig', 'fertig.png')), true);
  } finally {
    fs.rmSync(tmpArchive, { recursive: true, force: true });
  }
});

test('loadPersistentEnv falls back to ~/.abdruckatelier.env when project .env is absent and preserves priority', async () => {
  const { loadPersistentEnv } = await import('./envLoader');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abdruck-env-'));
  const fakeHome = path.join(tmpRoot, 'home');
  const fakeProject = path.join(tmpRoot, 'workspace', 'Fingerprint-main');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(fakeProject, { recursive: true });

  try {
    fs.writeFileSync(
      path.join(fakeHome, '.abdruckatelier.env'),
      'GEMINI_API_KEY=persistent-home-key\nSYNC_API_TOKEN=home-token\n',
    );

    const env1: Record<string, string | undefined> = { GEMINI_API_KEY: 'MY_GEMINI_API_KEY' };
    const r1 = loadPersistentEnv({ projectDir: fakeProject, homeDir: fakeHome, targetEnv: env1 });
    assert.equal(env1.GEMINI_API_KEY, 'persistent-home-key');
    assert.equal(env1.SYNC_API_TOKEN, 'home-token');
    assert.equal(r1.loadedFiles.length, 1);

    // Local project .env takes precedence over home fallback when present
    fs.writeFileSync(path.join(fakeProject, '.env'), 'GEMINI_API_KEY=local-override-key\n');
    const env2: Record<string, string | undefined> = {};
    loadPersistentEnv({ projectDir: fakeProject, homeDir: fakeHome, targetEnv: env2 });
    assert.equal(env2.GEMINI_API_KEY, 'local-override-key');
    assert.equal(env2.SYNC_API_TOKEN, 'home-token');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

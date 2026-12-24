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
import {
  detectRemovableDrives,
  ensureDirectoryExists,
  writeCaseToLocalArchive,
  writeHandoverToLocalUsb,
} from './localFs';
import {
  createDesktopAuthBridge,
  DESKTOP_AUTH_TTL_MS,
  isLoopbackAddress,
} from './desktopAuthBridge';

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
      caseId: 'case-1',
      caseNumber: 'FA-2026-001',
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

test('writeCaseToLocalArchive never merges or overwrites a different case or unmarked legacy folder on collision', () => {
  const tmpArchive = fs.mkdtempSync(path.join(os.tmpdir(), 'abdruck-archive-collision-'));
  try {
    // 1) Pre-existing unmarked legacy folder (e.g. manually created earlier)
    const legacyDir = path.join(tmpArchive, '2026', 'Gruber_Johann_2026-12-23');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'altes_dokument.txt'), 'wichtig');

    // 2) Case A requests the exact same folder -> MUST NOT touch legacy folder, creates _2
    const resA = writeCaseToLocalArchive({
      archiveBaseDir: tmpArchive,
      segments: ['2026', 'Gruber_Johann_2026-12-23'],
      caseId: 'case-A',
      caseNumber: 'FA-2026-001',
      originalFiles: [{ filename: 'a_orig.png', dataUrl: TINY_PNG_DATA_URL }],
      finishedFiles: [{ filename: 'a_fertig.png', dataUrl: TINY_PNG_DATA_URL }],
    });
    assert.equal(path.basename(resA.archivePath), 'Gruber_Johann_2026-12-23_2');
    assert.equal(fs.existsSync(path.join(legacyDir, 'altes_dokument.txt')), true);
    assert.equal(fs.existsSync(path.join(legacyDir, '01_Original')), false);

    // 3) Case B (different caseId, identical name & requested path) -> MUST NOT merge into Case A, creates _3
    const resB = writeCaseToLocalArchive({
      archiveBaseDir: tmpArchive,
      segments: ['2026', 'Gruber_Johann_2026-12-23'],
      caseId: 'case-B',
      caseNumber: 'FA-2026-001',
      originalFiles: [{ filename: 'b_orig.png', dataUrl: TINY_PNG_DATA_URL }],
      finishedFiles: [{ filename: 'b_fertig.png', dataUrl: TINY_PNG_DATA_URL }],
    });
    assert.equal(path.basename(resB.archivePath), 'Gruber_Johann_2026-12-23_3');
    assert.equal(fs.existsSync(path.join(resA.archivePath, '01_Original', 'a_orig.png')), true);
    assert.equal(fs.existsSync(path.join(resA.archivePath, '01_Original', 'b_orig.png')), false);
    assert.equal(fs.existsSync(path.join(resB.archivePath, '01_Original', 'b_orig.png')), true);

    // 4) Re-exporting the exact same Case A safely updates Case A's own folder (_2)
    const resA2 = writeCaseToLocalArchive({
      archiveBaseDir: tmpArchive,
      segments: ['2026', 'Gruber_Johann_2026-12-23'],
      caseId: 'case-A',
      caseNumber: 'FA-2026-001',
      originalFiles: [{ filename: 'a_orig.png', dataUrl: TINY_PNG_DATA_URL }],
      finishedFiles: [{ filename: 'a_fertig_v2.png', dataUrl: TINY_PNG_DATA_URL }],
    });
    assert.equal(resA2.archivePath, resA.archivePath);
    assert.equal(fs.existsSync(path.join(resA.archivePath, '02_Fertig', 'a_fertig_v2.png')), true);
  } finally {
    fs.rmSync(tmpArchive, { recursive: true, force: true });
  }
});

test('writeHandoverToLocalUsb copies files directly into USB root without creating a case subfolder or metadata', async () => {
  const tmpUsb = fs.mkdtempSync(path.join(os.tmpdir(), 'abdruck-usb-'));
  const prevEnv = process.env.LOCAL_USB_MOUNT_DIR;
  process.env.LOCAL_USB_MOUNT_DIR = tmpUsb;

  try {
    const drives = await detectRemovableDrives();
    const matched = drives.find((d) => path.resolve(d.mountPath) === path.resolve(tmpUsb));
    assert.ok(matched, 'Expected custom LOCAL_USB_MOUNT_DIR to be detected as removable drive');

    const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')}`;
    const first = await writeHandoverToLocalUsb({
      drivePath: tmpUsb,
      caseId: 'case-usb-1',
      caseNumber: 'FA-2026-001',
      files: [
        { filename: 'Gruber_Klassisch.jpg', dataUrl: TINY_PNG_DATA_URL },
        { filename: 'Gruber_Vektor_Gravur.svg', dataUrl: svgDataUrl },
      ],
    });

    assert.equal(first.fileCount, 2);
    assert.equal(path.resolve(first.folderPath), path.resolve(tmpUsb), 'Files must be placed directly in USB root');
    const rootEntries = fs.readdirSync(tmpUsb, { withFileTypes: true });
    assert.equal(
      rootEntries.some((e) => e.isDirectory()),
      false,
      'Customer USB must NOT contain a created case subfolder',
    );
    const rootNames = rootEntries.map((e) => e.name);
    assert.equal(rootNames.includes('.abdruck-fall.json'), false, 'Customer USB must NOT contain .abdruck-fall.json');
    assert.equal(rootNames.includes('Gruber_Klassisch.jpg'), true);
    assert.equal(rootNames.includes('Gruber_Vektor_Gravur.svg'), true);
  } finally {
    if (prevEnv === undefined) delete process.env.LOCAL_USB_MOUNT_DIR;
    else process.env.LOCAL_USB_MOUNT_DIR = prevEnv;
    fs.rmSync(tmpUsb, { recursive: true, force: true });
  }
});

test('ensureDirectoryExists skips mkdir on existing directories and rejects unreachable Windows drive roots cleanly instead of EPERM', () => {
  const existingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abdruck-ensure-'));
  try {
    // Existing directory succeeds cleanly without calling mkdir
    assert.doesNotThrow(() => ensureDirectoryExists(existingDir));

    // Nested non-existent subdirectory is created cleanly
    const nested = path.join(existingDir, 'sub', 'dir');
    ensureDirectoryExists(nested);
    assert.equal(fs.existsSync(nested), true);

    // Unreachable Windows drive root throws clean German error rather than Node EPERM mkdir 'G:\'
    assert.throws(
      () => ensureDirectoryExists('G:\\'),
      /nicht erreichbar/i,
    );
  } finally {
    fs.rmSync(existingDir, { recursive: true, force: true });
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

test('desktopAuthBridge enforces loopback-only, single-use credential handoff with secret verification and expiry', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.25'), false);
  assert.equal(isLoopbackAddress('8.8.8.8'), false);

  const bridge = createDesktopAuthBridge();
  const t0 = 1_000_000;
  const started = bridge.startSession(t0);

  // Pending while waiting for user in system browser
  assert.deepEqual(bridge.pollSession(started.sessionId, started.pollSecret, t0 + 500), {
    status: 'pending',
  });

  // Wrong pollSecret must never read session
  assert.deepEqual(bridge.pollSession(started.sessionId, 'wrong-secret', t0 + 500), {
    status: 'expired',
  });

  // Completing with OAuth tokens succeeds once and rejects replay
  const done = bridge.completeSession(
    started.sessionId,
    { idToken: 'fake-id-token', accessToken: 'fake-access-token' },
    t0 + 1000,
  );
  assert.equal(done.ok, true);
  assert.equal(
    bridge.completeSession(started.sessionId, { idToken: 'replay' }, t0 + 1100).ok,
    false,
  );

  // First poll consumes tokens; second poll returns expired (strict single-use)
  assert.deepEqual(bridge.pollSession(started.sessionId, started.pollSecret, t0 + 1200), {
    status: 'completed',
    idToken: 'fake-id-token',
    accessToken: 'fake-access-token',
  });
  assert.deepEqual(bridge.pollSession(started.sessionId, started.pollSecret, t0 + 1300), {
    status: 'expired',
  });

  // Expiry check
  const expiring = bridge.startSession(t0);
  assert.deepEqual(
    bridge.pollSession(expiring.sessionId, expiring.pollSecret, t0 + DESKTOP_AUTH_TTL_MS + 1),
    { status: 'expired' },
  );

  // Cancel check
  const cancelled = bridge.startSession(t0);
  bridge.failSession(cancelled.sessionId, 'Abgebrochen', t0 + 100);
  assert.deepEqual(bridge.pollSession(cancelled.sessionId, cancelled.pollSecret, t0 + 200), {
    status: 'failed',
    error: 'Abgebrochen',
  });
});

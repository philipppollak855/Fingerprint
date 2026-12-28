import bundledChangelog from '../releaseNotes.json';

export type AppUpdateChannel = 'buero' | 'mobil';
export type AppRuntimeKind = 'electron' | 'android' | 'web';

const DEFAULT_BUNDLED_VERSION = (() => {
  if (Array.isArray(bundledChangelog) && bundledChangelog.length > 0) {
    const first = bundledChangelog[0] as { version?: unknown };
    if (typeof first?.version === 'string' && first.version.trim()) {
      return first.version.trim();
    }
  }
  return '1.1.0';
})();

export interface LocalBuildInfo {
  channel: AppUpdateChannel;
  version: string;
  buildNumber: number;
  commitSha: string;
  builtAt: string;
  repo: string;
  runtime: AppRuntimeKind;
}

export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  summary: string;
  highlights: string[];
}

export interface RemoteUpdateInfo {
  channel: AppUpdateChannel;
  version: string;
  buildNumber: number;
  commitSha: string;
  publishedAt: string;
  downloadUrl: string;
  assetName: string;
  sha256?: string;
  sizeBytes?: number;
  title?: string;
  notes?: string;
  highlights?: string[];
  changelog?: ChangelogEntry[];
  releaseUrl?: string;
}

export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error';

export interface UpdateStatusSnapshot {
  phase: UpdatePhase;
  remote: RemoteUpdateInfo | null;
  progressPercent: number;
  message: string | null;
  checkedAt: string | null;
}

export interface DesktopUpdaterBridge {
  getBuildInfo: () => Promise<Partial<LocalBuildInfo>>;
  checkForUpdates: () => Promise<{
    ok: boolean;
    available: boolean;
    local?: Partial<LocalBuildInfo>;
    remote?: RemoteUpdateInfo | null;
    error?: string;
  }>;
  downloadAndInstall: (remote?: RemoteUpdateInfo | null) => Promise<{
    ok: boolean;
    error?: string;
  }>;
  onStatusChange?: (listener: (snapshot: Partial<UpdateStatusSnapshot>) => void) => () => void;
}

export interface AndroidUpdaterBridge {
  fetchManifestJson?: (url: string) => string;
  downloadAndInstallApk: (downloadUrl: string, fileName: string, expectedSha256: string) => void;
  getNativeVersionCode?: () => number;
  getNativeVersionName?: () => string;
}

declare global {
  interface Window {
    abdruckDesktopUpdater?: DesktopUpdaterBridge;
    AbdruckAndroidUpdater?: AndroidUpdaterBridge;
    __abdruckAndroidUpdateEvent?: (payloadJson: string) => void;
  }
}

export function getReleaseTagForChannel(channel: AppUpdateChannel): string {
  return channel === 'buero' ? 'buero-latest' : 'mobil-latest';
}

export function getExpectedAssetExtension(channel: AppUpdateChannel): string {
  return channel === 'buero' ? '.exe' : '.apk';
}

export function normalizeRepoSlug(raw: string | undefined | null): string {
  const cleaned = (raw || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) return '';
  return cleaned;
}

export function getManifestDownloadUrl(repo: string, channel: AppUpdateChannel): string {
  const slug = normalizeRepoSlug(repo);
  if (!slug) return '';
  const tag = getReleaseTagForChannel(channel);
  return `https://github.com/${slug}/releases/download/${tag}/update-manifest.json`;
}

export function getGitHubReleaseApiUrl(repo: string, channel: AppUpdateChannel): string {
  const slug = normalizeRepoSlug(repo);
  if (!slug) return '';
  const tag = getReleaseTagForChannel(channel);
  return `https://api.github.com/repos/${slug}/releases/tags/${tag}`;
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('.')
      .slice(0, 3)
      .map((part) => {
        const n = Number.parseInt(part.replace(/[^0-9].*$/, ''), 10);
        return Number.isFinite(n) ? n : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function isNewerUpdate(local: LocalBuildInfo, remote: RemoteUpdateInfo | null): boolean {
  if (!remote || !remote.downloadUrl) return false;
  if (remote.channel !== local.channel) return false;

  if (remote.buildNumber > 0 && local.buildNumber > 0) {
    if (remote.buildNumber > local.buildNumber) return true;
    if (remote.buildNumber < local.buildNumber) return false;
  }

  const semverDiff = compareSemver(remote.version, local.version);
  if (semverDiff > 0) return true;
  if (semverDiff < 0) return false;

  if (
    remote.commitSha &&
    local.commitSha &&
    remote.commitSha.slice(0, 7).toLowerCase() !== local.commitSha.slice(0, 7).toLowerCase()
  ) {
    return remote.buildNumber >= local.buildNumber;
  }

  return false;
}

export function makeVersionKey(remote: RemoteUpdateInfo): string {
  return `${remote.channel}:${remote.buildNumber || remote.version}:${(remote.commitSha || '').slice(0, 7)}`;
}

export function formatBuildLabel(info: { version: string; buildNumber: number }): string {
  const v = info.version ? `v${info.version.replace(/^v/i, '')}` : 'v1.0.0';
  return info.buildNumber > 0 ? `${v} (Build #${info.buildNumber})` : v;
}

/**
 * Formats a technical semver string into calm, human-friendly German copy:
 * - "1.0.0" -> "Version 1.0"
 * - "1.0.1" -> "Version 1.0.1"
 * - "1.2.0" -> "Version 1.2"
 */
export function formatUserVersion(version: string | undefined | null): string {
  const cleaned = (version || '').trim().replace(/^v/i, '');
  if (!cleaned) return 'Version 1.0';
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(cleaned);
  if (!match) return `Version ${cleaned}`;
  const [, major, minor, patch] = match;
  return patch === '0' ? `Version ${major}.${minor}` : `Version ${major}.${minor}.${patch}`;
}

export function formatChangelogDate(isoDate: string | undefined | null): string {
  const raw = (isoDate || '').trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) return raw;
  const [, year, month, day] = match;
  return `${day}.${month}.${year}`;
}

export function parseChangelogEntries(raw: unknown): ChangelogEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: ChangelogEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const version = typeof obj.version === 'string' ? obj.version.trim().replace(/^v/i, '') : '';
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
    const date = typeof obj.date === 'string' ? obj.date.trim() : '';
    const highlights = Array.isArray(obj.highlights)
      ? obj.highlights
          .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
          .map((h) => h.trim())
      : [];
    if (!version || (!summary && highlights.length === 0)) continue;
    entries.push({
      version,
      date,
      title: title || formatUserVersion(version),
      summary,
      highlights,
    });
  }
  return entries;
}

export function mergeChangelogEntries(
  localEntries: ChangelogEntry[],
  remoteEntries?: ChangelogEntry[],
): ChangelogEntry[] {
  const byVersion = new Map<string, ChangelogEntry>();
  for (const entry of localEntries) {
    const key = entry.version.trim().replace(/^v/i, '');
    if (key) byVersion.set(key, { ...entry, version: key });
  }
  for (const entry of remoteEntries ?? []) {
    const key = entry.version.trim().replace(/^v/i, '');
    if (key) byVersion.set(key, { ...entry, version: key });
  }
  return Array.from(byVersion.values()).sort((a, b) => compareSemver(b.version, a.version));
}

export function parseUpdateManifest(
  raw: unknown,
  fallbackChannel: AppUpdateChannel,
): RemoteUpdateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const channel: AppUpdateChannel =
    obj.channel === 'buero' || obj.channel === 'mobil' ? obj.channel : fallbackChannel;
  const downloadUrl = typeof obj.downloadUrl === 'string' ? obj.downloadUrl.trim() : '';
  if (!downloadUrl || !/^https:\/\//i.test(downloadUrl)) return null;

  const buildNumber =
    typeof obj.buildNumber === 'number' && Number.isFinite(obj.buildNumber)
      ? Math.max(0, Math.floor(obj.buildNumber))
      : Number.parseInt(String(obj.buildNumber ?? '0'), 10) || 0;

  const version =
    typeof obj.version === 'string' && obj.version.trim()
      ? obj.version.trim()
      : buildNumber > 0
        ? `1.0.${buildNumber}`
        : '1.0.0';

  const commitSha = typeof obj.commitSha === 'string' ? obj.commitSha.trim().slice(0, 40) : '';
  const publishedAt = typeof obj.publishedAt === 'string' ? obj.publishedAt.trim() : '';
  const assetName =
    typeof obj.assetName === 'string' && obj.assetName.trim()
      ? obj.assetName.trim()
      : channel === 'buero'
        ? 'AbdruckAtelier-Buero-Setup.exe'
        : 'AbdruckMobil-Android.apk';

  const sha256 =
    typeof obj.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(obj.sha256.trim())
      ? obj.sha256.trim().toLowerCase()
      : undefined;

  const sizeBytes =
    typeof obj.sizeBytes === 'number' && Number.isFinite(obj.sizeBytes) && obj.sizeBytes > 0
      ? Math.floor(obj.sizeBytes)
      : undefined;

  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : undefined;
  const notes = typeof obj.notes === 'string' && obj.notes.trim() ? obj.notes.trim() : undefined;
  const highlights = Array.isArray(obj.highlights)
    ? obj.highlights
        .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
        .map((h) => h.trim())
    : undefined;
  const parsedChangelog = parseChangelogEntries(obj.changelog);
  const releaseUrl =
    typeof obj.releaseUrl === 'string' && /^https:\/\//i.test(obj.releaseUrl.trim())
      ? obj.releaseUrl.trim()
      : undefined;

  return {
    channel,
    version,
    buildNumber,
    commitSha,
    publishedAt,
    downloadUrl,
    assetName,
    sha256,
    sizeBytes,
    title,
    notes,
    highlights: highlights && highlights.length > 0 ? highlights : undefined,
    changelog: parsedChangelog.length > 0 ? parsedChangelog : undefined,
    releaseUrl,
  };
}

interface GitHubReleaseAssetLike {
  name?: string;
  browser_download_url?: string;
  size?: number;
}

interface GitHubReleaseLike {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  assets?: GitHubReleaseAssetLike[];
}

export function parseGitHubReleaseResponse(
  raw: unknown,
  channel: AppUpdateChannel,
): RemoteUpdateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const rel = raw as GitHubReleaseLike;
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const expectedExt = getExpectedAssetExtension(channel);

  const binaryAsset = assets.find(
    (asset) =>
      typeof asset?.name === 'string' &&
      asset.name.toLowerCase().endsWith(expectedExt) &&
      typeof asset.browser_download_url === 'string' &&
      /^https:\/\//i.test(asset.browser_download_url),
  );

  if (!binaryAsset?.browser_download_url) return null;

  let embeddedMeta: Record<string, unknown> = {};
  if (typeof rel.body === 'string') {
    const metaMatch = /<!--\s*abdruck-update-meta:(\{[\s\S]*?\})\s*-->/.exec(rel.body);
    if (metaMatch?.[1]) {
      try {
        const parsed = JSON.parse(metaMatch[1]);
        if (parsed && typeof parsed === 'object') {
          embeddedMeta = parsed as Record<string, unknown>;
        }
      } catch {
        // ignore malformed comment block and fall back to title parsing
      }
    }
  }

  let buildNumber =
    typeof embeddedMeta.buildNumber === 'number' && Number.isFinite(embeddedMeta.buildNumber)
      ? Math.floor(embeddedMeta.buildNumber)
      : 0;

  if (buildNumber <= 0 && typeof rel.name === 'string') {
    const buildMatch = /Build\s*#?(\d+)/i.exec(rel.name);
    if (buildMatch?.[1]) {
      buildNumber = Number.parseInt(buildMatch[1], 10) || 0;
    }
  }

  const version =
    typeof embeddedMeta.version === 'string' && embeddedMeta.version.trim()
      ? embeddedMeta.version.trim()
      : buildNumber > 0
        ? `1.0.${buildNumber}`
        : '1.0.0';

  const commitSha =
    typeof embeddedMeta.commitSha === 'string' ? embeddedMeta.commitSha.trim() : '';

  const sha256 =
    typeof embeddedMeta.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(embeddedMeta.sha256.trim())
      ? embeddedMeta.sha256.trim().toLowerCase()
      : undefined;

  const title =
    typeof embeddedMeta.title === 'string' && embeddedMeta.title.trim()
      ? embeddedMeta.title.trim()
      : undefined;

  const notes =
    typeof embeddedMeta.notes === 'string' && embeddedMeta.notes.trim()
      ? embeddedMeta.notes.trim()
      : undefined;

  const highlights = Array.isArray(embeddedMeta.highlights)
    ? embeddedMeta.highlights
        .filter((h): h is string => typeof h === 'string' && h.trim().length > 0)
        .map((h) => h.trim())
    : undefined;

  return {
    channel,
    version,
    buildNumber,
    commitSha,
    publishedAt:
      typeof embeddedMeta.publishedAt === 'string' && embeddedMeta.publishedAt.trim()
        ? embeddedMeta.publishedAt.trim()
        : typeof rel.published_at === 'string'
          ? rel.published_at
          : '',
    downloadUrl: binaryAsset.browser_download_url,
    assetName: binaryAsset.name || (channel === 'buero' ? 'AbdruckAtelier-Buero-Setup.exe' : 'AbdruckMobil-Android.apk'),
    sha256,
    sizeBytes: typeof binaryAsset.size === 'number' ? binaryAsset.size : undefined,
    title,
    notes,
    highlights: highlights && highlights.length > 0 ? highlights : undefined,
    releaseUrl: typeof rel.html_url === 'string' ? rel.html_url : undefined,
  };
}

export function detectRuntimeKind(): AppRuntimeKind {
  if (typeof window === 'undefined') return 'web';
  if (window.abdruckDesktopUpdater) return 'electron';
  if (window.AbdruckAndroidUpdater) return 'android';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/Electron\//i.test(ua)) return 'electron';
  if ((window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()) {
    return 'android';
  }
  return 'web';
}

export function readBuildInfoFromEnv(channel: AppUpdateChannel): LocalBuildInfo {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
  const rawBuild = Number.parseInt(env.VITE_APP_BUILD_NUMBER || '0', 10);
  const buildNumber = Number.isFinite(rawBuild) && rawBuild > 0 ? rawBuild : 0;
  const version = (env.VITE_APP_VERSION || '').trim() || DEFAULT_BUNDLED_VERSION;
  const commitSha = (env.VITE_APP_COMMIT_SHA || '').trim();
  const builtAt = (env.VITE_APP_BUILD_DATE || '').trim();
  const repo = normalizeRepoSlug(env.VITE_UPDATE_REPO);
  const runtime = detectRuntimeKind();

  return {
    channel,
    version,
    buildNumber,
    commitSha,
    builtAt,
    repo,
    runtime,
  };
}

export function shouldThrottleAutoCheck(
  lastCheckedAtMs: number,
  nowMs: number,
  cooldownMs = 15 * 60 * 1000,
): boolean {
  if (!Number.isFinite(lastCheckedAtMs) || lastCheckedAtMs <= 0) return false;
  return nowMs - lastCheckedAtMs < cooldownMs;
}

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const GOOGLE_MAVEN_CENTRAL_MIRRORS = [
  'https://maven-central.storage-download.googleapis.com/maven2',
  'https://maven-central-eu.storage-download.googleapis.com/maven2',
];

const MIRROR_MARKER = 'maven-central.storage-download.googleapis.com';
const SKIP_DIRS = new Set(['.git', '.gradle', 'build', '.idea', 'dist', 'dist-mobil', 'dist-buero']);

/**
 * Prepends Google's official Maven Central mirrors before every `mavenCentral()`
 * declaration while keeping `mavenCentral()` as a fallback for brand-new artifacts.
 * Prevents HTTP 429 Too Many Requests failures from repo.maven.apache.org on CI runners.
 */
export function injectMavenMirrors(content, isKotlinDsl = false) {
  if (typeof content !== 'string' || !content.includes('mavenCentral()')) {
    return { content, changed: false };
  }
  if (content.includes(MIRROR_MARKER)) {
    return { content, changed: false };
  }

  let replaced = false;
  const updated = content.replace(/^([ \t]*)mavenCentral\(\)/gm, (_match, indent) => {
    replaced = true;
    const mirrorLines = GOOGLE_MAVEN_CENTRAL_MIRRORS.map((url) =>
      isKotlinDsl
        ? `${indent}maven { url = uri("${url}") }`
        : `${indent}maven { url "${url}" }`
    );
    return [...mirrorLines, `${indent}mavenCentral()`].join('\n');
  });

  return { content: updated, changed: replaced };
}

function collectGradleFiles(dirPath, results = []) {
  if (!fs.existsSync(dirPath)) return results;

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectGradleFiles(path.join(dirPath, entry.name), results);
    } else if (entry.isFile() && (entry.name.endsWith('.gradle') || entry.name.endsWith('.gradle.kts'))) {
      results.push(path.join(dirPath, entry.name));
    }
  }
  return results;
}

export function configureAndroidMirrors(rootDir = process.cwd()) {
  const searchRoots = [
    path.join(rootDir, 'android'),
    path.join(rootDir, 'node_modules', '@capacitor'),
    path.join(rootDir, 'node_modules', '@capacitor-community'),
  ];

  const gradleFiles = [];
  for (const searchRoot of searchRoots) {
    collectGradleFiles(searchRoot, gradleFiles);
  }

  const patchedFiles = [];
  for (const filePath of gradleFiles) {
    const original = fs.readFileSync(filePath, 'utf8');
    const isKotlinDsl = filePath.endsWith('.gradle.kts');
    const { content, changed } = injectMavenMirrors(original, isKotlinDsl);
    if (changed) {
      fs.writeFileSync(filePath, content, 'utf8');
      patchedFiles.push(path.relative(rootDir, filePath));
    }
  }

  return { scannedCount: gradleFiles.length, patchedFiles };
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
  const { scannedCount, patchedFiles } = configureAndroidMirrors(rootDir);
  console.log(
    `[configure-android-mirrors] ${scannedCount} Gradle-Dateien geprüft, ${patchedFiles.length} mit Google Maven-Central-Mirrors konfiguriert.`
  );
  for (const relPath of patchedFiles) {
    console.log(`  - ${relPath}`);
  }
}

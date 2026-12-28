import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureAndroidMirrors, injectMavenMirrors } from './configure-android-mirrors.mjs';

describe('configure-android-mirrors', () => {
  it('prepends Google Maven Central mirrors before every mavenCentral() in Groovy build.gradle', () => {
    const sample = [
      'buildscript {',
      '    repositories {',
      '        google()',
      '        mavenCentral()',
      '    }',
      '}',
      'allprojects {',
      '    repositories {',
      '        google()',
      '        mavenCentral()',
      '    }',
      '}',
    ].join('\n');

    const { content, changed } = injectMavenMirrors(sample, false);
    assert.equal(changed, true);

    const usOccurrences = content.match(/maven-central\.storage-download\.googleapis\.com\/maven2/g) || [];
    const euOccurrences = content.match(/maven-central-eu\.storage-download\.googleapis\.com\/maven2/g) || [];
    const centralOccurrences = content.match(/mavenCentral\(\)/g) || [];

    assert.equal(usOccurrences.length, 2);
    assert.equal(euOccurrences.length, 2);
    assert.equal(centralOccurrences.length, 2);
    assert.ok(
      content.indexOf('maven-central.storage-download.googleapis.com') < content.indexOf('mavenCentral()')
    );

    // Idempotent on second run
    const second = injectMavenMirrors(content, false);
    assert.equal(second.changed, false);
    assert.equal(second.content, content);
  });

  it('uses Kotlin DSL uri(...) syntax for .gradle.kts files', () => {
    const sample = 'repositories {\n    google()\n    mavenCentral()\n}\n';
    const { content, changed } = injectMavenMirrors(sample, true);
    assert.equal(changed, true);
    assert.ok(content.includes('    maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2") }'));
    assert.ok(content.includes('    maven { url = uri("https://maven-central-eu.storage-download.googleapis.com/maven2") }'));
    assert.ok(content.includes('    mavenCentral()'));
  });

  it('patches android and @capacitor gradle files while skipping build directories', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'abdruck-gradle-mirrors-'));
    try {
      const rootBuild = path.join(tmpRoot, 'android', 'build.gradle');
      const capBuild = path.join(tmpRoot, 'node_modules', '@capacitor', 'android', 'capacitor', 'build.gradle');
      const ignoredBuild = path.join(tmpRoot, 'android', 'build', 'generated.gradle');

      fs.mkdirSync(path.dirname(rootBuild), { recursive: true });
      fs.mkdirSync(path.dirname(capBuild), { recursive: true });
      fs.mkdirSync(path.dirname(ignoredBuild), { recursive: true });

      const groovy = 'repositories {\n    google()\n    mavenCentral()\n}\n';
      fs.writeFileSync(rootBuild, groovy, 'utf8');
      fs.writeFileSync(capBuild, groovy, 'utf8');
      fs.writeFileSync(ignoredBuild, groovy, 'utf8');

      const result = configureAndroidMirrors(tmpRoot);
      assert.equal(result.scannedCount, 2);
      assert.equal(result.patchedFiles.length, 2);
      assert.ok(fs.readFileSync(rootBuild, 'utf8').includes('maven-central.storage-download.googleapis.com'));
      assert.ok(fs.readFileSync(capBuild, 'utf8').includes('maven-central.storage-download.googleapis.com'));
      assert.ok(!fs.readFileSync(ignoredBuild, 'utf8').includes('maven-central.storage-download.googleapis.com'));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

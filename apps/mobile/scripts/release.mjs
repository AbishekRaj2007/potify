#!/usr/bin/env node
/**
 * Build the release APKs and describe them for the download page and the in-app update check.
 *
 *   pnpm mobile:release -- --base-url https://example.org/downloads
 *
 * Needs the release signing key in ~/.gradle/gradle.properties (docs/release.md). Produces, in apps/mobile/release/
 * (git-ignored): swarmplay-<version>-arm64.apk, swarmplay-<version>-arm32.apk, and android-latest.json (also copied
 * to apps/web/public/ so the site serves it). `--base-url` is where you will upload the APKs (https only).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(app, '..', '..');
const args = process.argv.slice(2).filter((a) => a !== '--');
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const baseUrl = (flag('base-url') ?? '').replace(/\/+$/, '');
if (!/^https:\/\/[^\s]+$/.test(baseUrl)) {
  console.error('Give the https address where the APKs will be uploaded: --base-url https://…');
  process.exit(1);
}
const { versionName, versionCode } = JSON.parse(readFileSync(join(app, 'version.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(versionName) || !Number.isInteger(versionCode) || versionCode < 1) {
  console.error('version.json needs versionName like 1.2.3 and a positive integer versionCode.');
  process.exit(1);
}

if (!flag('skip-build')) {
  const gradle = spawnSync('./gradlew', ['assembleRelease'], {
    cwd: join(app, 'android'),
    stdio: 'inherit',
  });
  if (gradle.status !== 0) process.exit(gradle.status ?? 1);
}

// Phones only: x86_64 is built for emulators and never shipped.
const ABIS = [
  { abi: 'arm64-v8a', label: 'arm64', note: 'Almost every phone from the last several years' },
  { abi: 'armeabi-v7a', label: 'arm32', note: 'Older phones' },
];
const outDir = join(app, 'release');
mkdirSync(outDir, { recursive: true });
const files = ABIS.map(({ abi, label, note }) => {
  const built = join(
    app,
    'android',
    'app',
    'build',
    'outputs',
    'apk',
    'release',
    `app-${abi}-release.apk`,
  );
  const name = `swarmplay-${versionName}-${label}.apk`;
  copyFileSync(built, join(outDir, name));
  const bytes = readFileSync(built);
  return {
    abi,
    note,
    name,
    sizeBytes: statSync(built).size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    url: `${baseUrl}/${name}`,
  };
});

const latest = {
  versionName,
  versionCode,
  publishedAt: new Date().toISOString(),
  minAndroid: '7.0',
  files,
};
const json = `${JSON.stringify(latest, null, 2)}\n`;
writeFileSync(join(outDir, 'android-latest.json'), json);
writeFileSync(join(repo, 'apps', 'web', 'public', 'android-latest.json'), json);

console.log(`\nSwarmplay ${versionName} (${versionCode})`);
for (const f of files)
  console.log(`  ${f.name}  ${(f.sizeBytes / 1024 / 1024).toFixed(1)} MB  sha256 ${f.sha256}`);
console.log(
  `\nUpload the APKs from ${outDir} to ${baseUrl}/, then commit apps/web/public/android-latest.json.`,
);

// Bump or set the application version across package.json, package-lock.json,
// functions/version.mjs, and CHANGELOG.md.
// Usage:
//   node scripts/bump-version.mjs patch|minor|major
//   node scripts/bump-version.mjs 0.0.2
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function nextSemver(current, target) {
  const m = current.match(SEMVER_RE);
  if (!m) throw new Error(`Invalid current version: ${current}`);
  let [major, minor, patch] = m.slice(1).map(Number);
  if (target === 'patch') patch += 1;
  else if (target === 'minor') { minor += 1; patch = 0; }
  else if (target === 'major') { major += 1; minor = 0; patch = 0; }
  else if (SEMVER_RE.test(target)) return target;
  else throw new Error(`Usage: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z>`);
  return `${major}.${minor}.${patch}`;
}

const arg = process.argv[2];
if (!arg) {
  console.error('Usage: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z>');
  process.exit(1);
}

const pkgPath = path.join(root, 'package.json');
const lockPath = path.join(root, 'package-lock.json');
const verPath = path.join(root, 'functions', 'version.mjs');
const logPath = path.join(root, 'CHANGELOG.md');

const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
const next = nextSemver(pkg.version, arg);

pkg.version = next;
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
lock.version = next;
if (lock.packages && lock.packages['']) lock.packages[''].version = next;
writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');

writeFileSync(
  verPath,
  `// Canonical backend runtime version (synced with package.json via scripts/bump-version.mjs).\nexport const APP_VERSION = '${next}';\n`,
);

const today = new Date().toISOString().slice(0, 10);
const existingLog = readFileSync(logPath, 'utf8');
if (!existingLog.includes(`## [${next}]`)) {
  const marker = '\n## [';
  const entry = `## [${next}] - ${today}\n\n- Release v${next}\n\n`;
  const idx = existingLog.indexOf(marker);
  const updatedLog = idx >= 0
    ? `${existingLog.slice(0, idx + 1)}${entry}${existingLog.slice(idx + 1)}`
    : `${existingLog.trimEnd()}\n\n${entry}`;
  writeFileSync(logPath, updatedLog);
}

console.log(`Version updated: ${next}`);

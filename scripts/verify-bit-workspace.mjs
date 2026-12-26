import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Fails the release gate when bit/ has drifted from packages/*: regenerates every Bit component tree
// with sync-bit-workspace.mjs into a temporary directory, compares it file by file with the committed
// bit/ tree, and checks bit/.bitmap and bit/workspace.jsonc against the package manifests.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bitDir = path.join(rootDir, 'bit');

const COMPONENTS = [
  { bitmapKey: 'multiplayer-protocol', pkgDir: 'multiplayer-protocol', rootDir: 'multiplayer/multiplayer-protocol', scope: 'multyverz.multiplayer' },
  { bitmapKey: 'multiplayer-rules-sdk', pkgDir: 'multiplayer-rules-sdk', rootDir: 'multiplayer/multiplayer-rules-sdk', scope: 'multyverz.multiplayer' },
  { bitmapKey: 'multiplayer-plugin-adapter', pkgDir: 'multiplayer-plugin-adapter', rootDir: 'multiplayer/multiplayer-plugin-adapter', scope: 'multyverz.multiplayer' },
  { bitmapKey: 'fair-randomness', pkgDir: 'fair-randomness', rootDir: 'fairness/fair-randomness', scope: 'multyverz.fairness' },
  { bitmapKey: 'combat', pkgDir: 'combat', rootDir: 'combat/combat', scope: 'multyverz.combat' },
];

// Local Bit and build output that never belongs to a component tree.
const IGNORED_DIRS = new Set(['node_modules', 'dist', '.bit']);

const errors = [];

function listFiles(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory() && IGNORED_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listFiles(full, base, out);
    else out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out.sort();
}

// git may check text files out with CRLF on Windows, so compare with line endings normalized.
const readNormalized = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
const readJson = (file) => JSON.parse(stripComments(fs.readFileSync(file, 'utf8')));

// 1. Tree drift
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mvz-bit-verify-'));
try {
  execFileSync(process.execPath, [path.join(rootDir, 'scripts', 'sync-bit-workspace.mjs'), '--out', tmpRoot], {
    stdio: 'pipe',
  });
  for (const c of COMPONENTS) {
    const expectedDir = path.join(tmpRoot, c.rootDir);
    const actualDir = path.join(bitDir, c.rootDir);
    if (!fs.existsSync(actualDir)) {
      errors.push(`[${c.bitmapKey}] Missing component tree bit/${c.rootDir}`);
      continue;
    }
    const expected = listFiles(expectedDir);
    const actual = listFiles(actualDir);
    for (const rel of expected.filter((f) => !actual.includes(f))) {
      errors.push(`[${c.bitmapKey}] bit/${c.rootDir}/${rel} is missing (run pnpm run bit:sync)`);
    }
    for (const rel of actual.filter((f) => !expected.includes(f))) {
      errors.push(`[${c.bitmapKey}] bit/${c.rootDir}/${rel} has no source in packages/${c.pkgDir}`);
    }
    for (const rel of expected.filter((f) => actual.includes(f))) {
      if (readNormalized(path.join(expectedDir, rel)) !== readNormalized(path.join(actualDir, rel))) {
        errors.push(`[${c.bitmapKey}] bit/${c.rootDir}/${rel} differs from packages/${c.pkgDir} (run pnpm run bit:sync)`);
      }
    }
  }
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

// 2. Bit metadata
const bitmapPath = path.join(bitDir, '.bitmap');
const workspacePath = path.join(bitDir, 'workspace.jsonc');
if (!fs.existsSync(bitmapPath) || !fs.existsSync(workspacePath)) {
  errors.push('[bit] Missing bit/.bitmap or bit/workspace.jsonc');
} else {
  const bitmap = readJson(bitmapPath);
  const workspace = readJson(workspacePath);
  const tracked = Object.keys(bitmap).filter((k) => !k.startsWith('$'));
  for (const key of tracked.filter((k) => !COMPONENTS.some((c) => c.bitmapKey === k))) {
    errors.push(`[bit] Unexpected component ${key} in bit/.bitmap`);
  }
  for (const c of COMPONENTS) {
    const entry = bitmap[c.bitmapKey];
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'packages', c.pkgDir, 'package.json'), 'utf8'));
    if (!entry) {
      errors.push(`[bit] Missing ${c.bitmapKey} in bit/.bitmap`);
      continue;
    }
    const scope = entry.scope || entry.defaultScope;
    if (scope !== c.scope) errors.push(`[bit] ${c.bitmapKey} scope is ${scope}, expected ${c.scope}`);
    if (entry.rootDir !== c.rootDir) errors.push(`[bit] ${c.bitmapKey} rootDir is ${entry.rootDir}, expected ${c.rootDir}`);
    const staged = entry.nextVersion?.version ?? entry.version;
    if (staged !== pkg.version) {
      errors.push(`[bit] ${c.bitmapKey} staged version ${staged} does not match ${pkg.name}@${pkg.version}`);
    }
    if (pkg.bit?.componentId !== `${c.scope}/${c.bitmapKey}`) {
      errors.push(`[bit] ${pkg.name} bit.componentId is ${JSON.stringify(pkg.bit?.componentId)}, expected "${c.scope}/${c.bitmapKey}"`);
    }
    if (!fs.existsSync(path.join(bitDir, c.rootDir, entry.mainFile ?? ''))) {
      errors.push(`[bit] ${c.bitmapKey} mainFile ${entry.mainFile} not found in bit/${c.rootDir}`);
    }
    if (fs.existsSync(path.join(rootDir, 'packages', c.pkgDir, '.bitmap'))) {
      errors.push(`[bit] Stale nested packages/${c.pkgDir}/.bitmap must not exist`);
    }
  }
  const fairPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'packages', 'fair-randomness', 'package.json'), 'utf8'));
  const wsNoble = workspace['teambit.dependencies/dependency-resolver']?.policy?.dependencies?.['@noble/curves'];
  const pkgNoble = fairPkg.dependencies?.['@noble/curves'];
  if (wsNoble !== pkgNoble) {
    errors.push(`[bit] bit/workspace.jsonc pins @noble/curves ${JSON.stringify(wsNoble)}, packages/fair-randomness uses ${JSON.stringify(pkgNoble)}`);
  }
}

if (errors.length > 0) {
  console.error(`BIT WORKSPACE VERIFY FAILED (${errors.length} issue(s)):`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}
console.log(`BIT WORKSPACE VERIFY PASSED: ${COMPONENTS.length} component trees match packages/* and bit/.bitmap matches the package manifests`);

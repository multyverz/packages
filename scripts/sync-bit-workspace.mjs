import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// `--out <dir>` writes the synced component trees somewhere else, so verify-bit-workspace.mjs can
// regenerate them into a temporary directory and compare them against the committed bit/ trees.
const outFlag = process.argv.indexOf('--out');
const bitDir = outFlag >= 0 && process.argv[outFlag + 1] ? path.resolve(process.argv[outFlag + 1]) : path.join(rootDir, 'bit');

function ensureCleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function rewriteMultiplayerTs(source) {
  return source
    .replaceAll("'@multyverz/multiplayer-protocol/fairness'", "'@multyverz/multiplayer.multiplayer-protocol'")
    .replaceAll('"@multyverz/multiplayer-protocol/fairness"', '"@multyverz/multiplayer.multiplayer-protocol"')
    .replaceAll("'@multyverz/multiplayer-protocol'", "'@multyverz/multiplayer.multiplayer-protocol'")
    .replaceAll('"@multyverz/multiplayer-protocol"', '"@multyverz/multiplayer.multiplayer-protocol"')
    .replace(/(from\s+['"]\.\/[^'"]+?)\.js(['"])/g, '$1$2');
}

// 1. multyverz.multiplayer/multiplayer-protocol
{
  const srcDir = path.join(rootDir, 'packages', 'multiplayer-protocol');
  const dstDir = path.join(bitDir, 'multiplayer', 'multiplayer-protocol');
  ensureCleanDir(dstDir);
  for (const f of ['contract.ts', 'fairness.ts']) {
    const txt = fs.readFileSync(path.join(srcDir, 'src', f), 'utf8');
    fs.writeFileSync(path.join(dstDir, f), rewriteMultiplayerTs(txt));
  }
  // Bit component root index re-exports both contract and fairness surfaces
  fs.writeFileSync(path.join(dstDir, 'index.ts'), "export * from './contract'\nexport * from './fairness'\n");
  for (const doc of ['README.md', 'LICENSE', 'contract.lock.json']) {
    fs.copyFileSync(path.join(srcDir, doc), path.join(dstDir, doc));
  }
}

// 2. multyverz.multiplayer/multiplayer-rules-sdk
{
  const srcDir = path.join(rootDir, 'packages', 'multiplayer-rules-sdk');
  const dstDir = path.join(bitDir, 'multiplayer', 'multiplayer-rules-sdk');
  ensureCleanDir(dstDir);
  for (const f of fs.readdirSync(path.join(srcDir, 'src'))) {
    if (!f.endsWith('.ts')) continue;
    const txt = fs.readFileSync(path.join(srcDir, 'src', f), 'utf8');
    fs.writeFileSync(path.join(dstDir, f), rewriteMultiplayerTs(txt));
  }
  for (const doc of ['README.md', 'LICENSE']) {
    fs.copyFileSync(path.join(srcDir, doc), path.join(dstDir, doc));
  }
}

// 3. multyverz.multiplayer/multiplayer-plugin-adapter
{
  const srcDir = path.join(rootDir, 'packages', 'multiplayer-plugin-adapter');
  const dstDir = path.join(bitDir, 'multiplayer', 'multiplayer-plugin-adapter');
  ensureCleanDir(dstDir);
  for (const f of fs.readdirSync(path.join(srcDir, 'src'))) {
    if (!f.endsWith('.ts')) continue;
    const txt = fs.readFileSync(path.join(srcDir, 'src', f), 'utf8');
    fs.writeFileSync(path.join(dstDir, f), rewriteMultiplayerTs(txt));
  }
  for (const doc of ['README.md', 'LICENSE']) {
    fs.copyFileSync(path.join(srcDir, doc), path.join(dstDir, doc));
  }
}

// 4. multyverz.fairness/fair-randomness
{
  const srcDir = path.join(rootDir, 'packages', 'fair-randomness');
  const dstDir = path.join(bitDir, 'fairness', 'fair-randomness');
  ensureCleanDir(dstDir);
  for (const f of fs.readdirSync(path.join(srcDir, 'src'))) {
    if (!f.endsWith('.ts')) continue;
    fs.copyFileSync(path.join(srcDir, 'src', f), path.join(dstDir, f));
  }
  for (const doc of ['README.md', 'LICENSE']) {
    fs.copyFileSync(path.join(srcDir, doc), path.join(dstDir, doc));
  }
}

// 5. multyverz.combat/combat
{
  const srcDir = path.join(rootDir, 'packages', 'combat');
  const dstDir = path.join(bitDir, 'combat', 'combat');
  ensureCleanDir(dstDir);
  for (const f of ['index.mjs', 'skeletal.mjs', 'history.mjs', 'index.d.ts', 'README.md', 'MOTIONS.md', 'LICENSE']) {
    fs.copyFileSync(path.join(srcDir, f), path.join(dstDir, f));
  }
}

console.log(`Synchronized all 5 Bit components from packages/* into ${path.relative(rootDir, bitDir) || bitDir}`);

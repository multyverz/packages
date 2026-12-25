import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  path.join(pkgDir, 'node_modules', 'typescript', 'bin', 'tsc'),
  path.resolve(pkgDir, '..', '..', 'node_modules', 'typescript', 'bin', 'tsc'),
];

const tscBin = candidates.find((p) => fs.existsSync(p));
const result = tscBin
  ? spawnSync(process.execPath, [tscBin, '-p', 'tsconfig.json'], { cwd: pkgDir, stdio: 'inherit' })
  : spawnSync('tsc', ['-p', 'tsconfig.json'], { cwd: pkgDir, stdio: 'inherit', shell: true });

if ((result.status ?? 1) !== 0) {
  process.exit(result.status ?? 1);
}

for (const rel of ['dist/index.js', 'dist/index.d.ts', 'dist/vectors.js', 'dist/vectors.d.ts']) {
  if (!fs.existsSync(path.join(pkgDir, rel))) {
    console.error(`Missing expected build output: ${rel}`);
    process.exit(1);
  }
}

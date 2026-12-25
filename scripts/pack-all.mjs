import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(rootDir, process.argv[2] ?? 'artifacts/tarballs');

const PACKAGES_IN_TOPOLOGICAL_ORDER = [
  'packages/multiplayer-protocol',
  'packages/plugin-core',
  'packages/plugin-sdk',
  'packages/plugin-server',
  'packages/fair-randomness',
  'packages/combat',
  'packages/multiplayer-rules-sdk',
  'packages/multiplayer-plugin-adapter',
  'packages/plugin-cli',
];

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

for (const rel of PACKAGES_IN_TOPOLOGICAL_ORDER) {
  const pkgDir = path.join(rootDir, rel);
  const relOut = path.relative(pkgDir, outDir).replace(/\\/g, '/');
  console.log(`Packing ${rel} -> ${outDir}`);
  const res =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', `pnpm pack --pack-destination ${relOut}`], {
          cwd: pkgDir,
          stdio: 'inherit',
        })
      : spawnSync('pnpm', ['pack', '--pack-destination', relOut], {
          cwd: pkgDir,
          stdio: 'inherit',
        });
  if ((res.status ?? 1) !== 0) {
    console.error(`Failed packing ${rel}`);
    process.exit(res.status ?? 1);
  }
}

console.log(`Packed ${PACKAGES_IN_TOPOLOGICAL_ORDER.length} tarballs into ${outDir}`);

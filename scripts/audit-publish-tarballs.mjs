import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const EXPECTED_PACKAGES = [
  {
    name: '@multyverz/plugin-core',
    dir: 'plugin-core',
    version: '1.0.6',
    license: 'MIT',
    tarball: 'multyverz-plugin-core-1.0.6.tgz',
  },
  {
    name: '@multyverz/plugin-sdk',
    dir: 'plugin-sdk',
    version: '1.0.1',
    license: 'MIT',
    tarball: 'multyverz-plugin-sdk-1.0.1.tgz',
  },
  {
    name: '@multyverz/plugin-server',
    dir: 'plugin-server',
    version: '1.1.3',
    license: 'MIT',
    tarball: 'multyverz-plugin-server-1.1.3.tgz',
    requiredExtraFiles: ['convex.json', 'convex/schema.ts'],
  },
  {
    name: '@multyverz/plugin-cli',
    dir: 'plugin-cli',
    version: '1.1.0',
    license: 'MIT',
    tarball: 'multyverz-plugin-cli-1.1.0.tgz',
    requiredExtraFiles: [
      'templates/mp-turn-table-v1/package.json',
      'templates/mp-realtime-arena-v1/package.json',
      'templates/mp-social-stage-v1/package.json',
    ],
  },
  {
    name: '@multyverz/multiplayer-protocol',
    dir: 'multiplayer-protocol',
    version: '1.0.2',
    license: 'MIT',
    tarball: 'multyverz-multiplayer-protocol-1.0.2.tgz',
    bitComponentId: 'multyverz.multiplayer/multiplayer-protocol',
    bitBitmapKey: 'multiplayer-protocol',
    bitScope: 'multyverz.multiplayer',
    requiredExtraFiles: ['contract.lock.json'],
  },
  {
    name: '@multyverz/multiplayer-rules-sdk',
    dir: 'multiplayer-rules-sdk',
    version: '1.0.2',
    license: 'MIT',
    tarball: 'multyverz-multiplayer-rules-sdk-1.0.2.tgz',
    bitComponentId: 'multyverz.multiplayer/multiplayer-rules-sdk',
    bitBitmapKey: 'multiplayer-rules-sdk',
    bitScope: 'multyverz.multiplayer',
  },
  {
    name: '@multyverz/multiplayer-plugin-adapter',
    dir: 'multiplayer-plugin-adapter',
    version: '1.0.2',
    license: 'MIT',
    tarball: 'multyverz-multiplayer-plugin-adapter-1.0.2.tgz',
    bitComponentId: 'multyverz.multiplayer/multiplayer-plugin-adapter',
    bitBitmapKey: 'multiplayer-plugin-adapter',
    bitScope: 'multyverz.multiplayer',
  },
  {
    name: '@multyverz/fair-randomness',
    dir: 'fair-randomness',
    version: '1.0.2',
    license: 'Apache-2.0',
    tarball: 'multyverz-fair-randomness-1.0.2.tgz',
    bitComponentId: 'multyverz.fairness/fair-randomness',
    bitBitmapKey: 'fair-randomness',
    bitScope: 'multyverz.fairness',
  },
  {
    name: '@multyverz/combat',
    dir: 'combat',
    version: '1.0.0',
    license: 'Apache-2.0',
    tarball: 'multyverz-combat-1.0.0.tgz',
    bitComponentId: 'multyverz.combat/combat',
    bitBitmapKey: 'combat',
    bitScope: 'multyverz.combat',
    requiredExtraFiles: ['MOTIONS.md', 'AGENTS.md'],
  },
];

const FORBIDDEN_PROSE_RE = /\b(W3Stream|Jellyfin|LiveKit|RealtimeKit|Dyte|Colyseus)\b/i;
const FORBIDDEN_SECRET_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|createPrivateKey\s*\(|PLUGIN_SERVER_API_KEY!/;

function collectExportTargets(node, out = new Set()) {
  if (!node) return out;
  if (typeof node === 'string') {
    out.add(node);
    return out;
  }
  if (typeof node === 'object') {
    for (const val of Object.values(node)) {
      collectExportTargets(val, out);
    }
  }
  return out;
}

function walkFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

const args = process.argv.slice(2);
const partial = args.includes('--partial');
const dirArg = args.find((a) => !a.startsWith('--')) ?? 'artifacts/tarballs';
const tarballDir = path.resolve(process.cwd(), dirArg);

if (!fs.existsSync(tarballDir)) {
  console.error(`Tarball directory does not exist: ${tarballDir}`);
  process.exit(1);
}

const errors = [];
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mvz-tarball-audit-'));

try {
  let checkedCount = 0;
  for (const spec of EXPECTED_PACKAGES) {
    const tgzPath = path.join(tarballDir, spec.tarball);
    if (!fs.existsSync(tgzPath)) {
      if (!partial) {
        errors.push(`[${spec.name}] Missing expected tarball ${spec.tarball}`);
      }
      continue;
    }
    checkedCount += 1;
    const extractDir = path.join(tmpRoot, spec.dir);
    fs.mkdirSync(extractDir, { recursive: true });
    execFileSync('tar', ['-xzf', tgzPath, '-C', extractDir]);

    const pkgRoot = path.join(extractDir, 'package');
    const manifestPath = path.join(pkgRoot, 'package.json');
    if (!fs.existsSync(manifestPath)) {
      errors.push(`[${spec.name}] Missing package/package.json inside ${spec.tarball}`);
      continue;
    }

    const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (pkg.name !== spec.name) {
      errors.push(`[${spec.name}] Expected name ${spec.name}, got ${pkg.name}`);
    }
    if (pkg.version !== spec.version) {
      errors.push(`[${spec.name}] Expected version ${spec.version}, got ${pkg.version}`);
    }
    if (pkg.license !== spec.license) {
      errors.push(`[${spec.name}] Expected license ${spec.license}, got ${pkg.license}`);
    }
    if (pkg.publishConfig?.access !== 'public') {
      errors.push(`[${spec.name}] Missing publishConfig.access === "public"`);
    }
    if (spec.bitComponentId && pkg.bit?.componentId !== spec.bitComponentId) {
      errors.push(`[${spec.name}] Expected bit.componentId "${spec.bitComponentId}", got ${JSON.stringify(pkg.bit)}`);
    }
    if (fs.existsSync(path.resolve(process.cwd(), 'packages', spec.dir, '.bitmap'))) {
      errors.push(`[${spec.name}] Stale nested .bitmap must not exist inside packages/${spec.dir}`);
    }
    const sourceManifestPath = path.resolve(process.cwd(), 'packages', spec.dir, 'package.json');
    if (fs.existsSync(sourceManifestPath)) {
      const sourcePkg = JSON.parse(fs.readFileSync(sourceManifestPath, 'utf8'));
      if (!sourcePkg.scripts?.prepack) {
        errors.push(`[${spec.name}] Source manifest missing scripts.prepack build hook`);
      }
    }
    const expectedRepoUrl = 'git+https://github.com/multyverz/packages.git';
    const expectedRepoDir = `packages/${spec.dir}`;
    if (pkg.repository?.url !== expectedRepoUrl || pkg.repository?.directory !== expectedRepoDir) {
      errors.push(
        `[${spec.name}] Expected repository { url: "${expectedRepoUrl}", directory: "${expectedRepoDir}" }, got ${JSON.stringify(pkg.repository)}`,
      );
    }

    // Ensure zero workspace: protocol references remain in the packed manifest
    for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      const deps = pkg[field] ?? {};
      for (const [depName, depRange] of Object.entries(deps)) {
        if (typeof depRange === 'string' && depRange.includes('workspace:')) {
          errors.push(`[${spec.name}] Unrewritten workspace dependency ${field}.${depName} = ${depRange}`);
        }
      }
    }

    // Verify all declared entrypoints, types, bins, and subpath exports exist inside the tarball
    const targetRelPaths = new Set(['LICENSE', 'README.md', ...(spec.requiredExtraFiles ?? [])]);
    for (const key of ['main', 'module', 'types']) {
      if (typeof pkg[key] === 'string') targetRelPaths.add(pkg[key]);
    }
    if (typeof pkg.bin === 'string') {
      targetRelPaths.add(pkg.bin);
    } else if (pkg.bin && typeof pkg.bin === 'object') {
      for (const [binName, binTarget] of Object.entries(pkg.bin)) {
        if (binName.includes('multiverz')) {
          errors.push(`[${spec.name}] Typo bin name still present: ${binName}`);
        }
        if (typeof binTarget === 'string') targetRelPaths.add(binTarget);
      }
    }
    collectExportTargets(pkg.exports, targetRelPaths);

    for (const rel of targetRelPaths) {
      const cleanRel = rel.replace(/^\.\//, '');
      const full = path.join(pkgRoot, cleanRel);
      if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
        errors.push(`[${spec.name}] Missing or empty packed file referenced by manifest: ${rel}`);
      }
    }

    // Check description & keywords for em dashes or forbidden provider names
    const metaText = [pkg.description ?? '', ...(pkg.keywords ?? [])].join(' ');
    if (metaText.includes('\u2014')) {
      errors.push(`[${spec.name}] Em dash found in package.json description/keywords`);
    }
    const metaHit = metaText.match(FORBIDDEN_PROSE_RE);
    if (metaHit) {
      errors.push(`[${spec.name}] Forbidden provider name "${metaHit[0]}" in package.json description/keywords`);
    }

    // Audit every packed file for em dashes (docs), forbidden prose names (docs), and secret leaks
    for (const filePath of walkFiles(pkgRoot)) {
      const relFile = path.relative(pkgRoot, filePath).replace(/\\/g, '/');
      if (!/\.(md|json|js|mjs|cjs|ts)$/i.test(relFile)) continue;
      const content = fs.readFileSync(filePath, 'utf8');

      if (/\.md$/i.test(relFile)) {
        if (content.includes('\u2014')) {
          errors.push(`[${spec.name}] Em dash found in ${relFile}`);
        }
        const scrubbedWireTokens = content.replaceAll("'multyverz-colyseus'", "'multyverz-ticket-aud'");
        const proseHit = scrubbedWireTokens.match(FORBIDDEN_PROSE_RE);
        if (proseHit) {
          errors.push(`[${spec.name}] Forbidden provider name "${proseHit[0]}" in ${relFile}`);
        }
      }

      const secretHit = content.match(FORBIDDEN_SECRET_RE);
      if (secretHit) {
        errors.push(`[${spec.name}] Forbidden secret/private-key pattern "${secretHit[0]}" in ${relFile}`);
      }
    }
  }

  if (checkedCount === 0) {
    errors.push(`No matching @multyverz/* tarballs found in ${tarballDir}`);
  }

  // Verify self-contained Bit workspace metadata when running inside the monorepo
  const bitWorkspacePath = path.resolve(process.cwd(), 'bit', 'workspace.jsonc');
  const bitBitmapPath = path.resolve(process.cwd(), 'bit', '.bitmap');
  if (!partial) {
    if (!fs.existsSync(bitWorkspacePath) || !fs.existsSync(bitBitmapPath)) {
      errors.push('[bit] Missing bit/workspace.jsonc or bit/.bitmap in monorepo');
    } else {
      const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      const bitWs = JSON.parse(stripComments(fs.readFileSync(bitWorkspacePath, 'utf8')));
      const nobleDep = bitWs['teambit.dependencies/dependency-resolver']?.policy?.dependencies?.['@noble/curves'];
      if (nobleDep !== '1.9.1') {
        errors.push(`[bit] Expected @noble/curves: "1.9.1" in bit/workspace.jsonc, got ${JSON.stringify(nobleDep)}`);
      }
      const bitmap = JSON.parse(stripComments(fs.readFileSync(bitBitmapPath, 'utf8')));
      for (const spec of EXPECTED_PACKAGES.filter((p) => p.bitBitmapKey)) {
        const entry = bitmap[spec.bitBitmapKey];
        if (!entry) {
          errors.push(`[bit] Missing ${spec.bitBitmapKey} in bit/.bitmap`);
          continue;
        }
        const effectiveScope = entry.scope || entry.defaultScope;
        if (effectiveScope !== spec.bitScope) {
          errors.push(`[bit] Expected scope ${spec.bitScope} on ${spec.bitBitmapKey}, got ${effectiveScope}`);
        }
        const stagedVer = entry.nextVersion?.version ?? entry.version;
        if (stagedVer !== spec.version) {
          errors.push(`[bit] Expected staged version ${spec.version} on ${spec.bitBitmapKey}, got ${stagedVer}`);
        }
      }
    }
  }

  if (errors.length > 0) {
    console.error(`TARBALL AUDIT FAILED (${errors.length} issue(s)):`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`TARBALL AUDIT PASSED across ${checkedCount} packed @multyverz/* archive(s) in ${tarballDir}`);
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

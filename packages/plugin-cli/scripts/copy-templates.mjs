/** Copies the reference games into `templates/`, so scaffolded projects always match tested code. */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const starters = {
  'mp-turn-table-v1': 'starter-turn-cards',
  'mp-realtime-arena-v1': 'starter-realtime-arena',
  'mp-social-stage-v1': 'starter-social-trivia',
}
const skip = new Set(['node_modules', 'dist', '.turbo'])
const versionOf = (name) =>
  JSON.parse(readFileSync(join(root, '..', name.replace('@multyverz/', ''), 'package.json'), 'utf8')).version

rmSync(join(root, 'templates'), { recursive: true, force: true })
mkdirSync(join(root, 'templates'))
for (const [template, starter] of Object.entries(starters)) {
  const target = join(root, 'templates', template)
  cpSync(join(root, '..', 'starters', starter), target, {
    recursive: true,
    filter: (source) => !skip.has(basename(source)),
  })
  const manifest = join(target, 'package.json')
  const pinned = readFileSync(manifest, 'utf8').replace(
    /"(@multyverz\/[^"]+)": "workspace:\^"/g,
    (_match, name) => `"${name}": "^${versionOf(name)}"`,
  )
  writeFileSync(manifest, pinned)
}

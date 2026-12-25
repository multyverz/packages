import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { build as esbuild, type BuildFailure, type BuildOptions } from 'esbuild'
import { CREATOR_MP_LIMITS } from '@multyverz/multiplayer-protocol'
import { createMatchEngine } from '@multyverz/multiplayer-rules-sdk'
import { findForbiddenApis, findNetworkApis } from './forbidden.js'
import { ProjectError, type MultiplayerProject } from './project.js'
import { loadSandboxedRules } from './sandbox.js'

export interface MultiplayerManifest {
  readonly schemaVersion: 1
  readonly pluginId: string
  readonly name: string
  readonly version: string
  readonly profile: string
  readonly capabilities: readonly string[]
  readonly clientSha256: string
  readonly rulesSha256: string
}

export interface MultiplayerBuild {
  readonly clientHtml: string
  readonly rulesSource: string
  readonly manifest: MultiplayerManifest
}

/** Studio stores the client inline, so the whole page has this budget. */
const MAX_CLIENT_HTML_BYTES = 32 * 1024

/** Written into the page itself, so that it stays offline wherever it is served from. */
const CLIENT_CSP_META =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; ` +
  `style-src 'unsafe-inline'; img-src data: blob:;">`

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')

async function bundle(options: BuildOptions) {
  try {
    const result = await esbuild({ bundle: true, write: false, metafile: true, logLevel: 'silent', target: 'es2020', ...options })
    return { text: result.outputFiles![0]!.text, metafile: result.metafile! }
  } catch (error) {
    const errors = (error as BuildFailure).errors
    if (!errors) throw error
    throw new ProjectError(
      errors.map(({ text, location }) => (location ? `${location.file}:${location.line} ${text}` : text)).join('\n'),
    )
  }
}

async function buildRules(project: MultiplayerProject): Promise<string> {
  const { text, metafile } = await bundle({
    entryPoints: [project.rulesPath],
    absWorkingDir: project.dir,
    format: 'esm',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    outfile: 'rules.bundle.mjs',
    // Drops esbuild's path comments, which would make the digest depend on where the project is.
    minifyWhitespace: true,
  })
  const output = Object.values(metafile.outputs)[0]!
  if (output.imports.length > 0) {
    throw new ProjectError(`Rules must not import ${output.imports.map((entry) => entry.path).join(', ')}`)
  }
  const bytes = Buffer.byteLength(text)
  const compressed = gzipSync(text).length
  if (bytes > CREATOR_MP_LIMITS.maxRulesBundleBytes || compressed > CREATOR_MP_LIMITS.maxRulesCompressedBytes) {
    throw new ProjectError(`rules.bundle.mjs is ${bytes} bytes (${compressed} compressed); the limits are 512 KB and 128 KB`)
  }
  const forbidden = findForbiddenApis(text)
  if (forbidden.length > 0) throw new ProjectError(`Rules must not use ${forbidden.join(', ')}`)
  await smokeTest(project, text)
  return text
}

/** Loads the bundle in the real sandbox and seats the minimum number of players. */
async function smokeTest(project: MultiplayerProject, source: string): Promise<void> {
  let sandbox
  try {
    sandbox = await loadSandboxedRules(source)
    const { rules } = sandbox
    if (rules.profile !== project.profile) {
      throw new Error(`Rules use ${rules.profile}, but plugin.config.json says ${project.profile}`)
    }
    const engine = createMatchEngine({ rules, serverSeedHex: '00'.repeat(32) })
    for (let seat = 1; seat <= rules.minPlayers; seat += 1) {
      const result = engine.apply({ type: 'join', playerId: `seat-${seat}`, displayName: `Player ${seat}` }, 0)
      if (!result.ok) throw new Error(`onPlayerJoin failed: ${result.detail ?? result.reason}`)
    }
  } catch (error) {
    throw new ProjectError(`Rules do not run in the room sandbox: ${(error as Error).message}`)
  } finally {
    sandbox?.dispose()
  }
}

const SCRIPT = /<script\b[^>]*\bsrc="([^"]+)"[^>]*>\s*<\/script>/g
const STYLESHEET = /<link\b(?=[^>]*\brel="stylesheet")[^>]*\bhref="([^"]+)"[^>]*>/g

/** Puts the policy first in <head>: a policy does not apply to what comes before it. */
function addPolicy(html: string): string {
  const page = html.replace(CLIENT_CSP_META, '')
  // Blank out comments of the same length, so that a <head> inside one is not matched.
  const visible = page.replace(/<!--[\s\S]*?-->/g, (comment) => ' '.repeat(comment.length))
  const head = /<head(?:\s[^>]*)?>/i.exec(visible)
  if (!head) throw new ProjectError('The game page needs a <head> element')
  const at = head.index + head[0].length
  if (/<(?:script|style|link|img)\b/i.test(visible.slice(0, at))) {
    throw new ProjectError('The game page must not load anything before <head>')
  }
  return `${page.slice(0, at)}\n    ${CLIENT_CSP_META}${page.slice(at)}`
}

const SCRIPT_BLOCK = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi

/** Checks the finished page: nothing left to load, no network APIs, and within the size budget. */
function checkClient(html: string): void {
  for (const [, attributes = '', code = ''] of html.matchAll(SCRIPT_BLOCK)) {
    if (/\bsrc\s*=/i.test(attributes)) {
      throw new ProjectError(`Could not inline <script${attributes}>. Write it as <script type="module" src="./src/client.ts"></script>`)
    }
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1]?.toLowerCase()
    if (type && type !== 'module' && !type.endsWith('javascript')) continue
    let found: string[]
    try {
      found = findNetworkApis(code, type === 'module' ? 'module' : 'script')
    } catch (error) {
      throw new ProjectError(`An inline script in the game page is not valid: ${(error as Error).message}`)
    }
    if (found.length > 0) throw new ProjectError(`The game page must not use ${found.join(', ')}: it has no network access`)
  }
  if (/<link\b[^>]*\brel\s*=\s*["']?stylesheet/i.test(html.replace(SCRIPT_BLOCK, ''))) {
    throw new ProjectError('Could not inline a stylesheet. Write it as <link rel="stylesheet" href="./src/style.css" />')
  }
  const bytes = Buffer.byteLength(html)
  if (bytes > MAX_CLIENT_HTML_BYTES) {
    throw new ProjectError(`dist/index.html is ${bytes} bytes; the limit is ${MAX_CLIENT_HTML_BYTES} (32 KiB)`)
  }
}

/** Inlines every script and stylesheet: the sandboxed frame is not allowed to load anything. */
async function buildClient(project: MultiplayerProject): Promise<string> {
  const base = dirname(project.clientPath)
  let html = addPolicy(readFileSync(project.clientPath, 'utf8'))

  const inline = async (pattern: RegExp, wrap: (code: string) => string) => {
    for (const match of [...html.matchAll(pattern)]) {
      const reference = match[1]!
      if (/^(https?:)?\/\//.test(reference)) throw new ProjectError(`The game page cannot load ${reference}: it has no network access`)
      const { text, metafile } = await bundle({
        entryPoints: [join(base, reference)],
        absWorkingDir: project.dir,
        format: 'iife',
        platform: 'browser',
        minify: true,
        outfile: 'client.out',
        loader: { '.ts': 'ts', '.tsx': 'tsx', '.css': 'css' },
      })
      const remote = Object.values(metafile.outputs)
        .flatMap((output) => output.imports)
        .find((entry) => entry.external && /^(https?:)?\/\//.test(entry.path))
      if (remote) throw new ProjectError(`${reference} cannot load ${remote.path}: the game page has no network access`)
      const rules = Object.keys(metafile.inputs).find((input) => resolve(project.dir, input) === project.rulesPath)
      if (rules) {
        throw new ProjectError(
          `${reference} imports ${relative(project.dir, project.rulesPath)}, which would send the rules and their ` +
            'secrets to every player. Move shared values into another file, or use "import type".',
        )
      }
      // A replacer function, because bundled code can contain "$&".
      html = html.replace(match[0], () => wrap(text.trimEnd()))
    }
  }
  await inline(STYLESHEET, (code) => `<style>${code.replace(/<\/style/gi, '<\\/style')}</style>`)
  await inline(SCRIPT, (code) => `<script>${code.replace(/<\/script/gi, '<\\/script')}</script>`)
  checkClient(html)
  return html
}

export async function buildMultiplayerProject(project: MultiplayerProject): Promise<MultiplayerBuild> {
  const [rulesSource, clientHtml] = await Promise.all([buildRules(project), buildClient(project)])
  return {
    rulesSource,
    clientHtml,
    manifest: {
      schemaVersion: 1,
      pluginId: project.pluginId,
      name: project.name,
      version: project.version,
      profile: project.profile,
      capabilities: project.capabilities,
      clientSha256: sha256(clientHtml),
      rulesSha256: sha256(rulesSource),
    },
  }
}

export function writeBuild(project: MultiplayerProject, build: MultiplayerBuild): string {
  const out = join(project.dir, 'dist')
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'index.html'), build.clientHtml)
  writeFileSync(join(out, 'rules.bundle.mjs'), build.rulesSource)
  writeFileSync(join(out, 'multiplayer.manifest.json'), `${JSON.stringify(build.manifest, null, 2)}\n`)
  return out
}

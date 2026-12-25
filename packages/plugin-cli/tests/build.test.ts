import { describe, expect, it } from 'vitest'
import { buildMultiplayerProject } from '../src/multiplayer/build.js'
import { findForbiddenApis, findNetworkApis } from '../src/multiplayer/forbidden.js'
import { loadMultiplayerProject } from '../src/multiplayer/project.js'
import { QUESTIONS } from '../../starters/starter-social-trivia/src/questions.js'
import { cardGameWith, starter } from './helpers.js'

const buildCopy = (edits: Parameters<typeof cardGameWith>[0]) =>
  buildMultiplayerProject(loadMultiplayerProject(cardGameWith(edits))!)
const inRules = (code: string) => ({
  'src/rules.ts': (source: string) => source.replace("if (intent.action === 'start') {", `${code}\n$&`),
})

describe('build', () => {
  it.each(['starter-turn-cards', 'starter-realtime-arena', 'starter-social-trivia'])('%s is self-contained', async (name) => {
    const { rulesSource, clientHtml, manifest } = await buildMultiplayerProject(starter(name))
    expect(rulesSource).not.toMatch(/\bimport\b/)
    expect(rulesSource).not.toMatch(/simulat|no_such_action|\/\/ /)
    expect(clientHtml).not.toMatch(/\bsrc=|\bhref=/)
    expect(clientHtml).toMatch(
      /<head>\s*<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:;">/,
    )
    expect(manifest.rulesSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('gives the same digests wherever the project is', async () => {
    const [original, copy] = [await buildMultiplayerProject(starter('starter-turn-cards')), await buildCopy({})]
    expect(copy.manifest).toEqual(original.manifest)
  })

  it('keeps the trivia answers out of the browser', async () => {
    const { rulesSource, clientHtml } = await buildMultiplayerProject(starter('starter-social-trivia'))
    for (const { prompt } of QUESTIONS) {
      expect(rulesSource).toContain(prompt)
      expect(clientHtml).not.toContain(prompt)
    }
  })

  it('refuses a client that bundles the rules', async () => {
    await expect(
      buildCopy({ 'src/client.ts': (s) => `import { TURN_SECONDS } from './rules'\nconsole.log(TURN_SECONDS)\n${s}` }),
    ).rejects.toThrow(/would send the rules/)
  })

  it('refuses forbidden APIs, Node modules, remote scripts and syntax errors', async () => {
    await expect(buildCopy(inRules('if (Date.now() < 0) return state'))).rejects.toThrow('Rules must not use Date')
    await expect(buildCopy({ 'src/rules.ts': (s) => `import { readFileSync } from 'node:fs'\nreadFileSync('x')\n${s}` })).rejects.toThrow(/node:fs/)
    await expect(buildCopy({ 'index.html': (s) => s.replace('./src/client.ts', 'https://cdn.example/x.js') })).rejects.toThrow(/no network access/)
    await expect(buildCopy({ 'src/rules.ts': (s) => `${s}\nconst = 1` })).rejects.toThrow(/src\/rules\.ts:\d+/)
  })

  it.each([
    ['fetch', "fetch('/x')"],
    ['fetch', "window['fetch']('/x')"],
    ['WebSocket', "new WebSocket('wss://x')"],
    ['XMLHttpRequest', 'new XMLHttpRequest()'],
    ['EventSource', "new self.EventSource('/x')"],
    ['navigator.sendBeacon', "navigator.sendBeacon('/x')"],
  ])('refuses %s in the client: %s', async (name, code) => {
    await expect(buildCopy({ 'src/client.ts': (s) => `${s}\n${code}` })).rejects.toThrow(`must not use ${name}`)
    const inline = (s: string) => s.replace('</body>', `<script>${code}</script></body>`)
    await expect(buildCopy({ 'index.html': inline })).rejects.toThrow(`must not use ${name}`)
  })

  it('refuses a page that is too large, has no head, or still loads something', async () => {
    const page = (edit: (html: string) => string) => buildCopy({ 'index.html': edit })
    await expect(page((s) => s.replace('</main>', `${'x'.repeat(32 * 1024)}</main>`))).rejects.toThrow(/limit is 32768/)
    await expect(page((s) => s.replace(/<\/?head>/g, ''))).rejects.toThrow(/needs a <head>/)
    await expect(page((s) => s.replace('<head>', '<!-- <head> --><script>1</script><head>'))).rejects.toThrow(/before <head>/)
    await expect(page((s) => s.replace('src="./src/client.ts"', "src='./src/client.ts'"))).rejects.toThrow(/Could not inline <script/)
    await expect(page((s) => s.replace('href="./src/style.css"', "href='./src/style.css'"))).rejects.toThrow(/Could not inline a stylesheet/)
    await expect(buildCopy({ 'src/style.css': (s) => `${s}\nbody { background: url(https://cdn.example/a.png) }` })).rejects.toThrow(/cannot load https/)
  })

  it('refuses rules that cannot start in the sandbox', async () => {
    await expect(
      buildCopy({ 'src/rules.ts': (s) => s.replace("phase: 'lobby',\n    round: 0", '$&, id: structuredClone({})') }),
    ).rejects.toThrow(/structuredClone/)
    await expect(buildCopy({ 'src/rules.ts': (s) => s.replace('maxPlayers: 8', 'maxPlayers: 9') })).rejects.toThrow(/Invalid player bounds/)
  })
})

describe('findForbiddenApis', () => {
  it('finds timers, page and Node globals', () => {
    const names = ['Buffer', 'EventSource', 'Worker', 'document', 'localStorage', 'navigator', 'process', 'require',
      'sessionStorage', 'setImmediate', 'setInterval', 'setTimeout', 'window']
    expect(findForbiddenApis(names.map((name) => `use(${name})`).join('\n'))).toEqual(names)
  })

  it('ignores harmless names in client code', () => {
    expect(findNetworkApis('const x = { fetch: 1 }; x.fetch; cache.fetch(); "WebSocket"')).toEqual([])
    expect(findNetworkApis('const { fetch: load } = window')).toEqual(['fetch'])
  })

  it('finds uses and ignores harmless names', () => {
    expect(findForbiddenApis('const f = fetch; Math["random"](); Math.random(); import("x"); new Function("")')).toEqual([
      'Function', 'Math.random', 'fetch', 'import()',
    ])
    expect(findForbiddenApis('const x = { Date: 1 }; x.Date; x.fetch; "eval"; // Date\nclass A { Date() {} }')).toEqual([])
  })
})

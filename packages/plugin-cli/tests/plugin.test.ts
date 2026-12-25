import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_TEMPLATES } from '../src/commands/templates.js'
import { createCommand, writePluginProject } from '../src/commands/create.js'
import { tempDir } from './helpers.js'

const answered: Record<string, unknown>[] = []
vi.mock('inquirer', () => ({
  default: {
    prompt: async (questions: { name: string; default?: unknown }[], given: Record<string, unknown>) => {
      answered.push(given)
      return { ...Object.fromEntries(questions.map((q) => [q.name, q.default])), ...given }
    },
  },
}))
vi.mock('../src/config.js', () => ({ getConfig: () => ({ serverURL: 'http://127.0.0.1:1', apiKey: '' }) }))

const cli = fileURLToPath(new URL('../bin/plugin-cli.mjs', import.meta.url))
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'))

/** Runs the CLI with its own home folder, so the developer's settings are never touched. */
const runIn = (cwd: string, home: string, ...args: string[]) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    execFile(process.execPath, [cli, ...args], { cwd, env: { ...process.env, HOME: home, USERPROFILE: home } }, (error, out, err) =>
      resolve({ code: error ? Number(error.code) : 0, output: out + err }))
  })

describe('create', () => {
  const start = process.cwd()
  afterEach(() => process.chdir(start))

  it('uses the name and template from the command line', async () => {
    process.chdir(tempDir())
    await createCommand('My App', { template: 'vue' })
    expect(answered.at(-1)).toEqual({ name: 'My App', template: 'vue' })
    expect(json('my-app/plugin.config.json')).toMatchObject({ name: 'My App', registered: false })
    expect(existsSync('my-app/src/App.vue')).toBe(true)
    await expect(createCommand('my-app')).rejects.toThrow(/already exists/)
    await createCommand('../evil')
    expect(existsSync('evil/package.json')).toBe(true)
    await expect(createCommand('../..')).rejects.toThrow(/letter or digit/)
  })

  it.each(PLUGIN_TEMPLATES)('%s is a complete project', (template) => {
    const dir = tempDir()
    writePluginProject(dir, template, { name: '<b>"Fun" & Games</b>' })
    const { scripts, dependencies, devDependencies } = json(join(dir, 'package.json'))
    expect(scripts.dev).toBe('vite')
    expect(devDependencies.vite).toBeTruthy()
    expect(dependencies['@multyverz/plugin-sdk']).toBeTruthy()
    const html = readFileSync(join(dir, 'index.html'), 'utf8')
    expect(html).toContain('<title>&lt;b&gt;&quot;Fun&quot; &amp; Games&lt;/b&gt;</title>')
    const entry = /src="\/([^"]+)"/.exec(html)![1]!
    expect(readFileSync(join(dir, entry), 'utf8')).toContain("import MultyverzPlugin from '@multyverz/plugin-sdk'")
    expect(readFileSync(join(dir, 'vite.config.ts'), 'utf8')).toContain("base: './'")
    // Every package that the project imports is declared.
    const declared = Object.keys({ ...dependencies, ...devDependencies })
    for (const file of ['vite.config.ts', entry]) {
      for (const [, name] of readFileSync(join(dir, file), 'utf8').matchAll(/from '((?:@[^/']+\/)?[^./'][^/']*)/g)) {
        expect(declared).toContain(name)
      }
    }
  })
})

describe('config', () => {
  it('never prints a secret and keeps the file private', async () => {
    const home = tempDir()
    const set = await runIn(home, home, 'config', 'set', 'api-key', 'super-secret-1234')
    expect(set.output).toContain('***1234')
    expect((await runIn(home, home, 'config', 'set', 'api-key', 'tiny')).output).not.toContain('tiny')
    await runIn(home, home, 'config', 'set', 'api-key', 'super-secret-1234')
    await runIn(home, home, 'config', 'set', 'server', 'https://registry.example/')
    const get = await runIn(home, home, 'config', 'get')
    expect(set.output + get.output).not.toContain('super-secret')
    expect(get.output).toMatch(/registry\.example\n/)
    const path = join(home, '.multyverz', 'plugin-cli.json')
    expect(json(path)).toEqual({ apiKey: 'super-secret-1234', serverURL: 'https://registry.example' })
    // Windows has no POSIX modes.
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(statSync(join(home, '.multyverz')).mode & 0o777).toBe(0o700)
    }
  })

  it('honors PLUGIN_CLI_SERVER_URL and PLUGIN_CLI_API_KEY environment overrides', async () => {
    const home = tempDir()
    const envGet = await new Promise<{ code: number; output: string }>((resolve) => {
      execFile(
        process.execPath,
        [cli, 'config', 'get'],
        {
          cwd: home,
          env: {
            ...process.env,
            HOME: home,
            USERPROFILE: home,
            PLUGIN_CLI_SERVER_URL: 'https://ci-registry.example/',
            PLUGIN_CLI_API_KEY: 'ci-secret-token-9876',
          },
        },
        (error, out, err) => resolve({ code: error ? Number(error.code) : 0, output: out + err }),
      )
    })
    expect(envGet.code).toBe(0)
    expect(envGet.output).toContain('https://ci-registry.example')
    expect(envGet.output).toContain('***9876')
    expect(envGet.output).not.toContain('ci-secret-token')
  })
})

describe('publish', () => {
  let server: Server | undefined
  afterEach(() => server?.close())

  /** A registry that behaves like @multyverz/plugin-server. `flatten` copies older versions, which drop folders. */
  async function setup({ flatten = false, build = true, registered = false } = {}) {
    const calls: string[] = []
    const bodies: string[] = []
    let files: string[] = []
    server = createServer(async (request, response) => {
      let body = ''
      for await (const chunk of request) body += chunk
      calls.push(`${request.method} ${request.url}`)
      bodies.push(body)
      const { port } = server!.address() as AddressInfo
      const send = (data: unknown, code = 200) => response.writeHead(code).end(JSON.stringify({ success: code < 400, data, error: 'nope' }))
      const asset = /^\/assets\/new-id\/[^/]+\/(.*)$/.exec(request.url!)
      if (asset) return send(null, files.includes(asset[1] || 'index.html') ? 200 : 404)
      if (request.url === '/v2/plugins') return send({ id: 'new-id' }, 201)
      if (request.url === '/v2/plugins/new-id') return send({})
      if (request.url === '/v2/plugins/new-id/publish') {
        const uploaded = [...body.matchAll(/name="files"; filename="([^"]+)"/g)].map((match) => match[1]!)
        if (uploaded.length) files = flatten ? uploaded.map((file) => file.split('/').at(-1)!) : uploaded
        const version = /name="version"\r\n\r\n([^\r]+)/.exec(body)?.[1] ?? JSON.parse(body).version
        const baseURL = uploaded.length ? `http://127.0.0.1:${port}/assets/new-id/${version}` : 'https://mine.example'
        return send({ pluginId: 'new-id', version, baseURL })
      }
      send(null, 404)
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const [home, dir] = [tempDir(), tempDir()]
    await runIn(home, home, 'config', 'set', 'server', url)
    writePluginProject(dir, 'vanilla', {
      name: 'App', version: '1.0.0', pluginId: registered ? 'new-id' : 'local', registered, baseURL: 'https://mine.example',
      files: { include: ['dist/**/*'], exclude: ['**/*.map'] },
    })
    if (build) {
      mkdirSync(join(dir, 'dist/img'), { recursive: true })
      for (const file of ['index.html', 'app.js', 'app.js.map', 'img/a.svg']) writeFileSync(join(dir, 'dist', file), 'x')
    }
    return { dir, url, calls, bodies, publish: (...args: string[]) => runIn(dir, home, 'publish', ...args), config: () => json(join(dir, 'plugin.config.json')) }
  }

  it('registers a new plugin, uploads dist/ and points the registry at a URL that loads', async () => {
    const { publish, config, url, calls, bodies } = await setup()
    const { code, output } = await publish('--version', '1.2.0')
    expect(output).toContain('Live at')
    expect(code).toBe(0)
    expect(config()).toMatchObject({ pluginId: 'new-id', registered: true, version: '1.2.0', baseURL: `${url}/assets/new-id/1.2.0/` })
    expect(calls.slice(0, 2)).toEqual(['POST /v2/plugins', 'POST /v2/plugins/new-id/publish'])
    expect(calls).toContain('HEAD /assets/new-id/1.2.0/img/a.svg')
    expect(calls.join()).not.toContain('.map')
    expect(calls.at(-1)).toBe('PUT /v2/plugins/new-id')
    expect(JSON.parse(bodies.at(-1)!)).toEqual({ baseURL: `${url}/assets/new-id/1.2.0/` })
  })

  it('fails when there is no build, before it changes the registry', async () => {
    const { publish, calls } = await setup({ build: false })
    const { code, output } = await publish()
    expect([code, calls]).toEqual([1, []])
    expect(output).toMatch(/npm run build[\s\S]*--no-upload/)
  })

  it('--no-upload keeps a self-hosted URL', async () => {
    const { publish, config, calls } = await setup({ registered: true })
    expect((await publish('--no-upload')).code).toBe(0)
    expect(calls).toEqual(['POST /v2/plugins/new-id/publish'])
    expect(config().baseURL).toBe('https://mine.example')
  })

  it('fails when the registry does not serve every file', async () => {
    const { publish, config } = await setup({ flatten: true, registered: true })
    const { code, output } = await publish()
    expect(code).toBe(1)
    expect(output).toContain('does not serve img/a.svg')
    expect(config().baseURL).toBe('https://mine.example')
  })
})

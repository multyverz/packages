// @vitest-environment node
import { once } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp } from '../src/index'
import { LocalStorageAdapter, S3StorageAdapter, createStorageAdapter } from '../src/storage'
import { assetPath } from '../src/paths'

const request = globalThis.fetch
const calls: { path: string; args: Record<string, unknown> }[] = []
const doc = { _id: 'abc', _creationTime: 0, orgId: 'owner', version: '1' }

beforeEach(() => {
  vi.stubEnv('CONVEX_URL', 'https://example.invalid')
  vi.stubEnv('CONVEX_SERVER_SECRET', 'secret')
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('SKIP_AUTH', 'true')
  vi.stubEnv('API_KEY_SECRET', 'local')
  calls.length = 0
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { path, args } = JSON.parse(String(init.body))
    calls.push({ path, args })
    const value = path === 'apiKeys:getByKeyHash' ? { orgId: 'other', revokedAt: null }
      : path === 'plugins:getByOrg' ? [] : doc
    return Response.json({ status: 'success', value })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function serve() {
  const server = createApp().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  return {
    close: () => { server.close() },
    call: (method: string, path: string, body?: FormData | string, token = 'local') =>
      request('http://127.0.0.1:' + address.port + path, {
        method, body: body ?? null, headers: {
          Authorization: 'Bearer ' + token,
          ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}),
        },
      }),
  }
}

it('requires backend configuration at startup', () => {
  for (const key of ['CONVEX_URL', 'CONVEX_SERVER_SECRET']) {
    const previous = process.env[key]
    vi.stubEnv(key, undefined)
    expect(createApp).toThrow(key)
    vi.stubEnv(key, previous)
  }
})

it('denies all seven cross-tenant operations before any plugin mutation', async ({ onTestFinished }) => {
  const { call, close } = await serve()
  onTestFinished(close)
  for (const [method, suffix] of [
    ['GET', ''], ['PUT', ''], ['DELETE', ''], ['POST', '/publish'],
    ['POST', '/presets/p'], ['DELETE', '/presets/p'], ['POST', '/dev'],
  ] as const) {
    expect((await call(method, '/v2/plugins/abc' + suffix)).status).toBe(404)
  }
  expect(calls.filter(c => c.path === 'plugins:getByStringId')).toHaveLength(7)
  expect(calls.every(c => ['apiKeys:getByKeyHash', 'apiKeys:updateLastUsed', 'plugins:getByStringId'].includes(c.path))).toBe(true)
  expect(calls.every(c => c.args.serverSecret === 'secret')).toBe(true)
})

it('uses the static development token and forwards optional boolean filters', async ({ onTestFinished }) => {
  vi.stubEnv('NODE_ENV', 'development')
  vi.stubEnv('SKIP_AUTH', 'false')
  vi.stubEnv('DEFAULT_ORG_ID', 'owner')
  const { call, close } = await serve()
  onTestFinished(close)
  expect((await call('GET', '/v2/plugins/abc', undefined, 'bad')).status).toBe(401)
  expect((await call('GET', '/v2/plugins/abc')).status).toBe(200)
  for (const query of ['', '?published=false', '?published=true']) {
    expect((await call('GET', '/v2/plugins/user' + query)).status).toBe(200)
  }
  expect(calls.filter(c => c.path === 'plugins:getByOrg').map(c => c.args.published)).toEqual([undefined, false, true])
  expect((await call('GET', '/v2/plugins/user?published=maybe')).status).toBe(400)
})

it('rejects traversal before asset lookup, metadata updates or file writes', async ({ onTestFinished }) => {
  vi.stubEnv('NODE_ENV', 'development')
  const { call, close } = await serve()
  onTestFinished(close)
  for (const path of ['/v2/plugins/..%2Fx', '/assets/..%2Fa/1/file', '/assets/abc/..%5C/file', '/assets/abc/1/a%2F..%2Fx', '/assets/abc/1/x%00']) {
    expect((await call('GET', path)).status).toBe(400)
  }
  for (const version of ['.', '..', 'x'.repeat(65), '../x', 'a/b', null]) {
    expect((await call('POST', '/v2/plugins/abc/publish', JSON.stringify({ version }))).status).toBe(400)
  }
  const form = new FormData()
  form.append('files', new Blob(['x']), 'dir/../file')
  expect((await call('POST', '/v2/plugins/abc/publish', form)).status).toBe(400)
  expect(calls.every(c => c.path === 'plugins:getByStringId')).toBe(true)
  expect(assetPath('///images//./logo.png')).toBe('images/logo.png')
  expect(assetPath('a\\b')).toBeNull()
})

it('contains all local storage operations and requires STORAGE_PUBLIC_URL on S3/R2', async () => {
  const storage = new LocalStorageAdapter('.', 'http://localhost:3001/')
  expect(storage.publicUrl('abc/1.0.0')).toBe('http://localhost:3001/assets/abc/1.0.0')
  await expect(storage.get('../outside')).rejects.toThrow('Invalid storage key')
  await expect(storage.put('../outside', Buffer.alloc(0))).rejects.toThrow('Invalid storage key')
  await expect(storage.delete('../outside')).rejects.toThrow('Invalid storage key')

  vi.stubEnv('STORAGE_ADAPTER', 'r2')
  vi.stubEnv('STORAGE_PUBLIC_URL', '')
  expect(createStorageAdapter).toThrow('STORAGE_PUBLIC_URL')

  vi.stubEnv('STORAGE_PUBLIC_URL', 'https://cdn.plugins.example/')
  const s3 = createStorageAdapter()
  expect(s3).toBeInstanceOf(S3StorageAdapter)
  expect(s3.publicUrl('abc/1.0.0')).toBe('https://cdn.plugins.example/abc/1.0.0')
})

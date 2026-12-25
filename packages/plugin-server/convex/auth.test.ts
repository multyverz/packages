/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from './_generated/api'
import schema from './schema'

const modules = import.meta.glob('./**/*.ts')
const serverSecret = 'backend-only'
const plugin = {
  orgId: 'a', name: 'demo', description: null, picture: null, baseUrl: 'https://example.org',
  devUrl: null, version: '1', published: false, isPrivate: false, staggered: false, tags: [], type: 'plugin',
}

afterEach(() => vi.unstubAllEnvs())

it('requires a secret even on direct calls, and fails closed without configuration', async () => {
  const t = convexTest(schema, modules)
  vi.stubEnv('CONVEX_SERVER_SECRET', undefined)
  await expect(t.query(api.plugins.getByOrg, { orgId: 'a', serverSecret })).rejects.toThrow('Unauthorized Convex caller')
  vi.stubEnv('CONVEX_SERVER_SECRET', serverSecret)
  // @ts-expect-error Simulate a caller omitting the mandatory argument.
  await expect(t.query(api.plugins.getByOrg, { orgId: 'a' })).rejects.toThrow(/serverSecret/)
})

it('rejects unauthorized reads and writes across every backend module', async () => {
  vi.stubEnv('CONVEX_SERVER_SECRET', serverSecret)
  const t = convexTest(schema, modules)
  const id = await t.run(ctx => ctx.db.insert('plugins', plugin))
  const bad = { serverSecret: 'backend-onlY' }
  const preset = { ...bad, pluginId: id, presetId: 'p' }
  const calls = [
    () => t.query(api.plugins.getByOrg, { orgId: 'a', serverSecret: 'backend-only-extra' }),
    () => t.query(api.plugins.getByStringId, { ...bad, id }),
    () => t.query(api.plugins.getById, { ...bad, id }),
    () => t.mutation(api.plugins.create, { ...bad, ...plugin }),
    () => t.mutation(api.plugins.update, { ...bad, id }),
    () => t.mutation(api.plugins.remove, { ...bad, id }),
    () => t.query(api.presets.getByPreset, { ...bad, presetId: 'p' }),
    () => t.mutation(api.presets.upsert, { ...preset, accessControl: 'VIEW_ONLY' }),
    () => t.mutation(api.presets.remove, preset),
    () => t.query(api.assets.getAsset, { ...bad, pluginId: id, version: '1', filePath: 'a' }),
    () => t.mutation(api.assets.insertAssets, { ...bad, assets: [] }),
    () => t.query(api.apiKeys.getByKeyHash, { ...bad, keyHash: 'x' }),
    () => t.mutation(api.apiKeys.updateLastUsed, { ...bad, keyHash: 'x', lastUsed: 'now' }),
  ]
  for (const call of calls) await expect(call()).rejects.toThrow('Unauthorized Convex caller')
})

it('lists drafts and releases only for the selected tenant and never stores credentials', async () => {
  vi.stubEnv('CONVEX_SERVER_SECRET', serverSecret)
  const t = convexTest(schema, modules)
  const draft = await t.mutation(api.plugins.create, { ...plugin, serverSecret })
  expect(draft).not.toHaveProperty('serverSecret')
  await t.mutation(api.plugins.update, { serverSecret, id: draft!._id, name: 'draft' })
  await t.mutation(api.presets.upsert, { serverSecret, pluginId: draft!._id, presetId: 'p', accessControl: 'FULL_ACCESS' })
  await t.mutation(api.plugins.create, { ...plugin, serverSecret, published: true })
  await t.mutation(api.plugins.create, { ...plugin, serverSecret, orgId: 'b' })
  const args = { orgId: 'a', serverSecret }
  expect(await t.query(api.plugins.getByOrg, args)).toHaveLength(2)
  for (const published of [true, false]) {
    expect(await t.query(api.plugins.getByOrg, { ...args, published })).toMatchObject([{ orgId: 'a', published }])
  }
})

import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import * as sdk from '../dist/index.mjs'

const HOST = 'https://host.example'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let onMessage
let sent
let parent

beforeEach(() => {
  onMessage = new Set()
  sent = []
  parent = { postMessage: (message, target) => sent.push({ ...message, target }) }
  globalThis.window = {
    parent, name: 'from-name', location: { search: '?pluginId=board' },
    addEventListener: (_type, fn) => onMessage.add(fn),
    removeEventListener: (_type, fn) => onMessage.delete(fn),
  }
})

const say = (message, { origin = HOST, source = parent } = {}) => {
  const data = { _multyverz: true, pluginId: 'board', ...message }
  for (const fn of [...onMessage]) fn({ data, origin, source })
}
const INIT = {
  type: 'PLUGIN_INIT', viewId: 'v1', authToken: 't', meetingId: 'm', selfPeerId: 'p1', selfName: 'One', enabledBy: 'p1',
  roomName: 'r', peers: [{ id: 'p2', name: 'Two', isHost: false }],
}
async function start(options) {
  const promise = sdk.default.init(options)
  say(INIT)
  return promise
}
const ready = () => sent.filter((m) => m.type === 'PLUGIN_READY')

test('exports one class under every name', () => {
  assert.equal(sdk.MultyverzPlugin, sdk.default)
  assert.equal(sdk.W3Plugin, sdk.default)
})

test('finds the plugin id in the URL before window.name', async () => {
  for (const [search, id] of [['?id=c&plugin_id=b&pluginId=a', 'a'], ['?id=c&plugin_id=b', 'b'], ['?id=c', 'c'], ['', 'from-name']]) {
    window.location.search = search
    sent.length = 0
    const promise = sdk.default.init({ timeoutMs: 1 })
    assert.equal(ready()[0].pluginId, id)
    await assert.rejects(promise, /did not answer within 1 ms/)
  }
  assert.equal(onMessage.size, 0)
})

test('announces itself until the host answers', async () => {
  const promise = sdk.default.init()
  await sleep(600)
  const count = ready().length
  assert.ok(count >= 2 && count <= 4, `${count} announcements`)
  say(INIT)
  const plugin = await promise
  await sleep(300)
  assert.equal(ready().length, count)
  plugin.destroy()
  assert.equal(onMessage.size, 0)
})

test('a close before init stops the announcements and rejects', async () => {
  const promise = sdk.default.init()
  say({ type: 'PLUGIN_CLOSE' })
  await assert.rejects(promise, /closed the plugin/)
  await sleep(300)
  assert.equal(ready().length, 1)
})

test('learns its id from the host when it has none', async () => {
  window.location.search = window.name = ''
  assert.equal((await start()).id, 'board')
})

test('accepts messages only from the host window, origin, plugin and view', async () => {
  const promise = sdk.default.init()
  say(INIT, { source: {} })
  say({ ...INIT, pluginId: 'other' })
  say({ type: 'PLUGIN_DATA', eventName: 'x' })
  say(INIT)
  const plugin = await promise
  const heard = []
  plugin.on('x', (data) => heard.push(data))
  const data = { type: 'PLUGIN_DATA', viewId: 'v1', eventName: 'x' }
  say({ ...data, data: 'origin' }, { origin: 'https://evil.example' })
  say({ ...data, data: 'source' }, { source: {} })
  say({ ...data, data: 'plugin', pluginId: 'other' })
  say({ ...data, data: 'view', viewId: 'v2' })
  say({ ...data, data: 'ok' })
  assert.deepEqual(heard, ['ok'])
  plugin.emit('y')
  assert.equal(ready()[0].target, '*')
  assert.equal(sent.at(-1).target, HOST)
})

test('hostOrigin rejects another host and is used from the first message', async () => {
  const promise = sdk.default.init({ hostOrigin: `${HOST}/path` })
  assert.equal(ready()[0].target, HOST)
  say({ ...INIT, meetingId: 'evil' }, { origin: 'https://evil.example' })
  say(INIT)
  assert.equal((await promise).meetingId, 'm')
})

test('ready can be observed early and late, once each', async () => {
  const calls = []
  const plugin = await start({ onReady: (p) => { calls.push('option'); p.on('ready', () => calls.push('early')) } })
  plugin.on('ready', () => calls.push('late'))
  plugin.once('ready', () => calls.push('once'))
  const removed = () => calls.push('removed')
  plugin.on('ready', removed).off('ready', removed)
  await sleep(5)
  assert.deepEqual(calls, ['option', 'early', 'late', 'once'])
})

test('participant events update the roster', async () => {
  const plugin = await start()
  const heard = []
  plugin.room.on('peerJoined', (peer) => heard.push(peer.id))
  plugin.room.on('peerLeft', (peer) => heard.push(`-${peer.id}`))
  const relay = (eventName, data) => say({ type: 'PLUGIN_DATA', viewId: 'v1', eventName, data })
  relay('peerJoined', { id: 'p3', name: 'Three', isHost: false })
  relay('peerLeft', { id: 'p2' })
  assert.deepEqual(heard, ['p3', '-p2'])
  assert.deepEqual((await plugin.room.getPeers()).map((p) => p.id), ['p3'])
})

test('deleted keys leave the store', async () => {
  const plugin = await start()
  const [store, same] = await Promise.all([
    plugin.stores.populate('s'),
    plugin.stores.populate('s'),
    say({ type: 'STORE_DATA', storeName: 's', data: { a: 1, b: 2, c: 3, stale: undefined } }),
  ])
  assert.equal(store, same)
  assert.equal(store.get('toString'), undefined)
  const seen = []
  store.subscribeAll((key, value) => seen.push([key, value]))
  store.delete('a')
  say({ type: 'STORE_UPDATE', storeName: 's', key: 'b', value: undefined, fromPeerId: 'p2' })
  assert.deepEqual(Object.keys(store.getAll()), ['c'])
  store.clear()
  assert.deepEqual(Object.keys(store.getAll()), [])
  assert.deepEqual(seen, [['a', undefined], ['b', undefined], ['c', undefined]])
  assert.deepEqual(sent.filter((m) => m.type === 'STORE_UPDATE').map((m) => m.key), ['a', 'c'])
})

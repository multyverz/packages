import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import * as core from '../dist/index.mjs'

const record = {
  id: 'board', name: 'Board', description: '', picture: '', baseURL: 'https://plugins.example/board/', organizationId: 'org',
  published: true, private: false, staggered: false, tags: [], type: 'plugin', createdAt: '', updatedAt: '',
}
const config = { serverURL: 'https://registry.example', apiKey: 'session', orgId: 'org-1' }

let onMessage
let requests
let respond
beforeEach(() => {
  onMessage = new Set()
  requests = []
  respond = () => Response.json({ success: true, data: [record] })
  globalThis.window = {
    location: { href: 'https://host.example/room' },
    addEventListener: (_type, fn) => onMessage.add(fn),
    removeEventListener: (_type, fn) => onMessage.delete(fn),
  }
  globalThis.fetch = async (url, init) => { requests.push({ url, ...init }); return respond() }
  console.warn = () => {}
})

function emitter() {
  const all = {}
  return {
    all,
    on: (name, fn) => (all[name] ??= new Set()).add(fn),
    off: (name, fn) => all[name]?.delete(fn),
    fire: (name, ...args) => all[name]?.forEach((fn) => fn(...args)),
  }
}

function meetingFor(id) {
  const sent = []
  const joined = { ...emitter(), toArray: () => [{ id: 'p2', name: 'Two' }] }
  const participants = { ...emitter(), joined, broadcastMessage: (...args) => sent.push(args) }
  return { self: { id, name: id }, meta: { meetingId: 'm', roomName: 'r' }, participants, __authToken: 'TOKEN', sent }
}

function mount(plugin, { sandbox = null, viewId } = {}) {
  const got = []
  const contentWindow = { postMessage: (message, target) => got.push({ ...message, target }) }
  plugin.addPluginView({ contentWindow, getAttribute: () => sandbox }, viewId)
  const origin = sandbox === null ? 'https://plugins.example' : 'null'
  const say = (message, from = origin, source = contentWindow) => {
    const data = { _multyverz: true, pluginId: 'board', ...message }
    for (const fn of [...onMessage]) fn({ data, origin: from, source })
  }
  return { got, say, of: (type) => got.filter((m) => m.type === type) }
}

async function room(id = 'p1', extra = {}) {
  const meeting = meetingFor(id)
  const manager = await core.patchMeeting(meeting, { ...config, ...extra })
  const plugin = meeting.plugins.all.find(() => true)
  const events = []
  for (const name of ['enabled', 'closed']) plugin.on(name, () => events.push(`${name}:${meeting.plugins.active.length}`))
  const receive = (type, payload) => meeting.participants.fire('broadcastedMessage', { type, payload })
  return { meeting, manager, plugin, events, receive }
}

test('sends the organization header only when it is set', async () => {
  await core.fetchPluginsFromServer(config)
  await core.fetchPluginsFromServer({ ...config, orgId: '' })
  assert.equal(requests[0].headers['X-Org-Id'], 'org-1')
  assert.ok(!('X-Org-Id' in requests[1].headers))
  assert.equal((await room()).plugin.orgId, 'org-1')
})

test('a malformed or failed registry response leaves the lists empty', async () => {
  for (const make of [() => Response.json(null), () => Response.json({ data: {} }), () => new Response('<html>'), () => new Response('', { status: 500 })]) {
    respond = make
    await assert.rejects(core.fetchPluginsFromServer(config))
    const meeting = meetingFor('p1')
    await core.patchMeeting(meeting, config)
    assert.equal(meeting.plugins.all.length, 0)
  }
})

test('remote activation and deactivation act like local ones, once per transition', async () => {
  const { plugin, events, receive, meeting } = await room()
  receive('W3_PLUGIN_ACTIVATE', { pluginId: 'board', enabledBy: 'p2', fromPeerId: 'p2' })
  receive('W3_PLUGIN_ACTIVATE', { pluginId: 'board', enabledBy: 'p2', fromPeerId: 'p2' })
  assert.equal(plugin.enabledBy, 'p2')
  const view = mount(plugin)
  receive('W3_PLUGIN_DEACTIVATE', { pluginId: 'board', fromPeerId: 'p2' })
  receive('W3_PLUGIN_DEACTIVATE', { pluginId: 'board', fromPeerId: 'p2' })
  assert.deepEqual(events, ['enabled:1', 'closed:0'])
  assert.equal(view.of('PLUGIN_CLOSE').length, 1)
  assert.equal(plugin.iframes.size, 0)
  assert.equal(onMessage.size, 0)
  assert.equal(meeting.sent.length, 0)
})

test('a broadcast echoed to its sender is ignored', async () => {
  const { plugin, events, receive, meeting } = await room()
  await plugin.activate()
  await plugin.deactivate()
  for (const [type, payload] of meeting.sent) receive(type, payload)
  assert.deepEqual(events, ['enabled:1', 'closed:0'])
})

test('a normal iframe gets the token at its exact origin, and other origins are ignored', async () => {
  const { plugin } = await room()
  const view = mount(plugin)
  view.say({ type: 'PLUGIN_READY' }, 'https://evil.example')
  view.say({ type: 'PLUGIN_READY' }, 'null')
  view.say({ type: 'PLUGIN_READY' }, 'https://plugins.example', {})
  assert.equal(view.got.length, 0)
  view.say({ type: 'PLUGIN_READY', pluginId: '' })
  assert.equal(view.got[0].authToken, 'TOKEN')
  plugin.sendData({ eventName: 'x' })
  assert.deepEqual(new Set(view.got.map((m) => m.target)), new Set(['https://plugins.example']))
})

test('an opaque iframe gets no token unless the host opts in', async () => {
  for (const allowOpaqueAuthToken of [false, true]) {
    const { plugin } = await room('p1', { allowOpaqueAuthToken })
    const view = mount(plugin, { sandbox: 'allow-scripts' })
    view.say({ type: 'PLUGIN_READY' }, 'https://plugins.example')
    assert.equal(view.got.length, 0)
    view.say({ type: 'PLUGIN_READY' })
    assert.equal(view.got[0].target, '*')
    assert.equal(view.got[0].authToken, allowOpaqueAuthToken ? 'TOKEN' : '')
  }
  const { plugin } = await room()
  assert.equal(mount(plugin, { sandbox: 'allow-scripts allow-same-origin' }).got.length, 0)
})

test('events reach only the addressed participants', async () => {
  const [a, b, c] = [await room('p1'), await room('p2'), await room('p3')]
  const heard = []
  for (const r of [a, b, c]) r.plugin.on('ping', (data) => heard.push([r.meeting.self.id, data]))
  const [viewA, viewB, viewC] = [a, b, c].map((r) => mount(r.plugin))
  const sibling = mount(a.plugin, { viewId: 'second' })
  viewB.say({ type: 'PLUGIN_READY' })

  viewA.say({ type: 'PLUGIN_EVENT', eventName: 'ping', data: 0, viewId: 'plugin-main' })
  assert.deepEqual(heard.splice(0), [['p1', 0]])
  assert.equal(a.meeting.sent.length, 0)
  assert.equal(sibling.got.length, 0)

  viewA.say({ type: 'PLUGIN_EVENT', eventName: 'ping', data: 1, viewId: 'plugin-main', targetPeerIds: ['p2'] })
  const [[type, payload, target]] = a.meeting.sent
  assert.deepEqual(target, { participantIds: ['p2'] })
  b.receive(type, payload)
  c.receive(type, payload)
  assert.deepEqual(heard.splice(0), [['p2', 1]])
  assert.equal(viewB.of('PLUGIN_DATA')[0].eventName, 'ping')
  assert.equal(viewC.got.length, 0)

  viewA.say({ type: 'PLUGIN_EVENT', eventName: 'ping', data: 2, viewId: 'plugin-main', targetPeerIds: ['p1'] })
  assert.deepEqual(heard, [['p1', 2]])
  assert.equal(sibling.of('PLUGIN_DATA').length, 1)
  assert.equal(viewA.of('PLUGIN_DATA').length, 0)
})

test('plugin requests become host events, and plugins cannot fake lifecycle events', async () => {
  const { plugin, manager, events } = await room()
  const view = mount(plugin)
  const heard = []
  const names = ['host:enableForUser', 'host:disableForUser', 'host:enableForAll', 'host:disableForAll', 'host:sendChatMessage']
  for (const name of names) {
    plugin.on(name, (request) => heard.push(['plugin', name, request]))
    manager.on(name, (request) => heard.push(['manager', name, request]))
  }
  const say = (eventName, data) => view.say({ type: 'PLUGIN_EVENT', eventName, data })
  say('__enableForUser', { peerId: 'p2' })
  say('__disableForUser', { peerId: 'p2' })
  say('__enableForAll', {})
  say('__disableForAll', {})
  say('__sendChatMessage', { type: 'text', message: 'hi' })
  assert.deepEqual(heard.map(([who, name]) => `${who} ${name}`), names.flatMap((name) => [`plugin ${name}`, `manager ${name}`]))
  assert.deepEqual(heard[0][2], { pluginId: 'board', viewId: 'plugin-main', peerId: 'p2' })
  assert.deepEqual(heard[9][2].message, { type: 'text', message: 'hi' })
  heard.length = 0
  for (const name of ['enabled', 'closed', 'host:enableForAll', '__other']) say(name)
  say('__enableForUser', {})
  assert.deepEqual([heard, events], [[], []])
})

test('participant changes reach initialized views until the view is removed', async () => {
  const { plugin, meeting } = await room()
  const view = mount(plugin)
  const { joined } = meeting.participants
  joined.fire('participantJoined', { id: 'early' })
  view.say({ type: 'PLUGIN_READY' })
  joined.fire('participantJoined', { id: 'p3', name: 'Three' })
  joined.fire('participantLeft', { id: 'p2' })
  assert.deepEqual(view.of('PLUGIN_DATA').map((m) => [m.eventName, m.data.id]), [['peerJoined', 'p3'], ['peerLeft', 'p2']])
  plugin.removePluginView()
  assert.equal(joined.all.participantJoined.size + joined.all.participantLeft.size, 0)
})

test('deleted keys leave the snapshot, locally and remotely', async () => {
  const { manager, receive } = await room()
  const { storeSync } = manager
  const snapshot = () => storeSync.getStoreSnapshot('board', 's')
  storeSync.applyUpdate('board', 's', 'a', 1, 'p1')
  storeSync.applyUpdate('board', 's', 'b', null, 'p1')
  storeSync.applyUpdate('board', 's', 'a', undefined, 'p1')
  assert.deepEqual(Object.entries(snapshot()), [['b', null]])
  // JSON transports drop an undefined value altogether.
  receive('W3_STORE_UPDATE', { pluginId: 'board', storeName: 's', key: 'b', fromPeerId: 'p2' })
  assert.deepEqual(Object.keys(snapshot()), [])
})

test('destroy stops every listener', async () => {
  const { manager, plugin, meeting } = await room()
  mount(plugin)
  manager.destroy()
  assert.equal(onMessage.size, 0)
  for (const set of Object.values(meeting.participants.all)) assert.equal(set.size, 0)
})

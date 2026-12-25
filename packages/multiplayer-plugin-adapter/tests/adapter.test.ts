import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMatchFairRng } from '@multyverz/multiplayer-protocol/fairness'
import { createMultiplayerPluginClient, detectPluginId, type PluginWindow } from '../src/index'

const PLUGIN = 'studio-abc'
const HOST = 'https://multyverz.example'

function frame() {
  const posted: { message: Record<string, unknown>; target: string }[] = []
  const parent = { postMessage: (message: unknown, target: string) => posted.push({ message: message as never, target }) }
  let listener: ((event: MessageEvent) => void) | null = null
  const window: PluginWindow = {
    parent,
    location: { search: `?id=${PLUGIN}&version=1.0.0` },
    name: '',
    addEventListener: (_type, fn) => void (listener = fn),
    removeEventListener: () => void (listener = null),
  }
  const raw = (data: unknown, source: unknown = parent, origin = HOST) => listener?.({ data, source, origin } as MessageEvent)
  const host = (data: Record<string, unknown>) => raw({ _multyverz: true, pluginId: PLUGIN, viewId: 'plugin-main', ...data })
  return { window, posted, raw, host, types: () => posted.map((p) => p.message.type) }
}

const INIT = { type: 'PLUGIN_INIT', capabilities: ['multiplayer.room.match'] }
const fair = createMatchFairRng('room', 'ab'.repeat(32))
const JOINED = {
  type: 'MP_ROOM_JOINED', roomId: 'room', selfPlayerId: 'me', seatIndex: 0, profile: 'mp-turn-table-v1',
  revision: 2, peers: [], fairnessCommitmentHex: fair.commitmentHex, view: { n: 1 },
}

async function playing() {
  const f = frame()
  const client = createMultiplayerPluginClient<{ n: number }>({ window: f.window })
  f.host(INIT)
  const joined = client.join({ clientSeed: 'mine' })
  f.host(JOINED)
  expect(await joined).toEqual({ ok: true })
  f.posted.length = 0
  return { ...f, client }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('handshake', () => {
  it.each(['PLUGIN_CLOSE', 'MP_ROOM_CLOSED'])('stops announcing on early %s', async (type) => {
    const f = frame()
    const client = createMultiplayerPluginClient({ window: f.window })
    const pending = client.join({ clientSeed: 'seed' })
    f.host({ type, reason: 'ended' })
    vi.advanceTimersByTime(1000)
    expect(f.types()).toEqual(['PLUGIN_READY'])
    expect(client.getState().status).toBe('closed')
    expect(await pending).toEqual({ ok: false, reason: type === 'PLUGIN_CLOSE' ? 'host_closed' : 'ended' })
  })

  it('reports missing crypto without superseding a pending explicit seed', async () => {
    const f = frame()
    const client = createMultiplayerPluginClient({ window: f.window })
    vi.stubGlobal('crypto', undefined)
    const first = client.join({ clientSeed: 'mine' })
    expect(await client.join()).toEqual({ ok: false, reason: 'crypto_unavailable' })
    f.host(INIT)
    f.host(JOINED)
    expect(await first).toEqual({ ok: true })
  })

  it('supersedes pending joins and accepts rejoins while playing and after closure', async () => {
    const f = frame()
    const client = createMultiplayerPluginClient({ window: f.window })
    f.host(INIT)
    const first = client.join()
    const second = client.join()
    expect(await first).toEqual({ ok: false, reason: 'superseded' })
    f.host(JOINED)
    expect(await second).toEqual({ ok: true })
    for (const status of ['playing', 'closed']) {
      expect(client.getState().status).toBe(status)
      const next = client.join()
      expect(client.getState()).toMatchObject({ status: 'joining', roomId: null, view: null })
      f.host(JOINED)
      expect(await next).toEqual({ ok: true })
      f.host({ type: 'MP_ROOM_CLOSED', reason: 'done' })
    }
  })

  it('ignores malformed joins and updates and exposes shallow-frozen snapshots', async () => {
    const f = frame()
    const client = createMultiplayerPluginClient({ window: f.window })
    f.host(INIT)
    const pending = client.join()
    for (const invalid of [
      { profile: 'unknown' }, { profile: 'constructor' }, { revision: 1.5 }, { peers: {} }, { peers: [null] },
      { seatIndex: 8 }, { roomId: 1 }, { selfPlayerId: '' }, { fairnessCommitmentHex: null }, { view: undefined },
    ]) {
      f.host({ ...JOINED, ...invalid })
      expect(client.getState().status).toBe('joining')
      expect(client.send({})).toEqual({ ok: false, error: 'not_connected' })
    }
    f.host(JOINED)
    expect(await pending).toEqual({ ok: true })
    const state = client.getState()
    expect(Object.isFrozen(state)).toBe(true)
    expect(Object.isFrozen(state.peers)).toBe(true)
    f.host({ type: 'MP_VIEW_PATCH', revision: 3, tick: -1, ackSeq: 0, view: {} })
    f.host({ type: 'MP_PEER_UPDATE', revision: 3, peers: [{}] })
    f.host({ type: 'MP_INTENT_REJECTED', seq: '1', reason: 'bad' })
    f.host({ type: 'MP_ROOM_CLOSED', reason: {} })
    expect(client.getState()).toEqual(state)
    expect(client.send({})).toEqual({ ok: true, seq: 1 })
  })

  it('finds the id in the bundle URL, a query parameter or the window name', () => {
    expect(detectPluginId({ location: { search: '?id=a' }, name: 'n' })).toBe('a')
    expect(detectPluginId({ location: { search: '?pluginId=b&id=a' }, name: '' })).toBe('b')
    expect(detectPluginId({ location: { search: '' }, name: 'n' })).toBe('n')
  })

  it('announces until the host answers, then joins and pins the host origin', () => {
    const f = frame()
    const client = createMultiplayerPluginClient({ window: f.window })
    void client.join({ matchKey: 'table-1', clientSeed: 'mine' })
    vi.advanceTimersByTime(600)
    expect(f.types()).toEqual(['PLUGIN_READY', 'PLUGIN_READY', 'PLUGIN_READY'])
    f.host(INIT)
    vi.advanceTimersByTime(600)
    expect(f.posted.at(-1)).toEqual({
      message: { _multyverz: true, pluginId: PLUGIN, viewId: 'plugin-main', type: 'MP_JOIN_MATCH', matchKey: 'table-1', clientSeed: 'mine' },
      target: HOST,
    })
    expect(f.types().filter((t) => t === 'PLUGIN_READY')).toHaveLength(3)
  })

  it('reports a missing capability, a bad key and a refused join', async () => {
    const f = frame()
    const client = createMultiplayerPluginClient({ window: f.window })
    f.host({ type: 'PLUGIN_INIT', capabilities: [] })
    expect(await client.join()).toEqual({ ok: false, reason: 'multiplayer_not_granted' })
    expect(await client.join({ matchKey: 'has spaces' })).toEqual({ ok: false, reason: 'invalid_match_key' })

    const g = frame()
    const other = createMultiplayerPluginClient({ window: g.window })
    g.host(INIT)
    const join = other.join()
    g.host({ type: 'MP_ROOM_CLOSED', reason: 'room_full', fairnessReveal: null })
    expect(await join).toEqual({ ok: false, reason: 'room_full' })
    expect(other.getState()).toMatchObject({ status: 'closed', closedReason: 'room_full' })
  })

  it('ignores other windows, origins, plugins and namespaces', async () => {
    const { client, raw, host } = await playing()
    const patch = { _multyverz: true, pluginId: PLUGIN, viewId: 'plugin-main', type: 'MP_VIEW_PATCH', revision: 9, ackSeq: 0, tick: 0, view: { n: 666 } }
    raw(patch, {})
    raw(patch, undefined, 'https://evil.example')
    raw({ ...patch, pluginId: 'other' })
    raw({ ...patch, _multyverz: false })
    raw('text')
    raw(null)
    expect(client.getState().view).toEqual({ n: 1 })
    host({ ...patch, view: { n: 2 } })
    expect(client.getState().view).toEqual({ n: 2 })
  })
})

describe('playing', () => {
  it('sends validated intents with increasing sequence numbers', async () => {
    const { client, posted } = await playing()
    expect(client.send({ action: 'draw' })).toEqual({ ok: true, seq: 1 })
    expect(client.send({ action: 'hello there' })).toEqual({ ok: false, error: 'freeform_chat_string_forbidden' })
    expect(client.send({ action: 'draw' })).toEqual({ ok: true, seq: 2 })
    expect(posted.map((p) => p.message)).toEqual([1, 2].map((seq) => ({
      _multyverz: true, pluginId: PLUGIN, viewId: 'plugin-main', type: 'MP_SEND_INTENT', seq, intent: { action: 'draw' },
    })))
  })

  it('stays within the profile rate', async () => {
    const { client } = await playing()
    const burst = Array.from({ length: 6 }, () => client.send({ a: 1 }))
    expect(burst.filter((r) => r.ok)).toHaveLength(5)
    expect(burst[5]).toEqual({ ok: false, error: 'intent_rate_limited' })
    vi.advanceTimersByTime(1000)
    expect(client.send({ a: 1 })).toEqual({ ok: true, seq: 6 })
  })

  it('applies patches, peers and rejections, and drops stale revisions', async () => {
    const { client, host } = await playing()
    const seen: number[] = []
    const stop = client.subscribe((s) => seen.push(s.revision))
    host({ type: 'MP_VIEW_PATCH', revision: 4, ackSeq: 1, tick: 7, view: { n: 4 } })
    host({ type: 'MP_VIEW_PATCH', revision: 3, ackSeq: 0, tick: 6, view: { n: 3 } })
    host({ type: 'MP_PEER_UPDATE', revision: 4, peers: [{ playerId: 'x', displayName: 'X', connected: true, seatIndex: 1 }] })
    host({ type: 'MP_INTENT_REJECTED', seq: 2, reason: 'nope' })
    expect(client.getState()).toMatchObject({
      view: { n: 4 }, ackSeq: 1, tick: 7, peers: [{ playerId: 'x' }], lastRejection: { seq: 2, reason: 'nope' },
    })
    stop()
    host({ type: 'MP_VIEW_PATCH', revision: 5, ackSeq: 1, tick: 8, view: { n: 5 } })
    expect(seen).toEqual([4, 4, 4])
  })

  it('leaves on request and on destroy', async () => {
    const { client, types, host } = await playing()
    client.leave()
    host({ type: 'MP_ROOM_CLOSED', reason: 'left_by_plugin', fairnessReveal: null })
    expect(client.getState()).toMatchObject({ status: 'closed', fairness: null })
    client.destroy()
    expect(types()).toEqual(['MP_LEAVE_MATCH'])
    expect(client.send({ a: 1 })).toEqual({ ok: false, error: 'not_connected' })
  })
})

describe('fairness', () => {
  const reveal = { ...fair.reveal(), clientSeedTranscript: '0:me:mine|1:you:yours', totalDraws: 3 }

  it('verifies the reveal against the commitment from the join', async () => {
    const { client, host } = await playing()
    host({ type: 'MP_ROOM_CLOSED', reason: 'done', fairnessReveal: reveal })
    expect(client.getState().fairness).toEqual({ verified: true, error: null, ownSeedIncluded: true, reveal })
  })

  it('flags a self-consistent reveal for a different seed', async () => {
    const { client, host } = await playing()
    const forged = createMatchFairRng('room', 'cd'.repeat(32)).reveal()
    host({ type: 'MP_ROOM_CLOSED', reason: 'done', fairnessReveal: forged })
    expect(client.getState().fairness).toMatchObject({
      verified: false, error: 'commitment_changed_since_join', ownSeedIncluded: false,
    })
  })
})

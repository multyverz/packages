import { request } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { startDevServer, type DevServer } from '../src/multiplayer/dev-server.js'
import { cardGameWith, starterDir } from './helpers.js'

type Event = { kind: string; generation: number; seat?: number; message?: Record<string, any>; [key: string]: any }

let server: DevServer | null = null
let abort: AbortController | null = null
afterEach(async () => {
  abort?.abort()
  await server?.close()
  server = null
})

async function start(dir = cardGameWith(), seats = 4) {
  server = await startDevServer({ dir, seats, port: 0, seed: 'ab'.repeat(32) })
  const { url } = server
  const events: Event[] = []
  abort = new AbortController()
  const stream = await fetch(`${url}/events`, { signal: abort.signal })
  void (async () => {
    let buffer = ''
    for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream()) as unknown as AsyncIterable<string>) {
      buffer += chunk
      const parts = buffer.split('\n\n')
      buffer = parts.pop()!
      for (const part of parts) events.push(JSON.parse(part.slice('data: '.length)) as Event)
    }
  })().catch(() => {})
  const until = async (test: (event: Event) => boolean) => {
    for (let i = 0; i < 400; i += 1) {
      const found = events.find(test)
      if (found) return found
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error(`No matching event in ${JSON.stringify(events).slice(0, 500)}`)
  }
  const { generation } = await until((e) => e.kind === 'status')
  const post = async (path: string, body: unknown = {}) =>
    (await fetch(url + path, { method: 'POST', body: JSON.stringify(body) })).json() as Promise<any>
  const act = (seat: number, action: Record<string, unknown>) => post('/action', { ...action, seat, generation })
  return { dir, url, events, until, post, act, generation }
}

describe('dev server', () => {
  it('plays four seats, hides other hands and replays the match', async () => {
    const { act, events, until, post, url } = await start()
    for (const seat of [1, 2, 3, 4]) expect(await act(seat, { type: 'join', clientSeed: `s${seat}` })).toEqual({ ok: true })
    expect(await act(1, { type: 'intent', seq: 1, intent: { action: 'start' } })).toEqual({ ok: true })
    expect(await act(2, { type: 'intent', seq: 1, intent: { action: 'hi there' } })).toMatchObject({ reason: 'freeform_chat_string_forbidden' })
    await until((e) => e.message?.type === 'MP_INTENT_REJECTED')

    const hands = [1, 2, 3, 4].map(
      (seat) => events.filter((e) => e.seat === seat && e.message?.view?.phase === 'playing').at(-1)!.message!.view.hand as string[],
    )
    expect(new Set(hands.flat()).size).toBe(20)
    for (const [seat, hand] of hands.entries()) {
      const seen = JSON.stringify(events.filter((e) => e.seat === seat + 1).map((e) => e.message!.view))
      for (const card of hand) expect(seen).toContain(card)
      for (const card of hands.filter((other) => other !== hand).flat()) expect(seen).not.toContain(card)
    }

    const replay = await post('/inspect')
    expect(replay).toMatchObject({ identical: true, divergedAt: null })
    expect(replay.steps.length).toBeGreaterThanOrEqual(6)
    const index = replay.steps.findIndex((s: any) => s.action.intent?.action === 'start')
    const step = await (await fetch(`${url}/inspect/${index}`)).json() as any
    expect(step.state.hands['seat-1']).toEqual(hands[0])
    expect(step.views['seat-2'].hand).toEqual(hands[1])
    expect(step.views.spectator.hand).toEqual([])
  })

  it('ticks the realtime arena at 20 Hz', async () => {
    const { act, events } = await start(starterDir('starter-realtime-arena'))
    for (const seat of [1, 2, 3, 4]) await act(seat, { type: 'join' })
    const lastTick = () => events.filter((e) => e.message?.type === 'MP_VIEW_PATCH').at(-1)?.message!.tick as number
    await new Promise((resolve) => setTimeout(resolve, 300))
    const [tick, at] = [lastTick(), performance.now()]
    await new Promise((resolve) => setTimeout(resolve, 2000))
    const hz = ((lastTick() - tick) / (performance.now() - at)) * 1000
    expect(hz).toBeGreaterThan(18)
    expect(hz).toBeLessThan(22)
  })

  it('reveals a verifiable seed when the match ends', async () => {
    const { act, post, until, generation } = await start()
    await act(1, { type: 'join' })
    await post('/action', { type: 'end', generation })
    const closed = await until((e) => e.message?.type === 'MP_ROOM_CLOSED')
    expect(closed.message!.fairnessReveal.serverSeedHex).toBe('ab'.repeat(32))
  })

  it('reloads after an edit, and keeps the match alive through a broken one', async () => {
    const { dir, until, act, generation } = await start()
    const rules = join(dir, 'src/rules.ts')
    const source = readFileSync(rules, 'utf8')

    writeFileSync(rules, `${source}\nconst = 1`)
    expect(await until((e) => e.kind === 'status' && e.error)).toMatchObject({ generation })
    expect(await act(1, { type: 'join' })).toEqual({ ok: true })

    writeFileSync(rules, source.replace('HAND_SIZE = 5', 'HAND_SIZE = 6'))
    const next = await until((e) => e.kind === 'status' && e.generation > generation)
    expect(next.error).toBeNull()
    expect(await act(1, { type: 'join' })).toMatchObject({ reason: 'stale_generation' })
  })

  it('serves the game under the production policy and refuses other sites', async () => {
    const { url } = await start()
    const page = await fetch(`${url}/client?id=x`)
    const policy = page.headers.get('content-security-policy')!
    expect(policy).toContain('sandbox allow-scripts;')
    expect(policy).toContain("default-src 'none'")
    expect(policy).not.toContain('connect-src')

    const statusWith = (headers: Record<string, string>) =>
      new Promise<number>((resolve, reject) => {
        request(`${url}/action`, { method: 'POST', headers }, (r) => { r.resume(); resolve(r.statusCode!) }).on('error', reject).end('{}')
      })
    expect(await statusWith({ origin: 'https://evil.example' })).toBe(403)
    expect(await statusWith({ origin: 'null' })).toBe(403)
    expect(await statusWith({ host: 'evil.example' })).toBe(403)
    expect(await statusWith({ origin: url })).toBe(200)
  })

  it('refuses more seats than the rules allow', async () => {
    await expect(startDevServer({ dir: cardGameWith(), seats: 9, port: 0 })).rejects.toThrow(/between 1 and 8/)
  })
})

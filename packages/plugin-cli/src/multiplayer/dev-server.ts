import { randomBytes } from 'node:crypto'
import { readFileSync, watch, type FSWatcher } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CREATOR_MP_PROFILE_SPECS, type CreatorMultiplayerRules } from '@multyverz/multiplayer-protocol'
import {
  createMatchEngine,
  replayMatch,
  type MatchAction,
  type MatchEngine,
  type MatchLogEntry,
} from '@multyverz/multiplayer-rules-sdk'
import { buildMultiplayerProject, type MultiplayerBuild } from './build.js'
import { ProjectError, loadMultiplayerProject, type MultiplayerProject } from './project.js'
import { loadSandboxedRules, type SandboxedRules } from './sandbox.js'

/** The policy the Multyverz host serves creator games with. */
const CLIENT_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
const HARNESS_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'"

const HARNESS = fileURLToPath(new URL('../../harness', import.meta.url))
const ASSETS: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/harness.js': ['harness.js', 'text/javascript; charset=utf-8'],
  '/harness.css': ['harness.css', 'text/css; charset=utf-8'],
}
const MAX_CATCH_UP_TICKS = 5
const MAX_BODY_BYTES = 64 * 1024
/** Five minutes of ticks at 20 Hz. */
const MAX_REPLAY_ENTRIES = 6000

export interface DevServerOptions {
  readonly dir: string
  readonly seats: number
  readonly port: number
  /** 64 hex characters. Fixes the shuffle, so a match can be repeated. */
  readonly seed?: string
  readonly log?: (message: string) => void
}

export interface DevServer {
  readonly url: string
  close(): Promise<void>
}

interface Match {
  readonly generation: number
  readonly build: MultiplayerBuild
  readonly sandbox: SandboxedRules
  readonly engine: MatchEngine
  readonly startedAt: number
  timer: NodeJS.Timeout | undefined
}

interface Inspection {
  readonly rules: CreatorMultiplayerRules
  readonly states: string[]
  readonly viewers: string[][]
}

const playerIdOf = (seat: number) => `seat-${seat}`
const seatOf = (playerId: string) => Number(playerId.slice('seat-'.length))

export async function startDevServer(options: DevServerOptions): Promise<DevServer> {
  const log = options.log ?? (() => {})
  const streams = new Set<ServerResponse>()
  let project: MultiplayerProject
  let match: Match | null = null
  let inspection: (Inspection & { sandbox: SandboxedRules }) | null = null
  let generation = 0
  let buildError: string | null = null
  let closed = false

  const broadcast = (event: unknown) => {
    for (const stream of streams) stream.write(`data: ${JSON.stringify(event)}\n\n`)
  }

  const status = () => ({
    kind: 'status',
    generation,
    seats: options.seats,
    error: buildError,
    closedReason: match?.engine.closedReason ?? null,
    manifest: match?.build.manifest ?? null,
  })

  const elapsed = (current: Match) => performance.now() - current.startedAt

  const stopMatch = () => {
    if (!match) return
    clearInterval(match.timer)
    match.sandbox.dispose()
    match = null
  }

  const startMatch = async (build: MultiplayerBuild) => {
    const sandbox = await loadSandboxedRules(build.rulesSource)
    if (options.seats > sandbox.rules.maxPlayers) {
      const { maxPlayers } = sandbox.rules
      sandbox.dispose()
      throw new ProjectError(`These rules seat at most ${maxPlayers} players, but --seats is ${options.seats}`)
    }
    const nextGeneration = generation + 1
    const engine = createMatchEngine({
      rules: sandbox.rules,
      serverSeedHex: options.seed ?? randomBytes(32).toString('hex'),
      roomId: `dev-${nextGeneration}`,
      pluginId: project.pluginId,
      version: project.version,
      onMessage: (playerId, message) =>
        broadcast({ kind: 'message', generation: nextGeneration, seat: seatOf(playerId), message }),
    })
    stopMatch()
    generation = nextGeneration
    const current: Match = { generation, build, sandbox, engine, startedAt: performance.now(), timer: undefined }
    match = current
    if (engine.metadata.tickHz > 0) {
      // Timers are too coarse for 20 Hz (about 62 ms on Windows), so run the ticks that are due by the clock.
      const tickMs = 1000 / engine.metadata.tickHz
      let nextTickAt = tickMs
      current.timer = setInterval(() => {
        const now = elapsed(current)
        // After a long stall, skip the backlog instead of racing through it.
        if (now - nextTickAt > MAX_CATCH_UP_TICKS * tickMs) nextTickAt = now
        for (; nextTickAt <= now && !engine.closedReason; nextTickAt += tickMs) {
          if (engine.getPeers().length > 0) apply(current, { type: 'tick' })
        }
      }, Math.min(10, tickMs))
    }
  }

  const apply = (current: Match, action: MatchAction) => {
    const wasOpen = current.engine.closedReason === null
    const result = current.engine.apply(action, elapsed(current))
    if (!result.ok && result.detail && action.type !== 'intent') log(`${action.type} failed: ${result.detail}`)
    if (wasOpen && current.engine.closedReason !== null) {
      clearInterval(current.timer)
      broadcast(status())
    }
    return result
  }

  /** A failed build keeps the running match, so a typo does not interrupt play. */
  const rebuild = async () => {
    try {
      const loaded = loadMultiplayerProject(options.dir)
      if (!loaded) throw new ProjectError('plugin.config.json has no "multiplayer" section')
      const limit = CREATOR_MP_PROFILE_SPECS[loaded.profile].maxPlayers
      if (!Number.isSafeInteger(options.seats) || options.seats < 1 || options.seats > limit) {
        throw new ProjectError(`--seats must be between 1 and ${limit} for ${loaded.profile}`)
      }
      project = loaded
      const build = await buildMultiplayerProject(loaded)
      if (closed) return
      await startMatch(build)
      buildError = null
      log(`Built ${project.name}: rules ${build.manifest.rulesSha256.slice(0, 12)}, client ${build.manifest.clientSha256.slice(0, 12)}`)
    } catch (error) {
      buildError = (error as Error).message
      if (!match) throw error
      log(`Build failed: ${buildError}`)
    }
    broadcast(status())
  }

  /** Replays the current log in a fresh sandbox, as a new room would run it. */
  const inspect = async () => {
    if (!match) throw new ProjectError('There is no match to inspect')
    const { build, engine } = match
    const full = engine.getLog()
    const recorded = { ...full, entries: full.entries.slice(0, MAX_REPLAY_ENTRIES) }
    const sandbox = await loadSandboxedRules(build.rulesSource)
    const states: string[] = []
    const viewers: string[][] = []
    const steps: (Omit<MatchLogEntry, 'messagesDigest'> & { matches: boolean })[] = []
    const result = replayMatch(sandbox.rules, recorded, ({ recorded: entry, matches, engine: replay }) => {
      const { messagesDigest: _omit, ...rest } = entry
      steps.push({ ...rest, matches })
      states.push(replay.stateJson)
      viewers.push(replay.getPeers().map((peer) => peer.playerId))
    })
    inspection?.sandbox.dispose()
    inspection = { rules: sandbox.rules, sandbox, states, viewers }
    return {
      identical: result.identical,
      divergedAt: result.identical ? null : result.divergedAt,
      totalEntries: full.entries.length,
      serverSeedHex: full.serverSeedHex,
      steps,
    }
  }

  const inspectStep = (index: number) => {
    const state = inspection?.states[index]
    if (!inspection || state === undefined) return null
    const { rules, viewers } = inspection
    const views = Object.fromEntries(
      [...viewers[index]!, null].map((viewer) => [
        viewer ?? 'spectator',
        rules.projectForViewer ? rules.projectForViewer(JSON.parse(state), viewer) : JSON.parse(state),
      ]),
    )
    return { state: JSON.parse(state) as unknown, views }
  }

  const act = (body: Record<string, unknown>) => {
    if (!match || body.generation !== match.generation) return { ok: false, reason: 'stale_generation' }
    const seat = body.seat
    const isSeat = Number.isSafeInteger(seat) && (seat as number) >= 1 && (seat as number) <= options.seats
    if (body.type === 'end') {
      clearInterval(match.timer)
      match.engine.close('ended_by_developer')
      broadcast(status())
      return { ok: true }
    }
    if (!isSeat) return { ok: false, reason: 'unknown_seat' }
    const playerId = playerIdOf(seat as number)
    switch (body.type) {
      case 'join':
        return apply(match, {
          type: 'join',
          playerId,
          displayName: `Player ${seat as number}`,
          ...(typeof body.clientSeed === 'string' ? { clientSeed: body.clientSeed } : {}),
        })
      case 'leave': return apply(match, { type: 'leave', playerId })
      case 'intent': return apply(match, { type: 'intent', playerId, seq: Number(body.seq), intent: body.intent })
      default: return { ok: false, reason: 'unknown_type' }
    }
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      log(`Request failed: ${(error as Error).message}`)
      if (!response.headersSent) sendJson(response, 500, { error: (error as Error).message })
    })
  })

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    // Other websites must not reach this server, directly or through DNS rebinding.
    const { port } = server.address() as AddressInfo
    const hosts = [`localhost:${port}`, `127.0.0.1:${port}`]
    const { host, origin } = request.headers
    if (!hosts.includes(host ?? '') || (origin !== undefined && !hosts.some((h) => origin === `http://${h}`))) {
      return sendJson(response, 403, { error: 'forbidden' })
    }
    const { pathname } = new URL(request.url ?? '/', `http://${host}`)

    if (request.method === 'POST') {
      if (pathname === '/action') return sendJson(response, 200, act(await readJson(request)))
      if (pathname === '/restart' && match) {
        await startMatch(match.build)
        broadcast(status())
        return sendJson(response, 200, { ok: true })
      }
      if (pathname === '/inspect') return sendJson(response, 200, await inspect())
      return sendJson(response, 404, { error: 'not_found' })
    }

    const asset = ASSETS[pathname]
    if (asset) {
      response.writeHead(200, { 'Content-Type': asset[1], 'Content-Security-Policy': HARNESS_CSP, 'Cache-Control': 'no-store' })
      return void response.end(readFileSync(join(HARNESS, asset[0])))
    }
    if (pathname === '/client' && match) {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': CLIENT_CSP,
        'Cache-Control': 'no-store',
      })
      return void response.end(match.build.clientHtml)
    }
    if (pathname === '/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
      response.write(`data: ${JSON.stringify(status())}\n\n`)
      streams.add(response)
      response.on('close', () => streams.delete(response))
      return
    }
    const step = /^\/inspect\/(\d+)$/.exec(pathname)
    const detail = step && inspectStep(Number(step[1]))
    if (detail) return sendJson(response, 200, detail)
    sendJson(response, 404, { error: 'not_found' })
  }

  await rebuild()

  let pending: NodeJS.Timeout | undefined
  let building = Promise.resolve()
  const onChange = () => {
    clearTimeout(pending)
    pending = setTimeout(() => {
      building = building.then(rebuild).catch((error: unknown) => log((error as Error).message))
    }, 100)
  }
  const watchers: FSWatcher[] = []
  for (const path of [project!.rulesPath, project!.clientPath]) {
    const folder = dirname(path)
    // The project root also holds dist and node_modules, so watch only its own files there.
    const isRoot = folder === project!.dir
    watchers.push(
      watch(folder, { recursive: !isRoot }, (_event, file) => {
        if (!isRoot || file === basename(path) || file === 'plugin.config.json') onChange()
      }),
    )
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, '127.0.0.1', resolve)
  })

  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    async close() {
      closed = true
      clearTimeout(pending)
      for (const watcher of watchers) watcher.close()
      await building
      for (const stream of streams) stream.end()
      stopMatch()
      inspection?.sandbox.dispose()
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

function sendJson(response: ServerResponse, code: number, body: unknown): void {
  response.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('Request body is too large')
    chunks.push(chunk)
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!body || typeof body !== 'object') throw new Error('Expected a JSON object')
  return body as Record<string, unknown>
}

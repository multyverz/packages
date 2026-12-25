import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  CREATOR_MP_PROFILE_SPECS,
  MULTIPLAYER_CAPABILITY_MATCH,
  MULTIPLAYER_CAPABILITY_SCORES,
  type CreatorMultiplayerProfileId,
} from '@multyverz/multiplayer-protocol'

export interface MultiplayerProject {
  readonly dir: string
  readonly name: string
  readonly version: string
  readonly pluginId: string
  readonly profile: CreatorMultiplayerProfileId
  readonly rulesPath: string
  readonly clientPath: string
  readonly capabilities: readonly string[]
}

/** A mistake in the creator's project, shown without a stack trace. */
export class ProjectError extends Error {}

const CAPABILITIES: readonly string[] = [MULTIPLAYER_CAPABILITY_MATCH, MULTIPLAYER_CAPABILITY_SCORES]

export function isProfileId(value: unknown): value is CreatorMultiplayerProfileId {
  return typeof value === 'string' && Object.hasOwn(CREATOR_MP_PROFILE_SPECS, value)
}

/** Returns null when the folder is not a multiplayer project. */
export function loadMultiplayerProject(directory: string): MultiplayerProject | null {
  const dir = resolve(directory)
  const configPath = join(dir, 'plugin.config.json')
  if (!existsSync(configPath)) return null
  let config: Record<string, unknown>
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
  } catch (error) {
    throw new ProjectError(`plugin.config.json is not valid JSON: ${(error as Error).message}`)
  }
  if (!config.multiplayer) return null

  const settings = config.multiplayer as Record<string, unknown>
  const text = (source: Record<string, unknown>, key: string): string => {
    const value = source[key]
    if (typeof value !== 'string' || !value) throw new ProjectError(`plugin.config.json needs a "${key}" string`)
    return value
  }
  const profile = settings.profile
  if (!isProfileId(profile)) {
    throw new ProjectError(`"multiplayer.profile" must be one of ${Object.keys(CREATOR_MP_PROFILE_SPECS).join(', ')}`)
  }
  const capabilities = settings.capabilities
  if (!Array.isArray(capabilities) || !capabilities.includes(MULTIPLAYER_CAPABILITY_MATCH)) {
    throw new ProjectError(`"multiplayer.capabilities" must include "${MULTIPLAYER_CAPABILITY_MATCH}"`)
  }
  const unknown = capabilities.find((capability) => !CAPABILITIES.includes(capability as string))
  if (unknown !== undefined) throw new ProjectError(`Unknown capability: ${String(unknown)}`)

  return {
    dir,
    name: text(config, 'name'),
    version: text(config, 'version'),
    pluginId: text(config, 'pluginId'),
    profile,
    rulesPath: join(dir, text(settings, 'rules')),
    clientPath: join(dir, text(settings, 'client')),
    capabilities: capabilities as string[],
  }
}

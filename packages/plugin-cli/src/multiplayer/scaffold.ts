import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CREATOR_MP_PROFILE_SPECS } from '@multyverz/multiplayer-protocol'
import { PLUGIN_TEMPLATES } from '../commands/templates.js'
import { ProjectError, isProfileId } from './project.js'

const TEMPLATES = fileURLToPath(new URL('../../templates', import.meta.url))

/** Creates `<parent>/<name>` from a reference game and returns its path. */
export function scaffoldMultiplayerProject(name: string, template: string, parent = '.'): string {
  if (!isProfileId(template)) {
    throw new ProjectError(`Unknown template "${template}". Use one of ${[...PLUGIN_TEMPLATES, ...Object.keys(CREATOR_MP_PROFILE_SPECS)].join(', ')}`)
  }
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(name)) {
    throw new ProjectError('The name must be 3 to 64 lowercase letters, digits or hyphens')
  }
  const target = resolve(parent, name)
  if (existsSync(target)) throw new ProjectError(`${target} already exists`)

  cpSync(join(TEMPLATES, template), target, { recursive: true })
  const edit = (file: string, change: (json: Record<string, unknown>) => void) => {
    const path = join(target, file)
    const json = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    change(json)
    writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`)
  }
  edit('package.json', (json) => {
    json.name = name
    json.version = '0.1.0'
  })
  edit('plugin.config.json', (json) => {
    json.version = '0.1.0'
    json.pluginId = name
  })
  // npm leaves .gitignore out of published packages, so it is written here.
  writeFileSync(join(target, '.gitignore'), 'node_modules\ndist\n')
  return target
}

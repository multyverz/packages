import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { tempDir } from './helpers.js'

const cli = fileURLToPath(new URL('../bin/plugin-cli.mjs', import.meta.url))
const run = (cwd: string, ...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', stdio: 'pipe' })

describe('plugin-cli create --template', () => {
  it.each(['mp-turn-table-v1', 'mp-realtime-arena-v1', 'mp-social-stage-v1'])('%s creates a project that builds', (template) => {
    const parent = tempDir()
    run(parent, 'create', 'my-game', '--template', template)
    const project = join(parent, 'my-game')
    const manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'))
    expect(manifest.name).toBe('my-game')
    expect(manifest.dependencies['@multyverz/multiplayer-rules-sdk']).toMatch(/^\^\d/)
    expect(existsSync(join(project, '.gitignore'))).toBe(true)

    run(project, 'build')
    expect(JSON.parse(readFileSync(join(project, 'dist/multiplayer.manifest.json'), 'utf8'))).toMatchObject({
      pluginId: 'my-game', profile: template, version: '0.1.0',
    })
    expect(existsSync(join(project, 'dist/index.html'))).toBe(true)
    expect(existsSync(join(project, 'dist/rules.bundle.mjs'))).toBe(true)
  })

  it('explains mistakes and never overwrites a folder', () => {
    const parent = tempDir()
    const failure = (...args: string[]) => {
      try {
        run(parent, ...args)
      } catch (error) {
        return (error as { stderr: string }).stderr
      }
      return 'no error'
    }
    expect(failure('create', 'x-game', '--template', 'nope')).toMatch(/Unknown template "nope"/)
    expect(failure('create', '../evil', '--template', 'mp-turn-table-v1')).toMatch(/lowercase letters/)
    expect(failure('create', '--template', 'mp-turn-table-v1')).toMatch(/Add a name/)
    run(parent, 'create', 'x-game', '--template', 'mp-turn-table-v1')
    expect(failure('create', 'x-game', '--template', 'mp-turn-table-v1')).toMatch(/already exists/)
  })
})

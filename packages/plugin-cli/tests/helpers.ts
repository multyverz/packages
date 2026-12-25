import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach } from 'vitest'
import { loadMultiplayerProject } from '../src/multiplayer/project.js'

export const starterDir = (name: string) => fileURLToPath(new URL(`../../starters/${name}`, import.meta.url))
export const starter = (name: string) => loadMultiplayerProject(starterDir(name))!

const created: string[] = []
afterEach(() => {
  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 })
  }
})

/** An empty folder inside the workspace, so that `@multyverz/*` imports still resolve. */
export function tempDir(): string {
  const parent = fileURLToPath(new URL('./.tmp', import.meta.url))
  mkdirSync(parent, { recursive: true })
  const dir = mkdtempSync(join(parent, 'case-'))
  created.push(dir)
  return dir
}

/** A disposable copy of the card game with some source replaced. */
export function cardGameWith(edits: Record<string, (source: string) => string> = {}): string {
  const dir = tempDir()
  for (const item of ['src', 'index.html', 'plugin.config.json']) {
    cpSync(join(starterDir('starter-turn-cards'), item), join(dir, item), { recursive: true })
  }
  for (const [file, edit] of Object.entries(edits)) {
    const path = join(dir, file)
    writeFileSync(path, edit(readFileSync(path, 'utf8')))
  }
  return dir
}

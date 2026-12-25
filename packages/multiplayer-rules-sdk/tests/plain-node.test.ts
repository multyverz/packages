import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'

it('runs in a fresh Node process, where some globals load lazily', async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import { simulateMultiplayerMatch } from '../src/index'
        import { cardRules } from './fixtures'
        const result = simulateMultiplayerMatch({ rules: cardRules, seed: 's', bot: () => ({ action: 'draw' }) })
        console.log(JSON.stringify(result.violations))`,
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    write: false,
  })
  const output = execFileSync(process.execPath, ['--input-type=module'], { input: bundle.outputFiles[0]!.text, encoding: 'utf8' })
  expect(output.trim()).toBe('[]')
})

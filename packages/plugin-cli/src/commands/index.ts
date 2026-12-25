import chalk from 'chalk'
import { listPlugins, apiDelete, apiPost } from '../api.js'
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import type { ServerPluginRecord } from '../api.js'

// ─── list ─────────────────────────────────────────────────────────────────────

export async function listCommand(): Promise<void> {
  const plugins = await listPlugins()
  if (plugins.length === 0) {
    console.log(chalk.yellow('\n  No plugins registered.\n'))
    return
  }
  console.log(chalk.bold.cyan(`\n  Plugins (${plugins.length})\n`))
  for (const p of plugins) {
    const status = p.published ? chalk.green('✓ published') : chalk.yellow('○ draft')
    console.log(`  ${status}  ${chalk.bold(p.name)}`)
    console.log(chalk.dim(`           id:  ${p.id}`))
    console.log(chalk.dim(`           url: ${p.baseURL}`))
    console.log()
  }
}

// ─── delete ───────────────────────────────────────────────────────────────────

export async function deleteCommand(pluginId: string): Promise<void> {
  const inquirer = (await import('inquirer')).default
  const { confirm } = await inquirer.prompt([
    {
      type: 'confirm',
      name: 'confirm',
      message: chalk.red(`Delete plugin ${pluginId}? This cannot be undone.`),
      default: false,
    },
  ])

  if (!confirm) {
    console.log(chalk.dim('\n  Cancelled.\n'))
    return
  }

  await apiDelete(`/v2/plugins/${encodeURIComponent(pluginId)}`)
  console.log(chalk.green(`\n  ✓ Deleted ${pluginId}\n`))
}

// ─── dev ──────────────────────────────────────────────────────────────────────

export async function devCommand(options: { port: string; pluginId?: string }): Promise<void> {
  // Resolve pluginId from options or plugin.config.json
  let pluginId = options.pluginId
  if (!pluginId) {
    const configPath = join(process.cwd(), 'plugin.config.json')
    if (!existsSync(configPath)) {
      console.error(chalk.red('  ✗ No --plugin-id provided and no plugin.config.json found.'))
      process.exit(1)
    }
    const config = JSON.parse(readFileSync(configPath, 'utf-8')) as { pluginId: string }
    pluginId = config.pluginId
  }

  const devURL = `http://localhost:${options.port}`
  console.log(chalk.bold.cyan(`\n  Dev mode: ${pluginId}`))
  console.log(chalk.dim(`  Registering devURL: ${devURL}\n`))

  await apiPost(`/v2/plugins/${encodeURIComponent(pluginId)}/dev`, { devURL })
  console.log(chalk.green(`  ✓ Dev URL active: plugin will load from ${devURL}`))

  // On process exit, clear the devURL
  process.on('SIGINT', async () => {
    console.log(chalk.yellow('\n  Clearing devURL...'))
    await apiPost(`/v2/plugins/${pluginId}/dev`, { devURL: null }).catch(() => {})
    process.exit(0)
  })

  // Keep the process alive
  console.log(chalk.dim('  Start the plugin with `npm run dev` in another terminal. Press Ctrl+C to stop dev mode\n'))
  await new Promise(() => {}) // never resolves
}

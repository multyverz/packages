#!/usr/bin/env node

import { program } from 'commander'
import chalk from 'chalk'
import { createCommand, isPluginTemplate } from './commands/create.js'
import { publishCommand, type PublishOptions } from './commands/publish.js'
import { report } from './commands/report.js'
import { listCommand, deleteCommand, devCommand } from './commands/index.js'
import { initServerCommand } from './commands/init-server.js'
import {
  buildCommand,
  createMultiplayerCommand,
  devMultiplayerCommand,
  isMultiplayerProject,
} from './commands/multiplayer.js'
import { displayValue, getConfig, getConfigPath, setConfigValue } from './config.js'

program
  .name('plugin-cli')
  .description('multyverz plugin management CLI')
  .version('1.1.0')
  // Otherwise the program's own --version wins over `publish --version <version>`.
  .enablePositionalOptions()

// ─── create ───────────────────────────────────────────────────────────────────

program
  .command('create [name]')
  .description('Scaffold a new plugin project')
  .option('--template <id>', 'vanilla, react or vue, or for multiplayer: mp-turn-table-v1, mp-realtime-arena-v1 or mp-social-stage-v1')
  .action((name: string | undefined, options: { template?: string }) =>
    options.template && !isPluginTemplate(options.template)
      ? createMultiplayerCommand(name, options.template)
      : report(() => createCommand(name, options)),
  )

// ─── build ────────────────────────────────────────────────────────────────────

program
  .command('build')
  .description('Build a multiplayer project into dist/index.html and dist/rules.bundle.mjs')
  .action(buildCommand)

// ─── publish ──────────────────────────────────────────────────────────────────

program
  .command('publish')
  .description('Upload dist/ to the registry and publish it')
  .option('--version <version>', 'Override version from plugin.config.json')
  .option('--upload', 'Upload dist/ (the default)')
  .option('--no-upload', 'Only publish the version, for a plugin that you host yourself')
  .action((options: PublishOptions) => {
    if (!isMultiplayerProject()) return report(() => publishCommand(options))
    console.error(chalk.red('  Multiplayer projects are released through Forge Creator Studio, not this registry.'))
    process.exitCode = 1
  })

// ─── list ─────────────────────────────────────────────────────────────────────

program
  .command('list')
  .description('List all registered plugins')
  .action(() => report(listCommand))

// ─── delete ───────────────────────────────────────────────────────────────────

program
  .command('delete <plugin-id>')
  .description('Delete a plugin from the registry')
  .action((pluginId: string) => report(() => deleteCommand(pluginId)))

// ─── dev ──────────────────────────────────────────────────────────────────────

program
  .command('dev')
  .description('Preview a multiplayer project, or register a local dev server URL for other plugins')
  .option('--port <port>', 'Local dev server port', '5173')
  .option('--plugin-id <id>', 'Plugin ID (defaults to plugin.config.json)')
  .option('--seats <count>', 'Multiplayer: seats to show side by side (default 4)')
  .option('--seed <hex>', 'Multiplayer: 64 hex characters that fix the shuffle')
  .action((options: { port: string; pluginId?: string; seats?: string; seed?: string }) =>
    options.seats !== undefined || isMultiplayerProject() ? devMultiplayerCommand(options) : report(() => devCommand(options)),
  )

// ─── init-server ─────────────────────────────────────────────────────────

program
  .command('init-server')
  .description('Scaffold a plugin server project with Convex database')
  .option('--dir <directory>', 'Target directory (defaults to current)')
  .action((options: { dir?: string }) => initServerCommand(options))

// ─── config ───────────────────────────────────────────────────────────────────

const configCmd = program.command('config').description('Manage CLI configuration')

configCmd
  .command('set <key> <value>')
  .description('Set a config value (server, api-key)')
  .action((key: string, value: string) => {
    const keyMap: Record<string, 'serverURL' | 'apiKey'> = {
      server: 'serverURL',
      'api-key': 'apiKey',
      apiKey: 'apiKey',
    }
    const mapped = keyMap[key]
    if (!mapped) {
      console.error(chalk.red(`  Unknown config key: ${key}`))
      console.error(chalk.dim('  Valid keys: server, api-key'))
      process.exit(1)
    }
    setConfigValue(mapped, value)
    console.log(chalk.green(`  ✓ Set ${key} = ${displayValue(key, value)}`))
  })

configCmd
  .command('get')
  .description('Show current config')
  .action(() => {
    const config = getConfig()
    console.log(chalk.bold.cyan('\n  CLI Config\n'))
    console.log(`  server:  ${config.serverURL}`)
    console.log(`  api-key: ${config.apiKey ? displayValue('api-key', config.apiKey) : chalk.dim('(not set)')}`)
    console.log(chalk.dim(`\n  Config file: ${getConfigPath()}\n`))
  })

program.parse()

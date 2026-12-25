import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import inquirer from 'inquirer'
import chalk from 'chalk'
import { v4 as uuidv4 } from 'uuid'
import { apiPost } from '../api.js'
import type { ServerPluginRecord } from '../api.js'
import { ProjectError } from '../multiplayer/project.js'
import { PLUGIN_TEMPLATES, isPluginTemplate, templateFiles, type PluginTemplate } from './templates.js'

export { isPluginTemplate }

interface Answers {
  name: string
  description: string
  baseURL: string
  template: PluginTemplate
  staggered: boolean
}

const toDirName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

function validateName(name: string): true | string {
  if (!toDirName(name)) return 'The name needs at least one letter or digit'
  return name.trim().length <= 100 || 'The name can have at most 100 characters'
}

export async function createCommand(name?: string, options: { template?: string } = {}): Promise<void> {
  if (name !== undefined) {
    const valid = validateName(name)
    if (valid !== true) throw new ProjectError(valid)
    if (existsSync(toDirName(name))) throw new ProjectError(`${toDirName(name)} already exists`)
  }
  console.log(chalk.bold.cyan('\n  multyverz plugin creator\n'))

  const given: Partial<Answers> = {
    ...(name === undefined ? {} : { name }),
    ...(isPluginTemplate(options.template) ? { template: options.template } : {}),
  }
  // Questions that are already answered in `given` are skipped.
  const answers = (await inquirer.prompt(
    [
      { type: 'input', name: 'name', message: 'Plugin name:', validate: validateName },
      { type: 'input', name: 'description', message: 'Description:', default: '' },
      {
        type: 'input',
        name: 'baseURL',
        message: 'Plugin URL (`plugin-cli publish` replaces it when it uploads your build):',
        default: 'https://my-plugin.your-domain.com',
        validate: (v: string) => {
          try { new URL(v); return true }
          catch { return 'Must be a valid URL' }
        },
      },
      { type: 'list', name: 'template', message: 'Template:', choices: [...PLUGIN_TEMPLATES], default: 'react' },
      {
        type: 'confirm',
        name: 'staggered',
        message: 'Staggered? (each user activates independently)',
        default: false,
      },
    ],
    given,
  )) as Answers

  const dirName = toDirName(answers.name)
  if (existsSync(dirName)) throw new ProjectError(`${dirName} already exists`)

  let record: ServerPluginRecord | null = null
  try {
    record = await apiPost<ServerPluginRecord>('/v2/plugins', {
      name: answers.name,
      description: answers.description,
      baseURL: answers.baseURL,
      staggered: answers.staggered,
    })
    console.log(chalk.green(`  Registered plugin ${record.id}`))
  } catch (error) {
    console.warn(chalk.yellow(`  Not registered yet. ${(error as Error).message}`))
    console.warn(chalk.yellow('  Set the registry with `plugin-cli config set server <url>`. `plugin-cli publish` will register it.'))
  }

  writePluginProject(dirName, answers.template, {
    name: answers.name,
    version: '1.0.0',
    description: answers.description,
    pluginId: record?.id ?? uuidv4(),
    registered: record !== null,
    baseURL: answers.baseURL,
    picture: '',
    staggered: answers.staggered,
    private: false,
    tags: [],
    files: { include: ['dist/**/*'], exclude: ['**/*.map'] },
  })

  console.log(chalk.bold.green(`\n  Created ${dirName}/\n`))
  console.log(`  cd ${dirName}\n  npm install\n  npm run dev          local server on port 5173`)
  console.log('  npm run build\n  plugin-cli publish   uploads dist/ to your registry\n')
}

/** Writes a complete Vite project with its plugin.config.json. */
export function writePluginProject(
  dir: string,
  template: PluginTemplate,
  config: { name: string } & Record<string, unknown>,
): void {
  const files = {
    ...templateFiles(template, { title: config.name, packageName: toDirName(config.name) }),
    'plugin.config.json': `${JSON.stringify(config, null, 2)}\n`,
  }
  for (const [file, content] of Object.entries(files)) {
    const path = join(dir, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
}

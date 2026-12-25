import { createReadStream, existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { glob } from 'glob'
import FormData from 'form-data'
import fetch from 'node-fetch'
import chalk from 'chalk'
import { apiPost, apiPut, apiUpload, type ServerPluginRecord } from '../api.js'
import { ProjectError } from '../multiplayer/project.js'

interface PluginConfig {
  pluginId: string
  name: string
  version: string
  baseURL: string
  /** False when `create` could not reach the registry. `publish` then registers the plugin. */
  registered?: boolean
  description?: string
  staggered?: boolean
  files?: { include?: string[]; exclude?: string[] }
  [key: string]: unknown
}

interface PublishResult {
  pluginId: string
  version: string
  baseURL: string
}

export interface PublishOptions {
  version?: string
  /** true: must upload. false: metadata only. undefined: upload `dist/`, and fail when it is missing. */
  upload?: boolean
}

const CONFIG_FILE = 'plugin.config.json'
const PARALLEL_CHECKS = 8

export async function publishCommand(options: PublishOptions, dir = process.cwd()): Promise<void> {
  const configPath = join(dir, CONFIG_FILE)
  if (!existsSync(configPath)) throw new ProjectError(`${CONFIG_FILE} not found. Run \`plugin-cli create\` first.`)
  let config: PluginConfig
  try {
    config = JSON.parse(readFileSync(configPath, 'utf-8')) as PluginConfig
  } catch (error) {
    throw new ProjectError(`${CONFIG_FILE} is not valid JSON: ${(error as Error).message}`)
  }
  const save = (changes: Partial<PluginConfig>) => {
    config = { ...config, ...changes }
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`)
  }

  const version = options.version ?? config.version
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(version ?? '')) throw new ProjectError(`"${version}" is not a valid version`)

  // Check the files first, so that a mistake here changes nothing on the registry.
  const files = options.upload === false ? null : await collectFiles(dir, config)

  console.log(chalk.bold.cyan(`\n  Publishing ${config.name} v${version}\n`))
  if (config.registered === false) {
    const record = await apiPost<ServerPluginRecord>('/v2/plugins', {
      name: config.name,
      description: config.description ?? '',
      baseURL: config.baseURL,
      staggered: config.staggered ?? false,
    })
    save({ pluginId: record.id, registered: true })
    console.log(chalk.green(`  Registered plugin ${record.id}`))
  }
  const path = `/v2/plugins/${encodeURIComponent(config.pluginId)}`

  if (!files) {
    const result = await apiPost<PublishResult>(`${path}/publish`, { version })
    save({ version })
    console.log(chalk.green(`  Published version ${result.version}. No files were uploaded.`))
    console.log(chalk.yellow(`  Deploy your build to ${result.baseURL}\n`))
    return
  }

  console.log(chalk.dim(`  Uploading ${files.length} files from dist/`))
  const form = new FormData()
  form.append('version', version)
  // `filepath` keeps the folder. `filename` would send only the last part of the path.
  for (const file of files) form.append('files', createReadStream(join(dir, 'dist', file)), { filepath: file })
  const result = await apiUpload<PublishResult>(`${path}/publish`, form)
  if (!result?.baseURL) throw new ProjectError('The registry accepted the upload but did not return its URL')

  const baseURL = await findEntryURL(result.baseURL)
  await checkFiles(result.baseURL, files)
  if (baseURL !== result.baseURL) await apiPut(path, { baseURL })
  save({ version, baseURL })
  console.log(chalk.bold.green(`\n  Live at ${baseURL}\n`))
}

/** Lists the build output as paths relative to `dist/`. */
async function collectFiles(dir: string, config: PluginConfig): Promise<string[]> {
  if (!existsSync(join(dir, 'dist', 'index.html'))) {
    throw new ProjectError(
      'dist/index.html not found, so there is nothing to upload. Run `npm run build` first.\n' +
        'If you host the plugin yourself, use `plugin-cli publish --no-upload`.',
    )
  }
  const matches = await glob(config.files?.include ?? ['dist/**/*'], {
    cwd: dir,
    nodir: true,
    posix: true,
    ignore: config.files?.exclude ?? [],
  })
  const files = matches.filter((file) => file.startsWith('dist/')).map((file) => file.slice('dist/'.length)).sort()
  if (!files.includes('index.html')) {
    throw new ProjectError(`"files" in ${CONFIG_FILE} leaves out dist/index.html`)
  }
  return files
}

const isOk = async (url: string, method = 'GET') => {
  try {
    return (await fetch(url, { method })).ok
  } catch {
    return false
  }
}

/** The iframe needs a URL that serves index.html and that relative asset paths resolve against. */
async function findEntryURL(baseURL: string): Promise<string> {
  const folder = `${baseURL.replace(/\/+$/, '')}/`
  // Older registries do not serve index.html for the folder itself.
  for (const url of [folder, `${folder}index.html`]) if (await isOk(url)) return url
  throw new ProjectError(
    `The files were uploaded, but ${folder} does not load. Check that STORAGE_PUBLIC_URL on the registry is its public address.`,
  )
}

async function checkFiles(baseURL: string, files: string[]): Promise<void> {
  const folder = `${baseURL.replace(/\/+$/, '')}/`
  const missing: string[] = []
  for (let i = 0; i < files.length; i += PARALLEL_CHECKS) {
    await Promise.all(
      files.slice(i, i + PARALLEL_CHECKS).map(async (file) => {
        const url = folder + file.split('/').map(encodeURIComponent).join('/')
        if (!(await isOk(url, 'HEAD'))) missing.push(file)
      }),
    )
  }
  if (missing.length > 0) {
    throw new ProjectError(
      `The files were uploaded, but the registry does not serve ${missing.sort().join(', ')}.\n` +
        'Older registries drop folder names. Update @multyverz/plugin-server, or build into a flat dist/ folder.',
    )
  }
}

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'

interface CliConfig {
  serverURL: string
  apiKey: string
}

const CONFIG_DIR = join(homedir(), '.multyverz')
const CONFIG_PATH = join(CONFIG_DIR, 'plugin-cli.json')

const DEFAULTS: CliConfig = {
  serverURL: 'http://localhost:3001',
  apiKey: '',
}

function loadConfig(): CliConfig {
  if (!existsSync(CONFIG_PATH)) return { ...DEFAULTS }
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf-8'))
    return { ...DEFAULTS, ...raw }
  } catch {
    return { ...DEFAULTS }
  }
}

/** The file holds an API key, so only the current user may read it. */
function saveConfig(config: CliConfig): void {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 })
  // `mode` only applies to new files and folders, so tighten ones that an older version made.
  chmodSync(CONFIG_DIR, 0o700)
  if (existsSync(CONFIG_PATH)) chmodSync(CONFIG_PATH, 0o600)
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), { mode: 0o600 })
}

export function getConfig(): CliConfig {
  const stored = loadConfig()
  const envServer = process.env['PLUGIN_CLI_SERVER_URL']?.trim()
  const envKey = process.env['PLUGIN_CLI_API_KEY']?.trim()
  return {
    serverURL: (envServer || stored.serverURL).replace(/\/+$/, ''),
    apiKey: envKey || stored.apiKey,
  }
}

export function setConfigValue(key: keyof CliConfig, value: string): void {
  const config = loadConfig()
  // Paths are appended to the server URL, so a trailing slash would double up.
  config[key] = key === 'serverURL' ? value.replace(/\/+$/, '') : value
  saveConfig(config)
}

export function getConfigPath(): string {
  return CONFIG_PATH
}

/** Returns a value that is safe to print. Secrets keep their last 4 characters unless they are short. */
export function displayValue(key: string, value: string): string {
  if (!/api-?key|secret|token/i.test(key)) return value
  return value.length > 8 ? `***${value.slice(-4)}` : '***'
}

import chalk from 'chalk'
import { existsSync, mkdirSync, cpSync, writeFileSync } from 'fs'
import { join, resolve, dirname } from 'path'
import { execSync } from 'child_process'
import { fileURLToPath } from 'url'
import { randomBytes } from 'crypto'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

/**
 * `plugin-cli init-server`
 *
 * Scaffolds a ready-to-run plugin server project in the current directory.
 * Copies the Convex schema from the installed @multyverz/plugin-server package,
 * generates the entry point and .env, and optionally deploys to Convex.
 */
export async function initServerCommand(options: { dir?: string }) {
  const targetDir = resolve(options.dir ?? '.')

  console.log(chalk.bold.cyan('\n  Setting up plugin server\n'))

  // ─── Resolve the convex/ directory from the installed package ────────────
  let convexSource: string | null = null

  // Try to find @multyverz/plugin-server in node_modules
  const searchPaths = [
    // Global install of the CLI: peer dep might be alongside
    join(__dirname, '..', '..', 'node_modules', '@multyverz', 'plugin-server', 'convex'),
    // Local install in target dir
    join(targetDir, 'node_modules', '@multyverz', 'plugin-server', 'convex'),
    // Monorepo / workspace
    join(__dirname, '..', '..', '..', 'plugin-server', 'convex'),
  ]

  for (const candidate of searchPaths) {
    if (existsSync(join(candidate, 'schema.ts'))) {
      convexSource = candidate
      break
    }
  }

  // ─── Create target directory if needed ──────────────────────────────────
  if (!existsSync(targetDir)) {
    mkdirSync(targetDir, { recursive: true })
    console.log(chalk.dim(`  Created ${targetDir}`))
  }

  // ─── Install @multyverz/plugin-server if not already present ─────────────
  const pkgJsonPath = join(targetDir, 'package.json')
  if (!existsSync(pkgJsonPath)) {
    console.log(chalk.dim('  Initializing package.json...'))
    execSync('npm init -y', { cwd: targetDir, stdio: 'ignore' })
  }

  if (!convexSource) {
    console.log(chalk.dim('  Installing @multyverz/plugin-server...'))
    try {
      execSync('npm install @multyverz/plugin-server dotenv', { cwd: targetDir, stdio: 'inherit' })
    } catch {
      console.error(chalk.red('  Failed to install @multyverz/plugin-server'))
      process.exit(1)
    }

    // Re-check after install
    const postInstallPath = join(targetDir, 'node_modules', '@multyverz', 'plugin-server', 'convex')
    if (existsSync(join(postInstallPath, 'schema.ts'))) {
      convexSource = postInstallPath
    }
  }

  if (!convexSource) {
    console.error(chalk.red('  Could not find @multyverz/plugin-server convex/ directory.'))
    console.error(chalk.dim('  Try: npm install @multyverz/plugin-server'))
    process.exit(1)
  }

  // ─── Copy convex/ schema into the project ───────────────────────────────
  const convexDest = join(targetDir, 'convex')
  if (existsSync(convexDest)) {
    console.log(chalk.yellow('  convex/ directory already exists, skipping copy'))
  } else {
    cpSync(convexSource, convexDest, { recursive: true, filter: (path) => !path.endsWith('.test.ts') })
    console.log(chalk.green('  ✓ Copied Convex schema into ./convex/'))
  }

  // ─── Generate index.js entry point ──────────────────────────────────────
  const entryPath = join(targetDir, 'index.js')
  if (existsSync(entryPath)) {
    console.log(chalk.yellow('  index.js already exists, skipping'))
  } else {
    writeFileSync(
      entryPath,
      `require('dotenv').config()
const { createApp } = require('@multyverz/plugin-server')

const app = createApp()
const port = process.env.PORT || 3001
app.listen(port, () => {
  console.log(\`Plugin server running on http://localhost:\${port}\`)
})
`,
    )
    console.log(chalk.green('  ✓ Created index.js'))
  }

  // ─── Generate .env file ────────────────────────────────────────────────
  const envPath = join(targetDir, '.env')
  if (existsSync(envPath)) {
    console.log(chalk.yellow('  .env already exists, skipping'))
  } else {
    writeFileSync(
      envPath,
      `# Local development only. In production, set NODE_ENV=production and remove SKIP_AUTH.
NODE_ENV=development
PORT=3001
SKIP_AUTH=true

# Set after running: npx convex dev
CONVEX_URL=
# The Convex deployment must have the same value. See the next steps.
CONVEX_SERVER_SECRET=${randomBytes(32).toString('hex')}

# Storage (local for dev, s3/r2 for production)
STORAGE_ADAPTER=local
STORAGE_LOCAL_PATH=./plugin-assets
STORAGE_PUBLIC_URL=http://localhost:3001
`,
      { mode: 0o600 },
    )
    console.log(chalk.green('  ✓ Created .env (fill in CONVEX_URL after next step)'))
  }

  const ignorePath = join(targetDir, '.gitignore')
  if (!existsSync(ignorePath)) writeFileSync(ignorePath, 'node_modules\n.env\n.env.local\nplugin-assets\n')

  // ─── Deploy Convex schema ──────────────────────────────────────────────
  console.log('')
  console.log(chalk.bold.cyan('  Next step: deploy the Convex database\n'))
  console.log(chalk.white('  Run this in your new server directory:\n'))
  console.log(chalk.bold(`    cd ${targetDir === '.' ? '.' : targetDir}`))
  console.log(chalk.bold('    npx convex dev'))
  console.log('')
  console.log(chalk.dim('  Convex will open your browser to sign up (free, no credit card).'))
  console.log(chalk.dim('  Once deployed, copy the URL into your .env as CONVEX_URL.'))
  console.log(chalk.dim('  Run `npx convex env set CONVEX_SERVER_SECRET <value>` with the value from .env.'))
  console.log(chalk.dim('  Then start the server with: node index.js'))
  console.log('')
}

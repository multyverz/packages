import chalk from 'chalk'
import { buildMultiplayerProject, writeBuild } from '../multiplayer/build.js'
import { startDevServer } from '../multiplayer/dev-server.js'
import { ProjectError, loadMultiplayerProject } from '../multiplayer/project.js'
import { scaffoldMultiplayerProject } from '../multiplayer/scaffold.js'
import { report } from './report.js'

export const isMultiplayerProject = (): boolean => {
  try {
    return loadMultiplayerProject(process.cwd()) !== null
  } catch {
    // It has a multiplayer section with a mistake in it. The command itself reports that.
    return true
  }
}

export const createMultiplayerCommand = (name: string | undefined, template: string) =>
  report(() => {
    if (!name) throw new ProjectError(`Add a name: plugin-cli create my-game --template ${template}`)
    const target = scaffoldMultiplayerProject(name, template)
    console.log(chalk.green(`\n  Created ${target}\n`))
    console.log(`  cd ${name}\n  npm install\n  npm run dev      four seats side by side, with hot reload`)
    console.log('  npm test         simulated matches\n  npm run build    dist/index.html and dist/rules.bundle.mjs\n')
  })

export const buildCommand = () =>
  report(async () => {
    const project = loadMultiplayerProject(process.cwd())
    if (!project) throw new ProjectError('This folder has no plugin.config.json with a "multiplayer" section')
    const build = await buildMultiplayerProject(project)
    const out = writeBuild(project, build)
    console.log(chalk.green(`\n  Built ${project.name} ${project.version} in ${out}`))
    console.log(`  index.html         ${build.manifest.clientSha256}`)
    console.log(`  rules.bundle.mjs   ${build.manifest.rulesSha256}\n`)
  })

export const devMultiplayerCommand = (options: { port: string; seats?: string; seed?: string }) =>
  report(async () => {
    if (options.seed !== undefined && !/^[0-9a-f]{64}$/i.test(options.seed)) {
      throw new ProjectError('--seed must be 64 hexadecimal characters')
    }
    const port = Number(options.port)
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ProjectError('--port must be a port number')
    const server = await startDevServer({
      dir: process.cwd(),
      seats: Number(options.seats ?? 4),
      port,
      ...(options.seed ? { seed: options.seed } : {}),
      log: (message) => console.log(chalk.dim(`  ${message}`)),
    }).catch((error: NodeJS.ErrnoException) => {
      throw error.code === 'EADDRINUSE' ? new ProjectError(`Port ${port} is in use. Pass --port to pick another.`) : error
    })
    console.log(chalk.green(`\n  Multiplayer preview: ${server.url}\n`))
    process.once('SIGINT', () => void server.close().then(() => process.exit(0)))
  })

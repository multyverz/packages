import chalk from 'chalk'
import { ProjectError } from '../multiplayer/project.js'

/** Prints project and registry mistakes plainly and lets real bugs keep their stack trace. */
export async function report(run: () => Promise<void> | void): Promise<void> {
  try {
    await run()
  } catch (error) {
    if (!(error instanceof ProjectError)) throw error
    console.error(chalk.red(`\n  ${error.message.replace(/\n/g, '\n  ')}\n`))
    process.exitCode = 1
  }
}

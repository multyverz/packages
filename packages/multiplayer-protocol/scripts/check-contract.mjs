/**
 * Compares src/contract.ts with the pinned canonical contract.
 *
 *   node scripts/check-contract.mjs                       verifies the pinned SHA-256
 *   node scripts/check-contract.mjs <multyverz-checkout>  also reports drift on origin/main
 *
 * Read-only with respect to the multyverz checkout: it only runs `git show`.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const here = (p) => fileURLToPath(new URL(p, import.meta.url))
const digest = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex')

const lock = JSON.parse(readFileSync(here('../contract.lock.json'), 'utf8'))
const local = digest(readFileSync(here('../src/contract.ts'), 'utf8'))
if (local !== lock.sha256) {
  console.error(`contract.ts is ${local}, but contract.lock.json pins ${lock.sha256}`)
  process.exit(1)
}
console.log(`contract.ts matches ${lock.repository}@${lock.commit.slice(0, 7)}`)

const checkout = process.argv[2]
if (checkout) {
  const upstream = execFileSync('git', ['-C', checkout, 'show', `origin/main:${lock.path}`], { encoding: 'utf8' })
  if (digest(upstream) !== lock.sha256) {
    console.error('origin/main has moved past the pinned contract. Re-vendor src/contract.ts and update the lock.')
    process.exit(1)
  }
  console.log('origin/main is unchanged')
}

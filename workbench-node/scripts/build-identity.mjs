import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim()
let commit = process.env.YSS_SOURCE_COMMIT
let state = 'snapshot'
if (!commit) {
  try {
    commit = git('rev-parse', 'HEAD')
    state = git('status', '--porcelain', '--', '.', '../ui') ? 'modified' : 'clean'
  } catch { /* Archives may have no Git metadata. */ }
}
const hash = createHash('sha256')
for (const name of readdirSync('dist', { recursive: true }).filter(s => /\.c?js$/.test(s)).sort()) {
  hash.update(name).update('\0').update(createHash('sha256').update(readFileSync('dist/' + name)).digest())
}
writeFileSync('dist/build-identity.json', JSON.stringify({
  commit: /^[a-f0-9]{40,64}$/.test(commit ?? '') ? commit : null, state, snapshot: hash.digest('hex'), builtAt: new Date().toISOString(),
}))

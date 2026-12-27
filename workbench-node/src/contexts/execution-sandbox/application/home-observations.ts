import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { z } from 'zod'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { sha256 } from '../../../protocol.js'
import { safePath } from '../worktree/verification-sources.js'

export type HomePlaywrightPlan = {
  argv: string[]
  path: string
  names: string[]
  root: string
  config: string
  digest: string
}

type Observation = {
  path: string
  line: number
  name: string
  passed: boolean
  status: 'passed' | 'failed'
  evidence: string
}

const localCLI = ['@playwright/test', 'playwright']
const configName = /^playwright\.config\.[cm]?[jt]s$/
const testName = /\.(?:spec|test)\.[cm]?[jt]s$/
const part = /^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,120}$/u
const origin = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}\/?$/i

function text(root: string, path: string) {
  const file = resolve(root, path)
  if (!file.startsWith(root + sep) || realpathSync(file) !== file) return ''
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 192 * 1024) return ''
  return readFileSync(file, 'utf8')
}

// Run only an installed runner in this checkout. Never ask a package manager to
// resolve a binary, execute project scripts or download a browser on discovery.
function runner(root: string) {
  const manifest = JSON.parse(text(root, 'package.json'))
  for (const dep of localCLI) {
    if (!manifest.devDependencies?.[dep] && !manifest.dependencies?.[dep]) continue
    const path = 'node_modules/' + dep + '/cli.js'
    if (!existsSync(join(root, path))) continue
    const bin = realpathSync(join(root, path))
    if (bin.startsWith(join(root, 'node_modules') + sep) && lstatSync(bin).isFile()) return path
  }
}

// These checks narrow which native tests can contribute evidence. Authority to
// execute project code is still checked by the channel before and during a run.
function eligible(path: string, source: string) {
  if (!source || !scanManagedContent(path, source).clean) return false
  const code = source.replace(/\bprocess\.env\.CI\b/g, 'CI')
  return !/\b(?:webServer|globalSetup|globalTeardown|connectOptions|launchOptions|executablePath|proxy|storageState|httpCredentials|extraHTTPHeaders|authorization|password|accessToken|dotenv|process|require|eval|WebSocket|fetch|request|route|routeFromHAR|routeWebSocket|fulfill|setContent|addInitScript|mock\w*|msw|serviceWorker|evaluate|perform|toHaveScreenshot|toMatchSnapshot)\b/i.test(code) &&
    !/\bimport\s*(?:\(|['"])|\bfrom\s*['"](?!(?:@playwright\/test|playwright\/test)['"])/.test(code)
}

function inspect(root: string, config: string, path: string) {
  const settings = text(root, config)
  const source = text(root, path)
  if (!eligible(config, settings) || !eligible(path, source)) return
  // No address, credentials, arbitrary config or startup command from the model.
  const base = [...settings.matchAll(/\bbaseURL\s*:\s*(['"])([^'"]+)\1/g)]
  if (base.length !== 1 || !origin.test(base[0][2]) || !URL.canParse(base[0][2]) ||
      /\bbaseURL\b|:\/\//.test(settings.replace(base[0][0], '') + source)) return
  if (!/\bfrom\s*['"](?:@playwright\/test|playwright\/test)['"]/.test(source)) return
  const go = [...source.matchAll(/\.goto\s*\(/g)]
  if (!go.length || go.length !== [...source.matchAll(/\.goto\s*\(\s*(['"])\/(?!\/)[^'"\\?#]*\1\s*[,)]/g)].length) return
  // Bind each literal case to its source line. A nearby passing test cannot
  // stand in for a skipped case, a bare assertion, or an unrelated AC.
  const definitions = [...source.matchAll(/^\s*test(?:\.\w+)?\s*\(\s*(['"])([^'"\r\n]{1,220})\1\s*,/gm)]
  const cases = new Map<number, string>()
  for (const [i, def] of definitions.entries()) {
    if (!def[0].trimStart().startsWith('test(') && !/^\s*test\s+\(/.test(def[0])) continue
    const body = source.slice(def.index, definitions[i + 1]?.index)
    if (!/\bawait\s+page\.goto\s*\(/.test(body) ||
        !/\bawait\s+expect\s*\(\s*page(?:\.|\s*\))/.test(body) ||
        !/\.to(?:Be|Have|Contain)\w*\s*\(/.test(body)) continue
    const line = source.slice(0, def.index! + def[0].indexOf('test')).split('\n').length
    cases.set(line, def[2])
  }
  if (!cases.size) return
  return { cases, digest: sha256(JSON.stringify([config, settings, path, source])) }
}

// The runner cleans its output directory. Never point it at an existing report
// tree, a user-selected path, or a symlink outside the working copy.
function outputDir(root: string, digest: string) {
  const folder = join(root, 'node_modules')
  if (realpathSync(folder) !== folder) return
  for (let i = 0; i < 1024; i++) {
    const path = 'node_modules/.yss-playwright-' + digest.slice(0, 16) + '-' + i
    if (!lstatSync(join(root, path), { throwIfNoEntry: false })) return path
  }
}

export async function discoverHomePlaywright(root: string, files?: readonly string[]): Promise<HomePlaywrightPlan[]> {
  const plans: HomePlaywrightPlan[] = []
  try {
    root = realpathSync(root)
    const baseline = files && new Set(files)
    if (baseline && !baseline.has('package.json')) return []
    const cli = runner(root)
    if (!cli) return []
    const configs = (await readdir(root)).filter(name => configName.test(name))
    if (configs.length !== 1) return []
    const config = configs[0]
    if (baseline && !baseline.has(config)) return []
    const settings = text(root, config)
    const dir = /\btestDir\s*:\s*['"](?:\.\/)?([^'"]+)['"]/.exec(settings)?.[1]?.replace(/\/$/, '')
    if (dir && !dir.split('/').every(p => part.test(p))) return []
    const queue = dir ? [dir] : ['e2e', 'tests', 'test', 'playwright']
    let count = 0
    while (queue.length && ++count <= 128 && plans.length < 64) {
      const folder = queue.shift()!
      const full = join(root, folder)
      if (!existsSync(full) || realpathSync(full) !== full || !lstatSync(full).isDirectory()) continue
      for (const item of await readdir(full, { withFileTypes: true })) {
        if (!part.test(item.name) || item.name === 'node_modules') continue
        const path = folder + '/' + item.name
        if (!safePath(path)) continue
        if (item.isDirectory() && queue.length < 128) queue.push(path)
        if (baseline && !baseline.has(path)) continue
        if (!item.isFile() || !testName.test(path) || plans.length >= 64) continue
        const observed = inspect(root, config, path)
        if (!observed) continue
        const output = outputDir(root, observed.digest)
        if (!output) continue
        const argv = ['node', cli, 'test', '--config=' + config, '--reporter=json', '--quiet', '--forbid-only',
          '--no-deps', '--workers=1', '--retries=0', '--repeat-each=1', '--output=' + output,
          '/' + path.replaceAll('.', '[.]') + '$']
        plans.push({ root, config, path, names: [...observed.cases.values()], digest: observed.digest, argv })
      }
    }
  } catch { return [] }
  return plans
}

const reportCase = z.object({
  title: z.string(), file: z.string(), line: z.int().positive(), ok: z.boolean(),
  tests: z.array(z.object({
    status: z.string(), expectedStatus: z.string(), projectId: z.string(),
    results: z.array(z.object({
      status: z.string(), retry: z.int(), duration: z.number().nonnegative(),
      errors: z.array(z.object({ message: z.string().optional() })),
    })),
  })).min(1),
})
const suite = z.object({
  specs: z.array(reportCase).optional(),
  get suites(): z.ZodOptional<z.ZodArray<typeof suite>> { return z.array(suite).optional() },
})
const report = z.object({
  config: z.object({ rootDir: z.string(), configFile: z.string() }),
  suites: z.array(suite), errors: z.array(z.unknown()).length(0),
  stats: z.object({ expected: z.int(), unexpected: z.int(), skipped: z.int(), flaky: z.int() }),
})

export function parseHomePlaywright(plan: HomePlaywrightPlan, result: { code: number | null; output: string; reason?: string }) {
  const cases: Observation[] = []
  const digest = sha256(result.output)
  const unavailable = { cases: [] as Observation[], digest, skipped:0, partial: true, reason: '未取得本次用例的完整原始报告。' }
  if (result.reason || (result.code !== 0 && result.code !== 1)) return unavailable
  try {
    const current = inspect(plan.root, plan.config, plan.path)
    if (!current || current.digest !== plan.digest) return unavailable
    const { config, suites, stats } = report.parse(JSON.parse(result.output))
    if (config.configFile !== join(plan.root, plan.config) || (result.code === 0) !== (stats.unexpected === 0))
      return unavailable
    const todo = [...suites]
    let seen = 0
    while (todo.length) {
      const parent = todo.pop()!
      todo.push(...parent.suites ?? [])
      for (const spec of parent.specs ?? []) {
        seen += spec.tests.length
        if (resolve(config.rootDir, spec.file) !== join(plan.root, plan.path) || current.cases.get(spec.line) !== spec.title) continue
        const measured = spec.tests.every(t => t.expectedStatus === 'passed' && t.results.length === 1 && t.results[0].retry === 0)
        if (!measured) continue
        const passed = spec.ok && spec.tests.every(t => t.status === 'expected' &&
          t.results[0].status === 'passed' && !t.results[0].errors.length)
        const failed = !spec.ok && spec.tests.some(t => t.status === 'unexpected' && t.results[0].status === 'failed' &&
          t.results[0].errors.some(e => /\bexpect\(/.test(e.message ?? '')))
        if (!passed && !failed) continue
        const evidence = sha256(JSON.stringify([digest, plan.digest, spec.line, spec.title, spec.tests.map(t => t.projectId)]))
        cases.push({ name: spec.title, path: plan.path, line: spec.line, passed, status: passed ? 'passed' : 'failed', evidence })
      }
    }
    if (!seen || seen !== stats.expected + stats.unexpected + stats.skipped + stats.flaky) return unavailable
    return { cases, digest, skipped:stats.skipped, partial: cases.length !== current.cases.size || !!stats.skipped || !!stats.flaky, reason: undefined }
  } catch { return unavailable }
}

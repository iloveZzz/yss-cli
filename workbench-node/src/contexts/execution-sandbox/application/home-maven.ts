import { randomBytes } from 'node:crypto'
import { lstat, open, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { sha256 } from '../../../protocol.js'
import { assertionLocations, javaTestSource, type Assertion } from './home-assertions.js'
import { safePath, safeText } from '../worktree/verification-sources.js'

type Failure = { failureLine?:number; errorCode?:string }
type Case = Failure & { name: string; path: string; passed: boolean; partial: boolean; reportDigest: string; assertions:Assertion[]; line?:number; service:boolean }
const className = (path: string) => path.split('src/test/java/').at(-1)!.slice(0, -5).replaceAll('/', '.')

export function mavenBatches(module: string, files: string[]) {
  const plans: { runner: 'maven'; files: string[]; argv: string[] }[] = []
  let batch: string[] = []
  let filter = '-Dtest='
  const flush = () => {
    if (!batch.length) return
    plans.push({
      runner: 'maven', files: batch,
      argv: ['./mvnw', '-o', '-B', '-ntp', ...(module ? ['-pl', module, '-am'] : []), filter,
        '-Dsurefire.failIfNoSpecifiedTests=false', '-DskipTests=false', '-Dmaven.test.skip=false', 'test'],
    })
    batch = []
    filter = '-Dtest='
  }
  for (const file of files) {
    const name = className(file)
    if (!safePath(file) || !/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(name)) continue
    if (batch.length >= 60 || filter.length + 1 + name.length > 1024) flush()
    filter += (batch.length ? ',' : '') + name
    batch.push(file)
  }
  flush()
  return plans
}

// Both the report filename and the suite name must carry this run's suffix.
// Surefire 3.5.x can leave the testcase's own class name unsuffixed.
export function mavenInvocation(argv: string[]) {
  const suffix = 'yss-' + randomBytes(12).toString('hex')
  return { suffix, argv: [...argv, '-Dsurefire.reportNameSuffix=' + suffix] }
}

type Counts = { tests: number; failures: number; errors: number; skipped: number }
type Measured = Failure & { name: string; outcome: 'passed' | 'failed' | 'skipped' | 'error' }
function summary(log: string) {
  const suites = new Map<string, Counts | null>()
  for (const line of stripVTControlCharacters(log).split(/\r?\n/)) {
    const match = /^\[(?:INFO|WARNING|ERROR)\] Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+).* -- in ([\w.$]+)\s*$/.exec(line)
    if (!match) continue
    const [, tests, failures, errors, skipped, name] = match
    suites.set(name, suites.has(name) ? null : { tests: +tests, failures: +failures, errors: +errors, skipped: +skipped })
  }
  return suites
}

// Accept just Surefire's flat XML format. No DTD, entity expansion, external
// references, nested suites, retries or arbitrary text parsed as test results.
function measures(xml: string, expected: string, counts: Counts) {
  // Keep only Java frame locations from CDATA. Discard payload text and
  // markup, including anything that merely resembles another XML element.
  const source = xml.replace(/^\s*<\?xml[^?]*\?>/, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g,
    block=>(block.match(/^[ \t]*at [\w.$]+\([\w.$]+\.java:\d+\)[ \t]*$/gm) ?? []).join('\n'))
  const stack: string[] = []
  const cases: Measured[] = []
  let opened = false
  let reportedClass:string|undefined
  let index = 0
  const tag = /<(\/?)([\w:-]+)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)>/y
  while (index < source.length) {
    const start = source.indexOf('<', index)
    const text = source.slice(index, start < 0 ? undefined : start)
    if (text.trim() && !['failure','error','skipped','system-out','system-err','property'].includes(stack.at(-1) ?? '')) return
    if (start < 0) break
    tag.lastIndex = start
    const el = tag.exec(source)
    if (!el) return
    index = tag.lastIndex
    const [, closing, name, raw, empty] = el
    if (closing) {
      if (raw || empty || stack.pop() !== name) return
      continue
    }
    const parent = stack.at(-1)
    if (!empty) stack.push(name)
    const attr = (key: string) => new RegExp('\\s' + key + '="([^"]*)"').exec(raw)?.[1]
    if (!parent) {
      if (opened || name !== 'testsuite' || attr('name') !== expected ||
          Object.entries(counts).some(([key, count]) => attr(key) !== String(count)) ||
          (attr('flakes') ?? '0') !== '0') return
      opened = true
    } else if (name === 'testcase' && parent === 'testsuite') {
      const title = attr('name')
      const klass=attr('classname')
      if (!title || !klass || (klass!==expected && klass!==expected.split('(')[0]) ||
          (reportedClass && klass!==reportedClass) || cases.length >= counts.tests) return
      reportedClass=klass
      cases.push({ name: title, outcome: 'passed' })
    } else if ((name === 'failure' || name === 'skipped' || name==='error') && parent === 'testcase') {
      const item = cases.at(-1)!
      if (item.outcome !== 'passed') return
      item.outcome = name === 'failure' ? 'failed' : name
      if (name === 'failure' && !empty &&
          /(?:^|\.)(?:AssertionError|AssertionFailedError|MultipleFailuresError|ComparisonFailure)$/.test(attr('type') ?? '')) {
        // Only the failing test's own frame can locate its assertion. A
        // helper/fixture exception is reported, never used as a product gap.
        const trace=source.slice(index,source.indexOf('</failure>',index))
        const clazz=expected.split('(')[0]
        const frame=trace.split('\n').map(line=>line.trim()).find(line=>line.startsWith('at '+clazz+'.'))
        if (frame?.startsWith('at '+clazz+'.'+item.name.split('(')[0]+'('))
          item.failureLine=Number(/\.java:(\d+)\)$/.exec(frame)?.[1]) || undefined
        const code=/&quot;code&quot;\s*:\s*&quot;([A-Z][A-Z_0-9]{2,63})&quot;/.exec(raw)?.[1]
        if (code && safeText(code)) item.errorCode=code
      }
    } else if (!(name === 'properties' && parent === 'testsuite') &&
        !(name === 'property' && parent === 'properties') &&
        !(['system-out', 'system-err'].includes(name) && ['testcase', 'testsuite'].includes(parent))) return
  }
  if (!opened || stack.length || cases.length !== counts.tests ||
      cases.filter(c => c.outcome === 'failed').length !== counts.failures ||
      cases.filter(c => c.outcome === 'error').length !== counts.errors ||
      cases.filter(c => c.outcome === 'skipped').length !== counts.skipped) return
  return cases
}

async function freshReport(path: string, start: number) {
  const snapshot = await lstat(path)
  if (!snapshot.isFile() || snapshot.nlink !== 1 || snapshot.mtimeMs < start || snapshot.size > 4 * 1024 * 1024 ||
      await realpath(path) !== path) return
  const fd = await open(path, 'r')
  try {
    const file = await fd.stat()
    if (file.ino !== snapshot.ino || file.dev !== snapshot.dev || file.size !== snapshot.size) return
    const xml = await fd.readFile('utf8')
    if ((await fd.stat()).mtimeMs === snapshot.mtimeMs) return xml
  } finally { await fd.close() }
}

export async function readMavenCases(root: string, files: string[], suffix: string, start: string, output: string, code: number) {
  const cases: Case[] = []
  let skipped=0
  const reports: string[] = []
  const suites = summary(output)
  if (/^yss-[a-f0-9]{24}$/.test(suffix) && Number.isFinite(Date.parse(start)) &&
      (code === 0 ? /\[INFO\] BUILD SUCCESS/.test(output) : code === 1 && /\[INFO\] BUILD FAILURE/.test(output))) {
    for (const path of files) {
      const name = className(path)
      const counts = suites.get(name)
      if (!counts || !counts.tests || counts.tests > 5000 ||
          !safePath(path) || ((counts.failures || counts.errors) && !code)) continue
      const mod = path.slice(0, path.indexOf('src/test/java/'))
      const report = join(root, mod, 'target', 'surefire-reports', 'TEST-' + name + '-' + suffix + '.xml')
      try {
        const xml = await freshReport(report, Date.parse(start))
        if (!xml || await realpath(join(root, path)) !== join(root, path)) continue
        const rows = measures(xml, name + '(' + suffix + ')', counts)
        if (!rows) continue
        skipped+=counts.skipped
        const reportDigest = sha256(xml)
        reports.push(reportDigest)
        const source = await readFile(join(root, path), 'utf8')
        // Database availability alone says nothing about the service path.
        // Require a live server, a client call in this case and an HTTP check.
        const java = javaTestSource(source)
        const http = /@SpringBootTest\s*\([^)]*\bRANDOM_PORT\b/.test(java.code) &&
          /\bHttpClient\b/.test(java.code) && /\.send(?:Async)?\s*\(/.test(java.code)
        for (const row of rows) {
          if (row.outcome === 'skipped') continue
          const methodName=/^([\p{L}_$][\p{L}\p{N}_$]*)(?:\([\w., $[\]]*\)\[\d+\])?$/u.exec(row.name)?.[1]
          if (!methodName) continue
          const methods=[...java.code.matchAll(new RegExp('\\bvoid\\s+' + methodName.replaceAll('$', '[$]') + '\\s*\\(', 'g'))]
          if (methods.length!==1) {
            // Reported but inherited/ambiguous bodies have no reliable line.
            const title=name.split('.').at(-1)!+'.'+row.name
            if (title.length<=300 && safeText(title))
              cases.push({name:title,path,passed:row.outcome==='passed',partial:true,service:false,reportDigest,assertions:[]})
            continue
          }
          const [method]=methods
          const body = java.method(method.index)
          const assertions=assertionLocations(path,source,method.index,method.index+body.length,body)
            .filter(a=>row.outcome==='passed' || a.line===row.failureLine)
          const partial = java.simulated || !assertions.length
          const service=http && /\b(?:request|send|post|get|put|patch|delete)\s*\(\s*"(?:(?:GET|POST|PUT|PATCH|DELETE)"|\/api\/)/.test(body) &&
            /\bassert\w*\s*\([^;]*\.statusCode\s*\(\)/.test(body)
          const caption = /@DisplayName\s*\(\s*"([^"\\\r\n]{1,100})"\s*\)\s*(?:@Test\s*)?(?:public\s*)?$/.exec(source.slice(0, method.index))?.[1]
          const title = name.split('.').at(-1)! + '.' + row.name + (caption ? ' · ' + caption : '')
          if (title.length <= 300 && safeText(title))
            cases.push({ name: title, path, passed: row.outcome === 'passed', partial, service, reportDigest, assertions,
              failureLine:row.failureLine, errorCode:row.errorCode,
              line:source.slice(0,method.index).split('\n').length })
        }
      } catch { /* No verified case from this suite. Never adopt a previous XML file. */ }
    }
  }
  return { cases, skipped, digest: sha256(JSON.stringify([sha256(output), suffix, reports])) }
}

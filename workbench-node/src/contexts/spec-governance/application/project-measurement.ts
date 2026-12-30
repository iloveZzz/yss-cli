import yaml from 'js-yaml'
import { z } from 'zod'
import { testClauseIds } from '../../../protocol/spec-reader.js'

// Optional exact scalar comparisons against an existing, redacted JSON artifact.
// This restricted pointer syntax has no expressions, wildcards or prototype walks.
export const reading = z.object({
  path: z.string().min(1).max(256),
  pointer: z.string().max(256).regex(/^(?:\/[\p{L}\p{N}_.-]+){1,16}$/u),
  value: z.union([z.string().min(1).max(256), z.int(), z.boolean()]),
}).strict()

export function matchesReading(doc: unknown, { pointer, value }: z.infer<typeof reading>) {
  for (const part of pointer.slice(1).split('/')) {
    if (!doc || typeof doc !== 'object' || !Object.hasOwn(doc, part) ||
        Array.isArray(doc) && !/^(?:0|[1-9]\d*)$/.test(part)) return false
    doc = (doc as Record<string, unknown>)[part]
  }
  return doc === value
}

type Artifact = { doc?: unknown; error?: string; cases?: Map<string, string[]> }
const report = z.object({
  success: z.literal(true), numFailedTests: z.literal(0), numFailedTestSuites: z.literal(0),
  numTotalTests: z.int().positive(), numPassedTests: z.int().nonnegative(),
  numPendingTests: z.int().nonnegative().optional(), numTodoTests: z.int().nonnegative().optional(),
  numPendingTestSuites: z.literal(0).optional(), snapshot: z.object({ failure: z.literal(false).optional() }).optional(),
  testResults: z.array(z.object({
    name: z.string().min(1).max(256), status: z.literal('passed'),
    assertionResults: z.array(z.object({
      title: z.string().min(1), fullName: z.string().optional(), status: z.string(), failureMessages: z.array(z.string()),
    })),
  })).min(1),
})

// Only explicit test outcomes are terminal here. A failed business operation
// or a visible "待确认" message can be the expected observation.
export function executionGap(value: string) {
  const text = value.normalize('NFKC').trim()
  const status = /^(?:实际[ ·:]*)?(?:未通过|失败|(?:已|被)?跳过|(?:暂未|尚未|未能|未|没有|待)(?:实际)?(?:执行|运行|实测|测试|验证|核验)(?:本条|此项|该项|该场景|本场景|本用例|此场景|过)?|skipped|failed|pending|todo|not run)(?:$|[,:。;!.\s])/i
  if (status.test(text)) return true
  return text.split(/[。;,\n]/).some(sentence => {
    const prefix = /^\s*(?:本次|此次|本条|本项|原|该)?(?:运行器|测试用例|测试|用例|断言|实测|验收|核对|验证|复验|检查|执行|test|case)(?:结果|状态)?[ ·:]*|^\s*(?:结果|此次|本次|本条|本项|实际)[ ·:]*/i.exec(sentence)
    return !!prefix && status.test(sentence.slice(prefix[0].length))
  })
}

// A test title locates an assertion, never grants a service verdict. Keep
// status per clause so an unrelated filtered test is not counted as a pass.
export function readArtifact(path: string, bytes: Buffer): Artifact {
  const text = bytes.toString('utf8').trim()
  const invalid = { error: '运行报告不完整或未通过，请核对原件和失败记录。' }
  if (!text || text.length <= 1024 && !text.includes('\n') && executionGap(text)) return invalid
  if (!/\.json$/i.test(path)) return {}
  let doc: unknown
  try {
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    doc = JSON.parse(json)
    const format = (doc as { format?: unknown })?.format
    // JSON.parse would silently keep the last version or run on duplicate keys.
    if (/\.yss-(?:contract|build|runtime|deployment)\.json$/i.test(path) ||
        typeof format === 'string' && /^yss-/.test(format) || doc && typeof doc === 'object' && Object.hasOwn(doc, 'run'))
      yaml.load(json, { schema: yaml.JSON_SCHEMA })
  } catch { return { error: '实测 JSON 原件无法完整读取。' } }
  if (doc && typeof doc === 'object' && Object.keys(doc).length === 1 &&
      Object.entries(doc).some(([k,v]) => /^(?:status|result|outcome)$/.test(k) &&
        typeof v === 'string' && executionGap(v))) return invalid
  if (!/\.vitest\.json$/i.test(path) && !(doc && typeof doc === 'object' && Object.hasOwn(doc, 'testResults')))
    return { doc }
  const parsed = report.safeParse(doc)
  if (!parsed.success) return invalid
  const { numTotalTests, numPassedTests, numPendingTests, numTodoTests, testResults } = parsed.data
  const cases = new Map<string, string[]>()
  let total = 0, passed = 0, todo = 0
  for (const suite of testResults) for (const row of suite.assertionResults) {
    total++
    if (row.failureMessages.length || !['passed', 'pending', 'skipped', 'todo', 'disabled'].includes(row.status)) return invalid
    if (row.fullName !== undefined && row.fullName !== row.title && !row.fullName.endsWith(' ' + row.title)) return invalid
    if (row.status === 'passed') passed++
    if (row.status === 'todo') todo++
    for (const id of new Set(testClauseIds(row.title))) {
      const list = cases.get(id) ?? []
      list.push(row.status === 'passed' ? suite.name : '')
      cases.set(id, list)
    }
  }
  if (total !== numTotalTests || passed !== numPassedTests || !passed ||
      numPendingTests !== undefined && numPendingTests !== total - passed - todo ||
      numTodoTests !== undefined && numTodoTests !== todo) return invalid
  return { doc, cases }
}

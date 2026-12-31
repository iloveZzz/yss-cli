import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, fsyncSync, lstatSync, openSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { acceptanceChecks, acceptanceMethod, expectedResult, verificationNeeds } from '../../../protocol/acceptance-criteria.js'
import type { ManualMeasurement, ServiceReading } from '../../../protocol/board-progress.js'
import type { ReaderClause } from '../../../protocol/spec-reader.js'
import { projectFile, readLocal, syncDirectory } from '../../../kernel/app-paths.js'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { deliveryDirectory } from './spec-reader.js'
import { executionGap, readArtifact } from './project-measurement.js'
import { measured, substitute } from './project-proof.js'

type Stamp = { path: string; sha256: string }
export type MeasurementPlan = {
  project: string; root: string; specId: string; version: string
  ac: ReaderClause; previous: string; inputs: Stamp[]; artifacts: string[]
  scope: '本地交互' | '真实服务'; target?: string; peers?: string[]
  token: string
}

// This form can only produce a single observed business result. Do not
// downgrade a test report, a contract, a deployment or a structured reading.
export function manualScope(ac: ReaderClause, scope: string, outputs: Stamp[], target?: string) {
  const needs = verificationNeeds(ac)
  if ((scope !== '本地交互' && scope !== '真实服务') || needs.invalid || needs.browser ||
      (needs.service && scope !== '真实服务') || (needs.environment && needs.environment !== target) ||
      (target && target.length > 200) || acceptanceMethod(ac).kind !== 'measured' ||
      !expectedResult(ac) || acceptanceChecks(ac).length !== 1 ||
      outputs.some(f => /\.(?:vitest|yss-[a-z-]+)\.json$/i.test(f.path))) return
  return scope
}

const invalid = (message: string): never => { throw new WorkbenchError('INVALID_INPUT', message) }
const normalize = (s: string) => s.normalize('NFKC').replace(/[\s。.!！,，]/g, '').toLowerCase()

// Keep the tester's original verbatim. No file name, user path, caller-supplied
// digest, pass date, target project or importable result is trusted here.
function validateOriginal(plan: MeasurementPlan, input: ManualMeasurement) {
  const { observation, original, environment, result } = input
  const raw = normalize(original)
  if (raw.length < 10 || raw === normalize(observation) || raw === normalize(expectedResult(plan.ac) ?? '') ||
      !/[\p{L}\p{N}]/u.test(raw) || new Set(raw).size < 4 ||
      [original, original.trim(), original.trim() + '\n'].some(s => plan.artifacts.includes(sha256(s))))
    invalid('请提供本次独立的页面读数或响应原文，不能沿用上次文件或重复结论。')
  if (normalize(observation) === normalize(expectedResult(plan.ac) ?? '') ||
      /^(?:通过|完成|成功|正常|符合预期|失败|未通过|ok|passed|failed)$/i.test(normalize(observation)) ||
      (result === 'passed' && (!measured(observation) || executionGap(original))))
    invalid('请填写实际看到的变化或数值，核对结果与原始记录是否一致。')
  if (!input.confirmed || [original, observation, environment].some(value =>
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]|(?:^|\D)(?:1[3-9]\d{9}|\d{17}[\dXx])(?:$|\D)|(?:authorization|set-cookie|cookie)\s*[:=]/iu.test(value) ||
      !scanManagedContent('本人复验', value).clean))
    invalid('请先脱敏，移除个人信息、凭据或不可读内容。')
  if (plan.target && !environment.includes(plan.target)) invalid('请填写要求的实测环境。')
  if (plan.scope === '真实服务') {
    const http = /(?:\bHTTP(?:\/[\d.]+)?\s+|["']?(?:status(?:Code)?|状态码)["']?\s*[:=]\s*)[1-5]\d{2}\b/i
    if ([environment, observation, original].some(substitute) || !http.test(original) ||
        !/[\p{L}\p{N}]{2}/u.test(original.replace(http, '')))
      invalid('真实服务需要脱敏的响应状态码和实际读回，不能用模拟内容代替。')
  }
  const extension = /^\s*[{[]/.test(original) ? 'json' : 'txt'
  const parsed = readArtifact('original.' + extension, Buffer.from(original))
  if (parsed.error || parsed.cases || parsed.doc && typeof parsed.doc === 'object' &&
      ('format' in parsed.doc || 'run' in parsed.doc))
    invalid('请粘贴完整的脱敏业务读数。运行报告和联调原件需由原工程提交。')
  if (result === 'passed' && parsed.doc && typeof parsed.doc === 'object' &&
      Object.entries(parsed.doc).some(([k,v]) => /^(?:testResult|testStatus|outcome|verdict)$/i.test(k) &&
        typeof v === 'string' && executionGap(v)))
    invalid('原始记录中有未通过或未执行的测试，不能登记为符合预期。')
  return extension
}

// The existing evidence directory must already be inside this checkout. The
// caller re-reads the complete result through the same review path before we
// acknowledge it. Exclusive creation and inode checks protect existing files.
export function saveMeasurement(plan: MeasurementPlan, input: ManualMeasurement, at: string, verify: (record: string) => boolean) {
  const extension = validateOriginal(plan, input)
  const { root, inputs, specId, version, ac, scope, target, peers, previous } = plan
  const { observation, environment, original, result } = input
  const recordId = 'self-' + randomUUID()
  const artifact = 'proofs/' + recordId + '.' + extension
  const step = ac.headers?.findIndex(h => /前提与操作|操作步骤|测试步骤/.test(h)) ?? -1
  const record = {
    specId, version, recordId, stages: ['verification'], clauses: [ac.id],
    actor: '本机本人', at, kind: '本人复验', environment, scenario: ac.title || ac.id,
    action: step < 0 ? ac.title || ac.id : ac.cells?.[step] || ac.title || ac.id,
    observation: (result === 'passed' ? '通过' : '失败') + ' · ' + observation,
    limits: '本人按本版步骤实测，仅限所填环境和本次读数。未经自动化或业务签收确认。',
    source: '本人实测 · ' + artifact, references: [{ recordId: previous, version }],
  }
  const body = JSON.stringify(record)
  const manifest = JSON.stringify({
    format: 'yss-evidence/1', specId, version, files: inputs,
    operations: [{ id: recordId, scope, target, peers, environment,
      artifacts: [{ path:artifact, sha256:sha256(original) }],
      checks: [{ clause:ac.id, recordId, sha256:sha256(body) }] }],
  })
  if (!scanManagedContent('复验记录', body).clean || !scanManagedContent('复验清单', manifest).clean)
    invalid('实测材料含敏感信息，请脱敏后再保存。')
  const created: { path: string; dev: number; ino: number; digest: string }[] = []
  try {
    const base = projectFile(root, deliveryDirectory)
    const proofs = projectFile(root, deliveryDirectory + '/proofs')
    if (readdirSync(base).filter(file => file.endsWith('.json')).length > 498)
      invalid('工程实测目录达到读取上限，请先归档历史材料。')
    function add(dir: string, file: string, text: string) {
      const path = join(dir, file)
      const fd = openSync(path, 'wx', 0o600)
      try {
        const { dev, ino } = fstatSync(fd)
        created.push({ path, dev, ino, digest:sha256(text) })
        writeFileSync(fd, text)
        fsyncSync(fd)
      } finally { closeSync(fd) }
      syncDirectory(dir)
    }
    add(proofs, recordId + '.' + extension, original)
    add(base, recordId + '.proof.json', manifest)
    // Publish the observation last. The old measurement remains addressable.
    add(base, recordId + '.json', body)
    if (!verify(recordId)) invalid('当前版本无法核实本次材料，未登记。请刷新查看最新复验结果。')
  } catch (error) {
    let clean = true
    for (const entry of created.reverse()) {
      try {
        const info = lstatSync(entry.path)
        if (info.dev !== entry.dev || info.ino !== entry.ino ||
            sha256(readLocal(entry.path, 512 * 1024)) !== entry.digest) { clean = false; continue }
        unlinkSync(entry.path)
      } catch { clean = false }
    }
    if (!clean) throw new WorkbenchError('RECOVERY_REQUIRED', '复验记录未核实，请先检查工程内的 ' + recordId + '，不要重复保存。', 409)
    if (error instanceof WorkbenchError) throw error
    throw new WorkbenchError('INVALID_INPUT', '未能新增实测材料，请核对工程目录与写入权限。', 409)
  }
}

// A local integration run can return business readings without giving the
// runner a review or completion grant. Do not import raw HTTP envelopes.
export function verifyServiceReading(ac: ReaderClause, reading: ServiceReading, since: string) {
  const {environment, observation, samples, result} = reading
  const at = Date.parse(reading.at)
  if (!Number.isFinite(at) || !Number.isFinite(Date.parse(since)) || at < Date.parse(since) || at > Date.now() ||
      !scanManagedContent('服务实测', JSON.stringify(reading)).clean)
    invalid('实测时间或内容与本轮复验不符。')
  const values = [environment,observation,...samples.flatMap(s=>[s.action,s.readback])]
  if (values.some(value => substitute(value) || !scanManagedContent('服务实测',value).clean ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufffd]|(?:^|\D)(?:1[3-9]\d{9}|\d{17}[\dXx])(?:$|\D)|(?:authorization|set-cookie|cookie|password|token|bearer)\b/iu.test(value)))
    invalid('服务读回不能含凭据、个人资料或模拟结果。')
  if (normalize(observation) === normalize(expectedResult(ac) ?? '') ||
      new Set(samples.map(s=>normalize(s.action))).size !== samples.length ||
      samples.some(s=>normalize(s.readback).length < 4 || normalize(s.action)===normalize(s.readback) ||
        normalize(s.readback)===normalize(observation) || normalize(s.readback)===normalize(expectedResult(ac) ?? '')) ||
      result === 'passed' && (!measured(observation) || samples.some(s => !measured(s.readback) || s.status<200 || s.status>=300)))
    invalid('服务实测缺少独立业务读回，已保留待验证状态。')
}

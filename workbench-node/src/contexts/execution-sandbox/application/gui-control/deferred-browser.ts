import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { BrowserProgress, GuiLeaseHolderSummary, PendingVerification } from '../../../../protocol/contracts/gui-control.js'
import type { GuiMediaStore } from '../../../capability-tools/index.js'
import { checkUrlAgainstOriginPolicy, getGovernedGuiGuide } from '../../domain/gui-control-policy.js'
import type { CuaToolCallResult } from '../../infrastructure/cua-client.js'
import { prototypeDigest } from '../../infrastructure/gui-prototype-preview.js'
import { buildGuiToolDefinitions, prototypeRequest } from './gui-tool-pack.js'
import type { GuiRoundBroker, GuiRoundBrokerParams } from './gui-types.js'

export function verificationFileDigest(roots: readonly string[], file: string) {
  for (const root of roots) {
    const digest = prototypeDigest(root, file)
    if (digest) return digest
  }
  return undefined
}

type Args = Record<string, unknown>
function failure(errorCode: string, rawText: string): CuaToolCallResult {
  return { ok: false, isError: true, errorCode, content: [{ type: 'text', text: rawText }], rawText }
}

// Persist neither URL credentials/queries nor a path outside the original checkout.
function targetFor(p: GuiRoundBrokerParams, args: Args) {
  const root = p.checkoutRoot ?? p.effectiveWorkspaceRoots[0]
  const file = String(args.prototype_file ?? '').trim()
  const digest = file && root && prototypeDigest(root, file)
  if (digest) return { kind: 'prototype' as const, target: relative(root, file), targetDigest: digest }
  if (!file && typeof args.url === 'string' && URL.canParse(args.url)) {
    const url = new URL(args.url)
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash &&
      !/[A-Za-z0-9_-]{32,}/.test(url.pathname)) {
      return { kind: 'website' as const, target: url.href, targetDigest: sha256(url.href) }
    }
  }
  return { kind: 'manual' as const, target: '原页面需人工核对', targetDigest: sha256(JSON.stringify([file, args.url])) }
}

// A successful prepare is not evidence. Only a fresh observation of the exact page qualifies.
export function observedTarget(result: CuaToolCallResult, url: string, expected?: string) {
  if (!result.ok || !url) return false
  const data = (result.structured?.structured ?? result.structured ?? {}) as Args
  const page = (data.page ?? data) as Args
  const location = page.url ?? data.url ?? data.active_url ?? result.structured?.url
  if (location !== url || data.degraded || data.error || page.error) return false
  const readable = (part: unknown): string[] => {
    if (typeof part === 'string') return [part]
    if (Array.isArray(part)) return part.flatMap(readable)
    if (!part || typeof part !== 'object') return []
    const node = part as Args
    if (node.secure || node.is_secure) return []
    return [node.name, node.text, node.visible_text, node.children].flatMap(readable)
  }
  const text = [data.refs, data.content_refs, data.nodes, data.elements, data.text, data.visible_text,
    data.content, data.tree, data.interactive].flatMap(readable)
  return text.some(line => expected ? line.includes(expected) : /[\p{L}\p{N}]/u.test(line))
}

export function deferredBrowser(p: GuiRoundBrokerParams, media: GuiMediaStore,
  bind: (params: GuiRoundBrokerParams) => Promise<GuiRoundBroker>,
  holder: () => GuiLeaseHolderSummary | undefined, listen: (fn: () => void) => () => void): GuiRoundBroker {
  const { jobId, policy } = p
  const progress: BrowserProgress = { state: 'unused', items: [] }
  const { downloadsDir } = media.ensureRoundDir(p)
  const stagingDir = join(tmpdir(), 'yss-cua-staging', jobId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || randomUUID())
  const staged = new Set<string>()
  let broker: GuiRoundBroker | undefined
  let bound: 'prototype' | 'website' | 'files' | undefined
  let unsubscribe: (() => void) | undefined
  let waiting: { args: Args; item: PendingVerification } | undefined
  let observing: { item: PendingVerification; url: string } | undefined
  let closing = false
  let queue = Promise.resolve()
  let cached: { key: string; result: CuaToolCallResult } | undefined
  const notify = (state: BrowserProgress['state']) => {
    progress.state = state
    progress.holderConversationId = state === 'busy' ? holder()?.conversationId : undefined
    p.traceHooks?.onBrowserProgress?.(structuredClone(progress))
  }
  const valid = () => !closing && p.isWorkspaceStillValid() && p.reverifyBeforeExecute().ok
  const enqueue = (run: () => Promise<CuaToolCallResult>) => {
    const task = queue.then(run)
    queue = task.then(() => undefined, () => undefined)
    return task
  }
  const release = async (switching: boolean) => {
    const old = broker
    broker = bound = cached = observing = undefined
    await old?.cleanup({ switching })
  }
  const blocked = failure('GUI_LEASE_CONFLICT', '浏览器正由其他会话使用。请先完成其余工作，不要重复尝试或改用个人浏览器。')
  const revoked = failure('TOOL_CHANNEL_REVOKED', '会话或授权已失效。')
  const observe = (result: CuaToolCallResult, callId: string) => {
    if (!observing || !valid() || !observedTarget(result, observing.url, observing.item.expectedText)) return
    if (observing.item.kind === 'prototype' && p.checkoutRoot &&
        prototypeDigest(p.checkoutRoot, join(p.checkoutRoot, observing.item.target)) !== observing.item.targetDigest) {
      observing.item.status = 'stale'
      observing.item.reason = '原型已变化'
      observing = undefined
      notify('ready')
      return
    }
    const evidence = media.listEvidenceItems(jobId).findLast(e =>
      e.jobId === jobId && e.toolCallId === callId && (e.toolName === 'cua_get_browser_state' || e.observation === 'verified') && e.outcome === 'confirmed')
    if (!evidence) return
    observing.item.status = 'passed'
    observing.item.evidence = [evidence.id]
    observing.item.reason = '已核对目标页面'
    observing = undefined
    notify('ready')
  }
  async function retry(final = false) {
    if (!waiting || !valid() || holder() || (!final && bound === 'prototype')) return blocked
    const { args, item } = waiting
    try { await p.checkRetryAccess?.() }
    catch {
      unsubscribe?.()
      waiting = undefined
      item.reason = '原会话或工程权限已失效'
      notify('unavailable')
      return revoked
    }
    if (!valid() || holder()) return blocked
    waiting = undefined
    unsubscribe?.()
    item.retryCount = 1
    notify('retrying')
    const result = await prepare(args, undefined, true)
    if (valid() && result.ok && broker && item.kind !== 'manual') {
      const callId = randomUUID()
      observe(await broker.invokeTool('cua_get_browser_state', {}, callId), callId)
    }
    return result
  }
  async function prepare(args: Args, call?: string, retrying = false): Promise<CuaToolCallResult> {
    if (!valid()) return revoked
    const request = prototypeRequest(p, args)
    if (request.error) return failure('POLICY_DENIED', request.error)
    const file = request.file
    if (file) {
      if (!verificationFileDigest(p.effectiveWorkspaceRoots,file))
        return failure('POLICY_DENIED', '原型文件不存在、格式无效或超出授权目录。请在当前工程的可读目录核对静态 HTML 文件。')
      args = { ...args, prototype_file: file }
    }
    if (args.url && (typeof args.url !== 'string' ||
        checkUrlAgainstOriginPolicy(args.url, policy.blockedSites).decision !== 'allow'))
      return failure('POLICY_DENIED', '网址未通过访问策略。')
    const target = targetFor(p, args)
    const expectedText = typeof args.verify_text === 'string' && args.verify_text.trim().length <= 120 &&
      !/token|password|secret|密码|验证码|[\r\n]/i.test(args.verify_text) ? args.verify_text.trim() : undefined
    if (args.verify_text !== undefined && !expectedText)
      return failure('INVALID_ARGS', '请提供 1 至 120 个字符的非敏感核对文案。')
    const key = JSON.stringify([target.target, target.targetDigest, expectedText, args.capture_mode])
    let item = progress.items.find(i => i.target === target.target && i.targetDigest === target.targetDigest && i.expectedText === expectedText)
    if (!file && cached?.key === key) return cached.result
    if (!file && waiting && !retrying) {
      if (waiting.item !== item && !item) {
        progress.items.push({ id: randomUUID(), sourceRoundId: jobId, ...target, expectedText,
          reason: '浏览器正在使用中', status: 'pending', retryCount: 0 })
        notify('busy')
      }
      return holder() || waiting.item !== item ? blocked : retry(true)
    }
    if (item?.retryCount && !retrying && item.status === 'pending') return blocked
    const mode = file ? 'prototype' : 'website'
    const configured = file ? { ...policy, browserProfileMode: 'isolated_new' as const, browserProfileName: undefined }
      : { ...policy, allowProjectPrototypePreview: false }
    if (broker && mode !== bound) await release(true)
    if (!retrying) notify('preparing')
    let result: CuaToolCallResult
    try {
      if (!broker) {
        broker = await bind({ ...p, policy: configured })
        bound = mode
        staged.forEach(path => broker!.registerStagedFile(path))
      }
      if (!valid()) { await release(false); return revoked }
      result = await broker.invokeTool('cua_browser_prepare', args, call)
    } catch (error) {
      const busy = error instanceof WorkbenchError && error.code === 'GUI_LEASE_CONFLICT' &&
        error.context?.leaseKind === 'isolated_named'
      if (!busy && (!(error instanceof WorkbenchError) || error.code !== 'GUI_RUNTIME_NOT_READY')) throw error
      result = busy ? blocked : failure('GUI_RUNTIME_NOT_READY', '浏览器暂不可用，请继续其他工作。')
    }
    if (result.ok && result.structured?.driverPrepared === false)
      result = failure('PREPARE_FAILED', '未能绑定受控浏览器。')
    if (result.ok && !valid()) { await release(false); return revoked }
    if (result.ok) {
      if (expectedText && !item) {
        item = { id: randomUUID(), sourceRoundId: jobId, ...target, expectedText,
          status: 'pending', retryCount: 0, reason: '尚未核对指定文案' }
        progress.items.push(item)
      }
      if (item?.kind === 'manual') item.reason = '请在原页面核对结果'
      cached = { key, result }
      observing = item ? { item, url: String(result.structured?.previewUrl ?? target.target) } : undefined
      notify('ready')
      return result
    }
    await release(true)
    if (!valid()) return revoked
    const busy = result.errorCode === 'GUI_LEASE_CONFLICT'
    const recoverable = busy || /NOT_READY|OFFLINE|CAPACITY|LIMIT|QUOTA|PREPARE_FAILED|UNAVAILABLE|MAX_TABS/.test(result.errorCode ?? '')
    if (recoverable) {
      const pending: PendingVerification = item ?? { id: randomUUID(), sourceRoundId: jobId, ...target,
        expectedText, reason: '', status: 'pending', retryCount: 0 }
      pending.reason = busy ? '浏览器正在使用中' : '浏览器暂不可用'
      if (!item) progress.items.push(pending)
      if (busy && !retrying && !waiting && (pending.kind !== 'manual' || !args.url) && !p.verificationOnly) {
        waiting = { args: { ...args }, item: pending }
        unsubscribe = listen(() => { void enqueue(retry).catch(() => notify('unavailable')) })
      }
    }
    notify(busy ? 'busy' : 'unavailable')
    if (busy && waiting && !holder() && !closing) void enqueue(retry).catch(() => notify('unavailable'))
    return result
  }
  return {
    policy, jobId, sessionTag: jobId, downloadsDir, stagingDir, browserProgress: progress,
    toolDefinitions: buildGuiToolDefinitions(policy, { omitNativeDiscoveryTools: true }),
    get recordingActive() { return !!broker?.recordingActive },
    get ephemeralPreviewOrigin() { return broker?.ephemeralPreviewOrigin },
    registerStagedFile(path) { staged.add(path); broker?.registerStagedFile(path) },
    invokeTool: (name, args, call) => enqueue(async () => {
      if (!valid()) return revoked
      if (name === 'cua_get_guide') {
        const text = getGovernedGuiGuide(typeof args.topic === 'string' ? args.topic : undefined, policy)
        return { ok: true, rawText: text, content: [{ type: 'text', text }] }
      }
      if (name === 'cua_browser_prepare') return prepare(args, call)
      if (!broker && name.startsWith('cua_spreadsheet_')) {
        broker = await bind({ ...p, policy: { ...policy, browserProfileMode: 'isolated_new', allowProjectPrototypePreview: false } })
        bound = 'files'
        staged.forEach(path => broker!.registerStagedFile(path))
      }
      if (!broker) return failure('BROWSER_NOT_PREPARED', '请先准备浏览器。')
      if (bound === 'prototype' && typeof args.url === 'string' && URL.canParse(args.url) &&
          new URL(args.url).origin !== broker.ephemeralPreviewOrigin)
        return failure('BROWSER_NOT_PREPARED', '请先通过 cua_browser_prepare 按会话设置打开普通网址。')
      if (name !== 'cua_get_browser_state') cached = undefined
      const callId = call || randomUUID()
      const result = await broker.invokeTool(name, args, callId)
      if (name === 'cua_get_browser_state' || result.structured?.structured) observe(result, callId)
      return result
    }),
    async cleanup(opts) {
      if (!opts?.crashed && waiting && !holder() && valid())
        await enqueue(() => retry(true)).catch(() => notify('unavailable'))
      closing = true
      unsubscribe?.()
      await queue
      await broker?.cleanup(opts)
      if (!broker) rmSync(stagingDir, { recursive: true, force: true })
      if (progress.state !== 'unused') notify('released')
    },
  }
}

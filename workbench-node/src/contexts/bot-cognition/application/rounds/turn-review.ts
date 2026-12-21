import { inflateSync } from 'node:zlib'
import { sha256 } from '../../../../protocol.js'
import type { ModelRow } from '../../../../store.js'
import { scanManagedContent } from '../../../../kernel/security/sanitize.js'
import { isProtectedFileName } from '../../../../kernel/paths.js'
import { recordedJob } from '../../../../kernel/storage/history.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { computeBotFolderScope, parseBotAssistantOptions } from '../admin/admin-types-and-options.js'
import type { ScopeAccess } from '../related-folders.js'
import { BOT_CATALOG_KIND, BOT_CONVERSATION_KIND, BOT_EVIDENCE_KIND, BOT_OPTIONS_KIND, type RoundRuntimeContext } from './round-types.js'

type Area = { repo: string; directories?: string[] }
const homeKey = /^([^/]+@[0-9a-f]{16})\/(.+)$/
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter(v => typeof v === 'string') : []

// Resolve the original receipt in today's allowed scope. A matching basename is never sufficient.
async function areas(ctx: RoundRuntimeContext, conv: ModelRow, bot: ModelRow, access: ScopeAccess, keys: string[]) {
  const result = new Map<string, Area>()
  const checkout = asObject(bot.checkout)
  const id = String(checkout.projectId ?? '')
  const assistant = String(bot.assistantId ?? conv.ownerId)
  const catalog = ctx.directoryRepo.find(BOT_CATALOG_KIND, 'main')
  if (!asArray(catalog?.assistants).some(item => item.id === assistant && !item.archived)) return result
  if (ctx.contextSync?.isConversationInvalidated(String(conv.id))) return result
  const channel = asArray(catalog?.channels).find(item => item.id === conv.ownerId)
  if (channel && (channel.archived || !strings(asObject(channel.settings).memberIds).includes(assistant))) return result
  const delegation = asObject(bot.delegation)
  const service = bot.delegation ? ctx.getDelegation() : undefined
  const task = typeof delegation.delegationId === 'string' ? service?.getTask(delegation.delegationId) : null
  if (bot.delegation) {
    if (!task || task.sourceTombstone || task.calleeConversationId !== conv.id ||
        task.calleeAssistantId !== assistant || (task.targetProjectId && task.targetProjectId !== id)) return result
    if (task.parentChannelId) {
      try { service?.verifyChannelTask(task.id) } catch { return result }
    }
  }
  if (id && keys.some(k => !homeKey.test(k))) {
    try {
      await access(id, 'read')
      const project = ctx.store.find('projects', id)
      const options = parseBotAssistantOptions(ctx.directoryRepo.find(BOT_OPTIONS_KIND, assistant))
      const root = String(project?.rootPath ?? '')
      const scope = computeBotFolderScope(options, id, root)
      if (project && root && project.disposition !== 'archived' && project.disposition !== 'removed' &&
          (root === checkout.path || !!task?.worktreeId) && !scope.reason && scope.mode !== 'blocked') {
        result.set('', { repo: String(checkout.name || project.name || id),
          directories: scope.mode === 'selected' ? Object.keys(scope.directories) : undefined })
      }
    } catch { /* Unavailable registration or access fails closed. */ }
  }
  if (keys.some(k => homeKey.test(k)) && ctx.home) {
    try {
      const workspace = await ctx.home.workspace(conv, typeof bot.preferredHomeId === 'string' ? bot.preferredHomeId : undefined, access, true)
      for (const map of workspace.maps) for (const member of map.members) {
        if (member.reason) continue
        for (const choice of member.choices) {
          if (choice.denied || !choice.identity) continue
          result.set(member.key + '@' + choice.identity.slice(0, 16), {
            repo: member.extra === 'manual' ? member.description :
              member.extra === 'project' ? String(checkout.name || member.description) : member.key,
            directories: choice.allowedDirectories,
          })
        }
      }
    } catch { /* Removed Home grants cannot be recovered by opening an old receipt. */ }
  }
  return result
}

// Only the matching saved version can extend a preview. Never read the current working file.
function versionReader(stored: ModelRow) {
  const bodies = asObject(stored.reviewBlobs)
  const git = asObject(stored.gitBlobs)
  const decoded = new Map<string, string>()
  let budget = 8 * 1024 * 1024
  return (key: unknown, preview: unknown) => {
    if (typeof key !== 'string') return null
    if (decoded.has(key)) return decoded.get(key)!
    if (typeof preview === 'string') {
      if (sha256(Buffer.from(preview)) === key) return preview
      // Older previews decoded UTF-8 without preserving its byte order mark.
      if (sha256(Buffer.from('\uFEFF' + preview)) === key) return '\uFEFF' + preview
    }
    const data = bodies[key] ?? git[key]
    if (!budget || typeof data !== 'string') return null
    try {
      const bytes = inflateSync(Buffer.from(data, 'base64'), { maxOutputLength: Math.min(budget, 2 * 1024 * 1024) })
      budget -= bytes.length
      if (sha256(bytes) !== key || bytes.includes(0)) return null
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      decoded.set(key, text)
      return text
    } catch { return null }
  }
}

export async function scopedEvidence(ctx: RoundRuntimeContext, conversation: string, id: string,
  report: ModelRow, access: ScopeAccess | undefined, details: boolean) {
  const conv = ctx.directoryRepo.find(BOT_CONVERSATION_KIND, conversation)
  const row = ctx.jobLedger.findJob(id)
  const job = row ? recordedJob(row) : {}
  const bot = asObject(job.bot)
  const source = asArray(report.files)
  const outcome = asObject(bot.fileOutcome)
  const failures = asArray(report.writeFailures)
  const keys = [...new Set([...strings(report.reads), ...strings(report.writes), ...strings(report.uncertainPaths),
    ...source.map(f => String(f.path)), ...failures.flatMap(f => typeof f.path === 'string' ? [f.path] : []),
    ...['identical', 'failed', 'uncertain', 'pending', 'written', 'restored'].flatMap(k => strings(outcome[k]))])]
  if (!keys.length) return report
  const allowed = access && conv && bot.conversationId === conversation
    ? await areas(ctx, conv, bot, access, keys) : new Map<string, Area>()
  const visible = new Map<string, { repo: string; relative: string; area: string }>()
  for (const path of keys) {
    const match = homeKey.exec(path)
    const area = match?.[1] ?? ''
    const relative = match?.[2] ?? path
    const grant = allowed.get(area)
    if (!grant || relative.split(/[\\/]/).some(part => !part || part === '.' || part === '..' || isProtectedFileName(part))) continue
    if (grant.directories && !grant.directories.some(dir => relative.startsWith(dir + '/'))) continue
    visible.set(path, { repo: grant.repo, relative, area })
  }
  const limited = visible.size !== keys.length
  const stored = ctx.directoryRepo.find(BOT_EVIDENCE_KIND, id) ?? {}
  const versions = versionReader(stored)
  const records = new Map(asArray(stored.files).map(f => [f.path, f]))
  const active = ctx.activeJobs.get(id)
  const later = new Set<string>()
  if (details && source.some(f => visible.has(String(f.path)))) {
    for (const item of ctx.jobLedger.listJobsByConversationId(conversation)) {
      const other = recordedJob(item)
      if (String(other.createdAt) <= String(job.createdAt) || other.id === id) continue
      const next = asObject(other.bot)
      for (const path of strings(asObject(next.fileOutcome).written)) {
        if (homeKey.test(path) || asObject(next.checkout).path === asObject(bot.checkout).path) later.add(path)
      }
    }
  }
  const readable = source.flatMap((file): ModelRow[] => {
    const key = String(file.path)
    const target = visible.get(key)
    if (!target) return []
    const data = active?.diffs.get(key) ?? records.get(key)
    const base: ModelRow = { ...file, ...target, later: !!data?.later || later.has(key),
      restored: !!file.restored || !!data?.restored, mixed: !!file.mixed || !!data?.mixed }
    if (!file.confirmed || base.mixed || data?.hidden || data?.binary) {
      const unavailable = !file.confirmed || base.mixed ? '来源待核对'
        : data?.hidden ? '正文受限，仅可查看文件信息' : '二进制文件，无文本行数'
      return [{ ...base, before: null, after: null, unavailable }]
    }
    if (!details) return [base]
    const before = versions(file.beforeDigest, file.before)
    const after = versions(file.afterDigest, file.after)
    const hidden = file.before === '内容包含敏感信息，已隐藏。' ||
      file.after === '内容包含敏感信息，已隐藏。' || [before, after].some(value => value !== null &&
      (value === '内容包含敏感信息，已隐藏。' || !scanManagedContent(target.relative, value).clean))
    const reason = hidden ? '正文受限，仅可查看文件信息'
      : (!file.beforeDigest && file.changeKind !== 'added') || (file.beforeDigest && before === null) || (file.afterDigest && after === null)
        ? file.truncated ? '原轮只保留片段，无法还原完整差异' : '原轮没有可展示的完整文本' : undefined
    return [{ ...base, before: reason ? null : before, after: reason ? null : after,
      unavailable: reason, truncated: !!reason && file.truncated }]
  })
  // Only a unique explicit receipt pair in the same checkout proves a move.
  const paired = new Set<ModelRow>()
  for (const added of readable) {
    if (added.changeKind !== 'added' || !added.pair || !added.confirmed || !added.afterDigest) continue
    const matches = readable.filter(f => f.area === added.area && f.pair === added.pair)
    const removed = matches.find(f => f.changeKind === 'deleted' && f.confirmed && f.beforeDigest)
    if (matches.length !== 2 || !removed || [added.path, removed.path].some(key =>
      strings(report.uncertainPaths).includes(String(key)))) continue
    added.changeKind = 'renamed'
    added.from = removed.relative
    added.beforeDigest = removed.beforeDigest
    added.before = removed.before
    added.later ||= removed.later
    added.unavailable ||= removed.unavailable
    if (added.unavailable) added.before = added.after = null
    paired.add(removed)
  }
  const files = readable.filter(f => !paired.has(f))
  for (const f of files) delete f.pair
  const prompt = typeof bot.prompt === 'string' && scanManagedContent('bot-request', bot.prompt).clean
    ? bot.prompt : undefined
  const filter = (v: unknown) => strings(v).filter(k => visible.has(k))
  return { ...report, files,
    ...(details && files.length ? { sourceTime: job.createdAt, ...(!limited ? { sourcePrompt: prompt } : {}) } : {}),
    reads: filter(report.reads), writes: filter(report.writes),
    ...(details && report.captured ? { changeCount: files.filter(file => file.confirmed &&
      (file.beforeDigest !== file.afterDigest || file.changeKind === 'renamed')).length } : {}),
    writeFailures: failures.filter(f => !f.path || visible.has(String(f.path)))
      .map(f => limited ? { path: f.path, reason: '写入未成功。' } : f),
    uncertainPaths: filter(report.uncertainPaths),
    ...(limited ? { visibleOnly: true, visiblePaths: [...visible.keys()], changeCount: null, observations: [] } : {}) }
}

import { posix } from 'node:path'
import { z } from 'zod'
import { digest, identifier, WorkbenchError } from '../../../protocol.js'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import { maxReviewSelection, type ProgressConfig, type ProgressHome, type ProgressOption, type ProgressRequest } from '../../../protocol/board-progress.js'
import { conflict, id, inaccessible } from '../../../contexts/team-forge/index.js'
import { delegationTree as git } from '../../../contexts/execution-sandbox/index.js'
import { channelEntries, channels, load } from './acceptance-board-source.js'
import type { PreviewFacts } from './board-progress-model.js'
import { bindAutomatic } from './board-progress-autonomy.js'
import { hash, type Binding, type Seat, type Services, type Session } from './board-progress-model.js'

export const progressFile = z
  .string()
  .max(256)
  .regex(/^[\p{L}\d_][\p{L}\d_.\/-]*$/u)
  .refine((p) => p.split('/').every((s) => !!s && !s.startsWith('.') && !s.endsWith('.')))
const target = z
  .object({
    project: identifier,
    channel: identifier,
    member: identifier,
    verifier: identifier,
    files: z
      .array(progressFile)
      .max(20)
      .refine((rows) => new Set(rows).size === rows.length),
  })
  .catchall(z.never())
const configSchema = z
  .object({
    inputs: z.array(z.object({
      project: identifier,
      clauses: z.array(id).min(1).max(1000).optional(),
      head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).optional(),
      files: z.array(z.object({ path: progressFile, digest }).catchall(z.never())).max(20)
        .refine(rows => new Set(rows.map(f => f.path)).size === rows.length).optional(),
    }).catchall(z.never())).max(12).refine(rows => new Set(rows.map(t => t.project)).size === rows.length).optional(),
    // No targets means independent verification of the pinned commit. It
    // grants no development, channel write, or file write capability.
    targets: z
      .array(target)
      .max(12)
      .refine((rows) => new Set(rows.map((t) => t.project)).size === rows.length),
    reviewer: identifier,
    reviewChannel: identifier,
    jointProject: identifier,
    jointVerifier: identifier,
  })
  .catchall(z.never())
export function progressRequest(body: unknown): ProgressRequest {
  if (body && typeof body === 'object' && 'action' in body && body.action === 'trial') {
    const check = z.object({ clause: id, token: digest }).catchall(z.never())
    const checks = z.array(check).min(1).max(maxReviewSelection).refine(rows => new Set(rows.map(r => r.clause)).size === rows.length)
    const note = z.string().trim().min(2).max(600)
    const job = z.uuid()
    return parseSecurityConstraintObject({
      identity: digest, spec: id, version: digest, action: z.literal('trial'),
      trial: z.discriminatedUnion('kind', [
        z.object({kind:z.literal('start'),requirement:id,checks}).catchall(z.never()),
        z.object({kind: z.literal('run'), checks, follow:z.boolean().optional()}).catchall(z.never()),
        z.object({kind: z.enum(['automatic','pause','follow']), checks}).catchall(z.never()),
        z.object({kind: z.literal('confirm'), checks}).catchall(z.never()),
        z.object({kind: z.literal('report'), check, observation: note}).catchall(z.never()),
        z.object({kind: z.enum(['claim','release']), check, job}).catchall(z.never()),
        z.object({kind:z.enum(['verify','retry']),check}).catchall(z.never()),
        z.object({kind: z.literal('service'), check, job, reading: z.object({
          at: z.iso.datetime({offset:true}),
          environment: note.max(160), observation: note, result: z.enum(['passed','failed']),
          samples: z.array(z.object({
            action: note.max(160), status: z.int().min(100).max(599), readback: note,
          }).catchall(z.never())).min(1).max(12),
        }).catchall(z.never())}).catchall(z.never()),
      ]),
    }, body, '本机复验')
  }
  if (body && typeof body === 'object' && 'action' in body && body.action === 'measure')
    return parseSecurityConstraintObject({
      identity: digest, spec: id, version: digest, action: z.literal('measure'),
      measurement: z.object({
        clause: id, token: digest, confirmed: z.literal(true),
        environment: z.string().trim().min(2).max(200),
        observation: z.string().trim().min(2).max(1000),
        original: z.string().min(10).max(24576),
        result: z.enum(['passed','failed']),
      }).catchall(z.never()),
    }, body, '本人复验')
  if (body && typeof body === 'object' && 'action' in body && body.action === 'review')
    return parseSecurityConstraintObject({
      identity: digest, spec: id, version: digest, action: z.literal('review'),
      review: z.discriminatedUnion('decision', [
        z.object({
          revision: digest, decision: z.enum(['use', 'withdraw', 'recheck']),
          clauses: z.array(id).min(1).max(maxReviewSelection).refine(ids => new Set(ids).size === ids.length),
        }).catchall(z.never()),
        z.object({
          revision: digest, decision: z.literal('feedback'), clauses: z.array(id).length(1),
          observation: z.string().trim().min(1).max(1000),
        }).catchall(z.never()),
      ]),
    }, body, '核对工程实测')
  const value = parseSecurityConstraintObject(
    {
      identity: digest,
      spec: id,
      version: digest,
      associations: z.object({
        revision: digest,
        choices: z.array(digest).min(1).max(12).refine(rows => new Set(rows).size === rows.length),
      }).catchall(z.never()).optional(),
      saveProduct: z.boolean().optional(),
      productRevision: digest.optional(),
      channel: identifier.optional(),
      action: z.enum(['auto', 'associate', 'prepare', 'withdraw', 'start', 'pause', 'resume', 'stop', 'configure']),
      revision: digest.optional(),
      verificationOnly: z.boolean().optional(),
      recheck: z.object({
        tokens: z.record(id, digest), channel: identifier, member: identifier,
      }).catchall(z.never()).optional(),
      verificationKey: digest.optional(),
      tokens: z.record(digest, digest).optional(),
      currentTargets: z.record(digest,digest).optional(),
      testGroup: digest.optional(),
      scope: z
        .object({
          kind: z.enum(['all', 'requirement', 'selected']),
          requirement: id.optional(),
          clauses: z.array(id).min(1).max(1000).optional(),
        })
        .catchall(z.never())
        .optional(),
      runs: z.array(digest).min(1).max(1000).optional(),
      config: configSchema.optional(),
    },
    body,
    '本机推进'
  )
  const scoped = ['auto', 'prepare', 'withdraw', 'start'].includes(value.action)
  const runCommand = ['resume', 'pause', 'stop'].includes(value.action)
  if (
    (value.action === 'associate') !== !!value.associations ||
    (value.action === 'associate' && !!value.config) ||
    (!!value.saveProduct && (!value.config || !value.productRevision || !['configure', 'start'].includes(value.action))) ||
    (value.productRevision && !['configure', 'start'].includes(value.action)) ||
    (value.config?.targets.some(t => !t.files.length) && !(value.action === 'configure' && value.saveProduct)) ||
    (value.config?.targets.length && value.config.inputs?.some(i =>
      i.files?.length || value.config!.targets.some(t => t.project === i.project))) ||
    (value.action === 'configure' && value.config?.inputs?.some(i => i.files?.length)) ||
    scoped !== !!value.scope ||
    runCommand !== !!value.runs ||
    runCommand !== !!value.tokens ||
    (value.testGroup && (value.action!=='resume' || !!value.config || !!value.currentTargets)) ||
    (value.currentTargets && (value.action!=='resume' || !!value.config ||
      Object.keys(value.currentTargets).some(run=>!value.runs?.includes(run)))) ||
    (value.runs && (new Set(value.runs).size !== value.runs.length ||
      Object.keys(value.tokens!).length !== value.runs.length ||
      value.runs.some((run) => !value.tokens![run]))) ||
    (value.revision && !scoped) ||
    (value.channel && value.action !== 'auto') ||
    (value.recheck && (value.action !== 'auto' || !value.verificationOnly || !!value.channel ||
      value.scope?.kind !== 'selected' || !value.scope.clauses ||
      new Set(value.scope.clauses).size !== value.scope.clauses.length ||
      Object.keys(value.recheck.tokens).length !== value.scope.clauses.length ||
      value.scope.clauses.some(c => !Object.hasOwn(value.recheck!.tokens, c)))) ||
    (value.action === 'auto' && value.config) ||
    (value.verificationOnly !== undefined && !['auto', 'prepare', 'start'].includes(value.action)) ||
    (value.verificationOnly && value.action === 'start' && value.config?.targets.length !== 0) ||
    (value.verificationKey && (value.action !== 'start' || !value.verificationOnly ||
      value.scope?.kind !== 'selected' || !!value.revision)) ||
    (value.action === 'withdraw' && !value.revision) ||
    (value.action === 'configure' && !value.config) ||
    (['prepare', 'withdraw', 'pause', 'stop'].includes(value.action) && value.config)
  )
    conflict('请核对操作与目标范围。')
  return value
}

// A verifier argument may be an absolute path, --flag=./path, file: URL,
// or a quoted import in inline code. Compare complete normalized path segments,
// including aliases on case-insensitive checkouts. No argument is executed here.
export function referencesVerifier(command: string[], files: string[]) {
  const names = files.map((f) => f.normalize('NFC').toLowerCase())
  for (const arg of command) {
    let decoded = arg
    try { decoded = decodeURIComponent(arg) } catch { /* a literal percent is legal */ }
    const fragments = decoded.normalize('NFC').toLowerCase().replaceAll('\\', '/').match(/[\p{L}\p{M}\d_./-]+/gu) ?? []
    for (const fragment of fragments) {
      const path = posix.normalize(fragment).replace(/\/$/, '')
      if (names.some((f) => path === f || path.endsWith('/' + f) || /^-[a-z]/.test(path) && path.slice(2) === f))
        return true
    }
  }
  return false
}

function canDevelop(ctx: Services, project: string, channel: string, coordinator: string) {
  try {
    return !!ctx.botsAdmin
      .configuration(coordinator, { channelId: channel, projectId: project, composer: '1' })
      .composerSkills?.some((s) => s.name === 'yss-spec-autopilot')
  } catch {
    // An unavailable development role never prevents read-only inspection or testing.
    return false
  }
}

// Source membership is a suggestion only. A stale or ambiguous Home cannot
// preselect another writable checkout, even if its local channel still exists.
export function options(
  ctx: Services,
  identity: string,
  allowed: Set<string>,
  source: string,
  home?: ProgressHome
): ProgressOption[] {
  const owned = channelEntries(ctx, load(ctx, identity), allowed).filter(({ channel }) => ctx.bots.isChannelOwner(channel.id))
  const list = owned.filter(({ channel }) => !channel.sync)
  const testers = new Set(ctx.bots.catalog().catalog.assistants.flatMap((a) =>
    !a.archived && (a.settings as { profile?: string } | undefined)?.profile === 'test' ? [String(a.id)] : []
  ))
  const catalog = ctx.workbench.catalog().projects
  const visible = catalog.filter((p) => p.active && allowed.has(String(p.id)))
  const unbound = home?.rows.slice(0, 12).map(row => row.entry) ?? []
  const result = visible.map((p): ProgressOption => {
    const project = String(p.id)
    let readOnly = false
    try {
      ctx.specGovernance.assertProjectPreparation(String(p.rootPath), project)
    } catch (err) {
      if (!(err instanceof WorkbenchError) || err.code !== 'FORBIDDEN') throw err
      readOnly = true
    }
    const related = !readOnly && project !== source && !!home?.bound.includes(project)
    const verifiers = ctx.verifiers
      .listProjectVerifiers(project)
      .items.filter((v) => v.enabled && !v.localBrowser)
      .map((v) => ({ id: v.id, name: v.name, reportsAcceptance: v.reportsAcceptance === true }))
    return {
      project,
      name: String(p.name),
      verifiers,
      related,
      unbound: project === source && unbound.length ? unbound : undefined,
      testable: (project === source || related) && verifiers.some(v => v.reportsAcceptance),
      readOnly,
      channels: list.flatMap(({ channel: c, capabilities }) => {
        if (!c.members.some(m => m.project === project)) return []
        const ready = c.members.some((m) => m.project === project && m.id === c.coordinator &&
          m.deliveryTag && (m.available || m.blocked === '正在执行其他工作'))
        const development = !readOnly && ready && !!c.coordinator && canDevelop(ctx, project, c.id, c.coordinator)
        const members = c.members
          .filter((m) => m.project === project && m.deliveryTag && (m.available || m.blocked === '正在执行其他工作'))
          .map((m) => {
            const seat = capabilities.get(m.id)
            return {
              id: m.id,
              name: m.name,
              tester: testers.has(m.id),
              writable: !!(
                seat?.tools.canRequestWrite &&
                seat.permission === 'requestEdit' &&
                development &&
                c.coordinator !== m.id
              ),
            }
          })
        return members.length ? [{ id: c.id, name: c.name, coordinator: c.coordinator ?? '', ready, development, members }] : []
      }),
    }
  })
  for (const p of result) {
    const ready = p.channels.filter(c => c.ready)
    const synced = owned.some(({ channel: c }) => c.sync && c.members.some(m => m.project === p.project))
    if (!ready.length) p.reason = synced ? '已同步团队的频道不能用于本机自动执行，请另选本机频道。' : '缺少同工程的可用频道协调人。'
    else if (!ready.some(c => c.members.some(m => m.id !== c.coordinator))) p.reason = '缺少独立验收成员。'
    else if (!p.verifiers.some(v => v.reportsAcceptance)) p.reason = '缺少逐条验收方法。'
    const lanes = ready.flatMap(c => c.members.filter(m => m.writable).map(m => ({ channel: c.id, member: m.id })))
    const methods = p.verifiers.filter(v => !v.reportsAcceptance)
    const checks = methods.length ? methods : p.verifiers
    if (lanes.length === 1 && checks.length === 1) p.suggested = { ...lanes[0], verifier: checks[0].id }
  }
  return result
}

// Prefer a known task channel, then a dedicated tester. Equal scores leave
// the choice open. A channel's ordinary default assistant is never a grant.
export function recommend(
  ctx: Services, identity: string, allowed: Set<string>, list: ProgressOption[], original?: string
) {
  const candidates: { rank: number; config: ProgressConfig }[] = []
  for (const project of list) {
    if (!project.testable || !allowed.has(project.project)) continue
    for (const channel of project.channels) {
      if (!channel.ready) continue
      for (const member of channel.members) {
        if (member.id === channel.coordinator) continue
        for (const check of project.verifiers.filter(v => v.reportsAcceptance)) {
          candidates.push({
            rank: (channel.id === original ? 2 : 0) + (member.tester ? 1 : 0),
            config: {
              targets: [], reviewer: member.id, reviewChannel: channel.id,
              jointProject: project.project, jointVerifier: check.id,
            },
          })
        }
      }
    }
  }
  candidates.sort((a, b) => b.rank - a.rank)
  if (!candidates.length || candidates[0].rank === candidates[1]?.rank) return
  const match = candidates[0].config
  try {
    assignments(ctx, identity, allowed, match)
    return match
  } catch {
    return
  }
}

export function assignments(ctx: Services, identity: string, allowed: Set<string>, config: ProgressConfig) {
  const board = load(ctx, identity)
  const list = channels(ctx, board, allowed)
  const seat = (project: string, channel: string, bot?: string, write = false): Seat => {
    const c = list.find((c) => c.id === channel && !c.sync)
    if (!c || !ctx.bots.isChannelOwner(channel) || !allowed.has(project))
      conflict('请使用本机有权限的频道，并关闭团队同步。')
    const member = c.members.find((m) => m.project === project && m.id === (bot ?? c.coordinator))
    if (!member?.deliveryTag || (!member.available && member.blocked !== '正在执行其他工作'))
      conflict('频道缺少同工程的可用协调人、执行者或验收者。')
    const cap = ctx.botMatters.context(c.conversation, true).capability?.(member.id)
    if (!cap || (write && (!cap.tools.canRequestWrite || cap.permission !== 'requestEdit' || c.coordinator === bot)))
      conflict('请使用另一个有隔离研发权限的同仓成员。')
    return { channel, conversation: c.conversation, bot: member.id, tag: member.deliveryTag, project }
  }
  const verifier = (pid: string, vid: string, joint = false) => {
    const v = ctx.verifiers.listProjectVerifiers(pid).items.find((v) => v.id === vid && v.enabled && !v.localBrowser)
    if (!v || (joint && !v.reportsAcceptance)) conflict('请启用对应工程检查和能报告逐条结果的联合验证器。')
    const files = config.targets.flatMap((t) => t.project === pid ? t.files :
      joint ? t.files.map((path) => t.project + '/' + path) : [])
    if (files.length && referencesVerifier(v.command, files))
      conflict('请从允许修改的文件中排除验证脚本。')
    return v.configDigest
  }
  for (const input of config.inputs ?? []) {
    if (!allowed.has(input.project)) inaccessible()
    if (config.targets.length && (input.files?.length || config.targets.some(t => t.project === input.project)))
      conflict('研发与写回仅允许附加其他受测仓的已提交版本。')
    if (input.files?.length && (!input.head || !input.clauses?.length)) conflict('请核对所选文件的提交版本。')
  }
  const review = seat(config.jointProject, config.reviewChannel, config.reviewer)
  if (list.find(c => c.id === config.reviewChannel)?.coordinator === review.bot)
    conflict('独立验收 Bot 不能同时担任验收频道的协调人。')
  const joint = verifier(config.jointProject, config.jointVerifier, true)
  if (!config.targets.length) {
    const host = seat(config.jointProject, config.reviewChannel)
    if (host.bot === review.bot) conflict('请指定一位与协调人不同的独立验收 Bot。')
    return { review, joint, targets: [], host, inputs: config.inputs }
  }
  const targets = config.targets.map((t) => {
    const project = ctx.workbench.catalog().projects.find((p) => p.active && String(p.id) === t.project)
    if (!project || !allowed.has(t.project)) inaccessible()
    ctx.specGovernance.assertProjectPreparation(String(project.rootPath), t.project)
    const host = seat(t.project, t.channel)
    const { tag } = seat(t.project, t.channel, t.member, true)
    if (!canDevelop(ctx, t.project, t.channel, host.bot))
      conflict('请为协调成员启用 yss-spec-autopilot，或先仅验收已有实现。')
    if ([host.bot, t.member].includes(review.bot)) conflict('独立验收 Bot 不能同时承担协调或实现。')
    return { ...t, host, tag, config: verifier(t.project, t.verifier) }
  })
  return { review, joint, targets, inputs: config.inputs }
}

export async function bind(session: Omit<Session, 'binding'>, preview?: PreviewFacts): Promise<Binding> {
  if (session.config.automatic) return bindAutomatic(session,preview)
  const { ctx, identity, allowed, config, access, source } = session
  const seats = assignments(ctx, identity, allowed, config)
  await access(source, 'read')
  const projects = new Set([config.jointProject, ...config.targets.map((t) => t.project),
    ...(config.inputs ?? []).map(i => i.project)])
  const locations: Record<string, string> = {}
  const checkouts: Record<string, string> = {}
  const roots = new Set<string>()
  for (const project of projects) {
    const target = config.targets.find((t) => t.project === project)
    await access(project, target ? 'write' : 'read')
    const checkout = await ctx.botsAdmin.checkout(project)
    if (roots.has(checkout.worktreeKey)) conflict('多个目标指向同一工作树，请合并文件范围。')
    roots.add(checkout.worktreeKey)
    const input = config.inputs?.find(i => i.project === project)
    if (input?.head && input.head !== checkout.head) conflict(checkout.name + ' 的提交已变化，请重新核对。')
    locations[project] = hash([checkout.repositoryKey, checkout.worktreeKey, checkout.path, checkout.branch])
    checkouts[project] = config.targets.length ? checkout.identity : checkout.managedIdentity
    for (const path of target?.files ?? []) git.diskImage(checkout.path, path)
  }
  if (ctx.teamBridge.team.memoryIdentity() !== identity) inaccessible()
  if (hash(seats) !== hash(assignments(ctx, identity, allowed, config))) conflict('核对期间频道或权限已变化。')
  const binding: Binding = { ...seats, checkouts }
  // The checkout hash already binds each worktree. Keep the runtime lock keys
  // outside the serialized signature so old write receipts remain resumable.
  Object.defineProperty(binding, 'locations', { value: locations })
  Object.defineProperty(binding, 'worktrees', { value: [...roots] })
  return binding
}

import { z } from 'zod'
import { digest, identifier, WorkbenchError } from '../../../protocol.js'
import { parseSecurityConstraintObject } from '../../../protocol/wire.js'
import type { ProgressConfig, ProgressOption, ProgressRequest } from '../../../protocol/board-progress.js'
import { conflict, id, inaccessible } from '../../../contexts/team-forge/index.js'
import { delegationTree as git } from '../../../contexts/execution-sandbox/index.js'
import { channels, load } from './acceptance-board-source.js'
import { hash, type Binding, type Seat, type Services, type Session } from './board-progress-model.js'

const file = z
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
      .array(file)
      .min(1)
      .max(20)
      .refine((rows) => new Set(rows).size === rows.length),
  })
  .catchall(z.never())
const configSchema = z
  .object({
    targets: z
      .array(target)
      .min(1)
      .max(12)
      .refine((rows) => new Set(rows.map((t) => t.project)).size === rows.length),
    reviewer: identifier,
    reviewChannel: identifier,
    jointProject: identifier,
    jointVerifier: identifier,
  })
  .catchall(z.never())
export function progressRequest(body: unknown): ProgressRequest {
  const value = parseSecurityConstraintObject(
    {
      identity: digest,
      spec: id,
      version: digest,
      action: z.enum(['start', 'pause', 'resume', 'stop', 'configure']),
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
  if (
    (value.action === 'start') !== !!value.scope ||
    ['resume', 'pause', 'stop'].includes(value.action) !== !!value.runs ||
    (value.action === 'configure' && !value.config) ||
    (['pause', 'stop'].includes(value.action) && value.config)
  )
    conflict('请核对操作与目标范围。')
  return value
}

// Source membership is a suggestion only. A stale or ambiguous Home cannot
// preselect another writable checkout, even if its local channel still exists.
export async function options(
  ctx: Services,
  identity: string,
  allowed: Set<string>,
  source?: string
): Promise<ProgressOption[]> {
  const homes = source
    ? (await ctx.specGovernance.listHomes()).homes.filter((h) => !h.stale && h.projectIds.includes(source))
    : []
  const home = homes.length === 1 ? homes[0] : undefined
  const list = channels(ctx, load(ctx, identity), allowed).filter((c) => !c.sync && ctx.bots.isChannelOwner(c.id))
  return ctx.workbench
    .catalog()
    .projects.filter((p) => p.active && allowed.has(String(p.id)))
    .map((p) => {
      const project = String(p.id)
      let readOnly = false
      try {
        ctx.specGovernance.assertProjectPreparation(String(p.rootPath), project)
      } catch (err) {
        if (!(err instanceof WorkbenchError) || err.code !== 'FORBIDDEN') throw err
        readOnly = true
      }
      const related =
        !readOnly &&
        project !== source &&
        home?.projectIds.includes(project) &&
        home.bindings.some(
          (b) =>
            b.available &&
            !b.identityMismatch &&
            b.projectId === project &&
            home.rows.some((r) => r.id === b.entryId && !r.readOnly)
        )
      const verifiers = ctx.verifiers
        .listProjectVerifiers(project)
        .items.filter((v) => v.enabled && !v.localBrowser)
        .map((v) => ({ id: v.id, name: v.name, reportsAcceptance: v.reportsAcceptance === true }))
      return {
        project,
        name: String(p.name),
        verifiers,
        related,
        readOnly,
        channels: list.flatMap((c) => {
          const channel = ctx.botMatters.context(c.conversation, true)
          const members = c.members
            .filter((m) => m.project === project && m.deliveryTag && (m.available || m.blocked === '正在执行其他工作'))
            .map((m) => {
              const seat = channel.capability?.(m.id)
              return {
                id: m.id,
                name: m.name,
                writable: !!(
                  seat?.tools.canRequestWrite &&
                  seat.permission === 'requestEdit' &&
                  c.coordinator &&
                  c.coordinator !== m.id &&
                  c.members.some((a) => a.id === c.coordinator && a.project === project)
                ),
              }
            })
          return members.length ? [{ id: c.id, name: c.name, coordinator: c.coordinator ?? '', members }] : []
        }),
      }
    })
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
    const files = config.targets.find((t) => t.project === pid)?.files
    if (files && v.command.some((a) => files.includes(a.replace(/^\.\//, ''))))
      conflict('请从允许修改的文件中排除验证脚本。')
    return v.configDigest
  }
  const review = seat(config.jointProject, config.reviewChannel, config.reviewer)
  const joint = verifier(config.jointProject, config.jointVerifier, true)
  const targets = config.targets.map((t) => {
    const project = ctx.workbench.catalog().projects.find((p) => p.active && String(p.id) === t.project)
    if (!project || !allowed.has(t.project)) inaccessible()
    ctx.specGovernance.assertProjectPreparation(String(project.rootPath), t.project)
    const host = seat(t.project, t.channel)
    const { tag } = seat(t.project, t.channel, t.member, true)
    if ([host.bot, t.member].includes(review.bot)) conflict('独立验收 Bot 不能同时承担协调或实现。')
    return { ...t, host, tag, config: verifier(t.project, t.verifier) }
  })
  return { review, joint, targets }
}

export async function bind(session: Omit<Session, 'binding'>): Promise<Binding> {
  const { ctx, identity, allowed, config, access, source } = session
  const seats = assignments(ctx, identity, allowed, config)
  await access(source, 'read')
  const projects = new Set([config.jointProject, ...config.targets.map((t) => t.project)])
  const checkouts: Record<string, string> = {}
  const roots = new Set<string>()
  for (const project of projects) {
    const target = config.targets.find((t) => t.project === project)
    await access(project, target ? 'write' : 'read')
    const checkout = await ctx.botsAdmin.checkout(project)
    if (roots.has(checkout.worktreeKey)) conflict('多个目标指向同一工作树，请合并文件范围。')
    roots.add(checkout.worktreeKey)
    checkouts[project] = checkout.identity
    for (const path of target?.files ?? []) git.diskImage(checkout.path, path)
  }
  if (ctx.teamBridge.team.memoryIdentity() !== identity) inaccessible()
  if (hash(seats) !== hash(assignments(ctx, identity, allowed, config))) conflict('核对期间频道或权限已变化。')
  return { ...seats, checkouts }
}

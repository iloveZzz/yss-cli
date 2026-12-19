import { memberRole } from '../../../../protocol/contracts/bot-professional-routing.js'
import type { ModelRow } from '../../../../store.js'
import { memberUnassigned } from '../../domain/channel-member-skills.js'
import { checkHome, chooseHome } from './matter-home.js'
import { supportsCoordination } from '../channel-membership.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { AudienceChoice, AudienceMember, AudiencePreview, ChannelMatter, MatterHome } from '../../../../protocol/contracts/bot-matter.js'
import { isReviewBotProfile } from '../../../../protocol/contracts/bot-profiles.js'
import { getDefaultAgentRuntimeRegistry, normalizeActiveAgentHost } from '../../../agent-runtime/index.js'
import { getRoot, type Workbench } from '../../../spec-governance/index.js'
import type { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import { computeBotFolderScope, parseBotAssistantOptions } from '../admin/local-bots-admin.js'
import type { BotDelegationService } from '../delegation/bot-delegation-service.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import type { MatterContext } from './matter-selection.js'

function forbidden(reason: string): never {
  throw new WorkbenchError('FORBIDDEN', reason, 403)
}

// Keep the rejection actionable without forwarding arbitrary provider errors,
// paths or account information to the receipt.
export class ReceiptScopeError extends WorkbenchError {
  constructor(reason: string) {
    super('FORBIDDEN', reason, 403)
  }
}

export abstract class MatterAudience {
  protected abstract readonly ports: {
    dataDir: string
    directory: BotDirectoryRepository
    workbench: Workbench
    delegation: () => BotDelegationService
  }
  abstract context(conversationId: string): MatterContext

  private channelSettings(conversationId: string) {
    const ownerId = this.ports.directory.find('botConversation', conversationId)?.ownerId
    const channel = asArray(this.ports.directory.find('botCatalog','main')?.channels).find(c => c.id === ownerId)
    return asObject(channel?.settings)
  }

  protected unassigned(id: string, conversationId: string) {
    return memberUnassigned(this.channelSettings(conversationId), id)
  }

  projectFor(assistantId: string, fallback: string, conversationId?: string) {
    return this.memberProject(assistantId, fallback, conversationId ? this.channelSettings(conversationId) : undefined)
  }

  // Registration only. The local information path must not probe a checkout,
  // a Git repository, a runtime or a member's tools to count assignments.
  channelAssignments(channel: ModelRow, catalog: ModelRow | null, projectId: string, registrationOnly = false) {
    const settings = asObject(channel.settings)
    const valid = new Map(asArray(catalog?.assistants).filter(row => !row.archived).map(row => [String(row.id), asObject(row.settings)]))
    const memberIds = Array.isArray(settings.memberIds) ? [...new Set(settings.memberIds.map(String).filter(id => valid.has(id)))] : []
    const unassignedMemberIds = memberIds.filter(id => memberUnassigned(settings, id))
    // An unbound topic may display explicit channel assignments, but must
    // neither inherit private solo bindings nor use this list for execution.
    const projectsByMember = Object.fromEntries(memberIds.map(id => {
      if (!registrationOnly) return [id, this.memberProject(id, projectId, settings)]
      const override = asObject(settings.memberProjects)[id]
      return [id, unassignedMemberIds.includes(id) ? '' : typeof override === 'string' ? override : projectId]
    }))
    const projectIds = [...new Set([projectId, ...Object.values(projectsByMember)].filter(Boolean))]
    const coordinationOnlyIds = memberIds.filter(id => valid.get(id)?.scenarioId === 'channel-coordinator' ||
      Array.isArray(settings.coordinationOnlyIds) && settings.coordinationOnlyIds.includes(id))
    return {
      memberIds, unassignedMemberIds, coordinationOnlyIds, projectIds, projectsByMember,
      roles: Object.fromEntries(asArray(catalog?.assistants).filter(a => memberIds.includes(String(a.id))).map(a => {
        const cfg = asObject(a.settings)
        const profile = String(cfg.profile ?? '')
        const duty = String(asObject(settings.memberDuties)[String(a.id)] ?? '')
        return [String(a.id), coordinationOnlyIds.includes(String(a.id)) ? 'coordinator'
          : memberRole(!!asObject(settings.routing).enabled, profile, duty, String(cfg.name ?? ''), String(cfg.title ?? ''))]
      })),
    }
  }

  protected memberProject(assistantId: string, fallback: string, settings?: Record<string, unknown>) {
    if (!fallback) return ''
    if (settings) {
      if (memberUnassigned(settings, assistantId)) return ''
      const override = asObject(settings.memberProjects)[assistantId]
      if (typeof override === 'string' && override) return override
      if (settings.memberProjectDefault === 'channel') return fallback
    }
    const binding = this.options(assistantId).projectBinding
    return binding.enabled && binding.projectId ? binding.projectId : fallback
  }

  options(id: string) {
    return parseBotAssistantOptions(this.ports.directory.find('botAssistantOptions', id))
  }

  protected settings(id: string) {
    const entry = asArray(this.ports.directory.find('botCatalog', 'main')?.assistants)
      .find(row => row.id === id && !row.archived)
    return asObject(entry?.settings)
  }

  recipient(m: ChannelMatter, id: string, ctx: MatterContext, receipt = false) {
    const cfg = this.settings(id)
    const runtime = asObject(cfg.runtime)
    const model = asObject(runtime.model)
    const host = normalizeActiveAgentHost(runtime.host)
    const port = host && getDefaultAgentRuntimeRegistry().get(host)
    const options = this.options(id)
    const projectId = this.projectFor(id, m.projectId, m.conversationId)
    const folder = projectId ? this.folder(id, projectId) : null
    const permission = !projectId || m.readOnly || ctx.channelReadOnly || m.plan?.steps.some(s => s.assistantId === id && (s.readOnly || s.independent)) || m.home?.members.some(p => p.projectId === projectId && p.readOnly) ||
      ctx.coordinationOnlyIds?.includes(id) ||
      !this.mayEdit(id, projectId) ? '只读' : '需单独授权'
    let issue: string | undefined
    if (!ctx.memberIds.includes(id)) issue = '成员已退出或停用'
    else if (ctx.unassignedMemberIds?.includes(id)) issue = '成员未分配工程，请先为该岗位指定工程'
    else if (!host || !port || !supportsCoordination(cfg, receipt ? 'receiveSummary' : 'receiveDelegation') ||
        (receipt && !supportsCoordination(cfg, 'reportMatter'))) issue = '运行时不支持频道协作'
    else if (!receipt && m.hostId === id && !ctx.canHost?.(id)) issue = '请核对主持模型和委派权限'
    else if (!receipt && m.hostId !== id && !options.delegation.allowBeingDelegated) issue = '不允许接收委派'
    else if (projectId && !checkHome(m,projectId)) issue = m.home ? '未选择该 Home 成员' : '缺少匹配的 Home，请核对仓库地图、工程登记和当前检出'
    else if (projectId && !folder) issue = '工程或目录不可用'
    else try {
      port.validateTarget?.(this.ports.dataDir, model.id && model.provider ? { id: String(model.id), provider: String(model.provider) } : null)
    } catch { issue = '模型或服务配置已变化，请重新选择' }
    const service = [port?.displayName || host, String(model.provider ?? '').replace(/@([a-f0-9]{6})[a-f0-9]{14,18}$/, ' · $1'), model.id || '当前默认模型'].filter(Boolean).join(' / ')
    const project = projectId && folder ? String(asObject(this.ports.workbench.project(projectId)).name || projectId) : projectId
    // Bind the actual target and data categories. Never serialize credentials or directory roots into a card.
    const endpoint = port?.channelServiceTag?.(this.ports.dataDir)
    const fingerprint = (hosting: boolean) => sha256(JSON.stringify(['request,assignment,related-materials/v1', m.id, id, runtime.host,
      model.provider, model.id, runtime.thinkingLevel, endpoint, cfg.profile,
      hosting, m.projectId, projectId, folder, permission, ...(m.home ? [m.home] : [])]))
    const recipientIdentityDigest = sha256(JSON.stringify([id, runtime.host, model.provider, model.id, runtime.thinkingLevel, endpoint]))
    const materialScopeDigest = sha256(JSON.stringify([m.id, m.projectId, projectId, folder, m.home, cfg.profile]))
    const digest = sha256(JSON.stringify(['recipient/v2', recipientIdentityDigest, materialScopeDigest]))
    const row: AudienceMember = { recipientIdentityDigest, materialScopeDigest, id, name: String(cfg.name || id), projectId, project, service, permission, digest }
    return { row, issue, host, fingerprint }
  }

  // Return separate, signed-by-content previews for the minimum and optional
  // channel projects. The browser never supplies checkout paths or baselines.
  firstAudience(m: ChannelMatter, required: string[], homes: MatterHome[]): AudiencePreview {
    const preview = this.previewAudience(m, required)
    const projects = (rows: AudiencePreview['members']) => [...new Set([m.projectId,
      ...rows.map(row => row.projectId).filter(Boolean)])]
    const needed = projects(preview.members.filter(row => required.includes(row.id)))
    const options: AudiencePreview[] = []
    for (const home of homes) {
      const available = projects(preview.members.filter(row => home.members.some(p => p.projectId === row.projectId)))
      if (needed.some(id => !available.includes(id))) continue
      for (const ids of available.length > needed.length ? [needed, available] : [needed]) {
        if (ids.length === 1) continue
        const selected = chooseHome([home], home.id, home.mapDigest, ids, m.projectId)
        const members = selected.members.map(p => p.name + (p.readOnly ? '（只读）' : ''))
        options.push({ ...this.previewAudience({ ...m, home: selected }, required),
          home: { id: home.id, mapDigest: home.mapDigest, projectIds: ids },
          homeLabel: home.name + ' · ' + members.join('、') })
      }
    }
    if (needed.length === 1) options.unshift({ ...preview, homeLabel: '仅主工程' })
    const [first, ...alternatives] = options
    return first ? { ...first, alternatives } : preview
  }

  previewAudience(m: ChannelMatter, required: string[]): AudiencePreview {
    const ctx = this.context(m.conversationId)
    const members: AudiencePreview['members'] = ctx.memberIds.map(id => {
      const { row, issue, fingerprint } = this.recipient(m, id, ctx)
      const prior = m.audience?.members.find(x => x.id === id)
      const matches = prior && (prior.digest === row.digest || prior.digest === fingerprint(m.hostId === id))
      const changes: string[] = []
      if (prior && !matches) {
        if (prior.service !== row.service) changes.push('原服务 ' + prior.service)
        if (prior.projectId !== row.projectId) changes.push('原工程 ' + (prior.project || '仅材料'))
        if (prior.permission !== row.permission) changes.push('原权限 ' + prior.permission)
        if (!changes.length) changes.push(prior.recipientIdentityDigest !== row.recipientIdentityDigest
          ? '账号或服务配置已变化' : '共享范围或工程检出已变化')
      }
      return { ...row, issue, changes, approved: !!matches && !issue, changed: !!prior && !matches }
    })
    // This is a projection of the actual plan. It neither adds recipients nor grants access.
    for (const step of m.plan?.steps ?? []) {
      const member = members.find(row => row.id === step.assistantId)
      if (!member) continue
      const prerequisites = step.needs.map(key => {
        const previous = m.plan?.steps.find(s => s.key === key)
        return members.find(row => row.id === previous?.assistantId)?.name ?? '上游成果'
      })
      if (step.gated && m.plan?.confirmation === 'required') prerequisites.unshift('你确认规则')
      const responsibility = step.independent ? '独立验收'
        : m.checks.some(c => c.stepKey === step.key) ? '只读核对并提交文件与版本'
        : step.write ? '先核对修改范围' : step.role === 'test' && step.readOnly ? '拟定测试预案'
        : step.role === 'spec' && step.readOnly ? '梳理规则' : step.readOnly ? '只读分析' : '按分工办理'
      member.assignment = responsibility + (prerequisites.length ? ' · 等待' + prerequisites.join('、') : '')
    }
    return {
      hostId: m.hostId, revision: m.audience?.revision ?? 0, required, members,
      removed: m.audience?.members.filter(x => !ctx.memberIds.includes(x.id)).map(x => x.name) ?? [],
      needsConfirmation: required.some(id => !members.some(x => x.id === id && x.approved)),
    }
  }

  confirmAudience(m: ChannelMatter, choice: AudienceChoice, required: string[]) {
    const ctx = this.context(m.conversationId)
    const selected = new Set(choice.members.map(x => x.id))
    if (choice.revision !== (m.audience?.revision ?? 0) || selected.size !== choice.members.length ||
        required.some(id => !selected.has(id))) forbidden('接收名单或版本已变化，请重新核对。')
    const members = choice.members.map(x => {
      const { row, issue } = this.recipient(m, x.id, ctx)
      if (issue || row.digest !== x.digest) forbidden(row.name + '：' + (issue || '服务或共享范围已变化，请重新核对。'))
      return row
    })
    return { revision: choice.revision + 1, members }
  }

  assertRecipient(m: ChannelMatter, id: string, project?: string | null, pinned?: string, receipt = false) {
    const { row, issue, host, fingerprint } = this.recipient(m, id, this.context(m.conversationId), receipt)
    const approved = m.audience?.members.find(x => x.id === id)
    // A v1 fingerprint includes the old hosting flag. Only a receipt can retain that flag.
    // The service, project, folder, permission and the user's current approval must still match.
    const matches = (pin?: string) => pin === row.digest || pin === fingerprint(m.hostId === id) || (receipt && pin === fingerprint(m.hostId !== id))
    const port = host && getDefaultAgentRuntimeRegistry().get(host)
    const legacy = !m.audience && !m.revokedRecipientIds?.includes(id) && port?.channelCollaboration && !port.ordinaryOnly &&
      matches(pinned ?? this.ports.delegation().audienceProof(m.id, id))
    if (issue || (!legacy && !matches(approved?.digest)) || (pinned && !matches(pinned)) ||
        (project !== undefined && (project ?? '') !== row.projectId)) {
      if (receipt) {
        if (issue) throw new ReceiptScopeError('原接收人暂不可用，' + issue)
        if (approved?.recipientIdentityDigest && approved.recipientIdentityDigest !== row.recipientIdentityDigest)
          throw new ReceiptScopeError('原接收人的账号、模型或服务配置标识已变化')
        if ((approved?.materialScopeDigest && approved.materialScopeDigest !== row.materialScopeDigest) ||
            (project !== undefined && (project ?? '') !== row.projectId))
          throw new ReceiptScopeError('原接收人的工程、职责或材料范围已变化')
        throw new ReceiptScopeError('当前接收授权与原批次记录不一致')
      }
      forbidden(row.name + '：' + (issue || '接收范围或服务已变化，请在事项中核对接收范围。'))
    }
    return row
  }

  protected readable = (id: string) => {
    try {
      return this.ports.workbench.project(id).active === true && this.ports.workbench.projectDirectoryStatus(id).available
    } catch {
      return false
    }
  }

  folder(id: string, projectId: string) {
    if (!this.readable(projectId)) return null
    const folder = computeBotFolderScope(this.options(id), projectId, getRoot(this.ports.workbench.project(projectId)))
    return !folder.reason && folder.mode !== 'blocked' ? folder : null
  }

  protected mayEdit(id: string, projectId: string, path?: string): boolean {
    if (!supportsCoordination(this.settings(id), 'managedWorkspaceWrite') || isReviewBotProfile(String(this.settings(id).profile)) ||
        this.options(id).permission === 'readOnly') return false
    const folder = this.folder(id, projectId)
    return !!folder && (!path || folder.mode !== 'selected' ||
      Object.keys(folder.directories).some(dir => path === dir || path.startsWith(dir + '/')))
  }

}

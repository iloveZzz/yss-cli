import { botProfiles, type BotProfile } from '../../../../protocol/contracts/bot-profiles.js'
import { channelPermission, conversationPermission } from '../../../../protocol/contracts/bot-access.js'
import { conversationGuiControlConfigSchema } from '../../../../protocol/contracts/gui-control.js'
import { assignedChannelProject, capabilityIssue, channelWork, requiresBrowser, type ChannelCapability } from '../../../../protocol/contracts/bot-channel-capabilities.js'
import type { ChannelMatter, MatterHome } from '../../../../protocol/contracts/bot-matter.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { getDefaultAgentRuntimeRegistry, normalizeActiveAgentHost, type AgentProbeResult } from '../../../agent-runtime/index.js'
import { resolveEffectiveGuiControlPolicy } from '../../../execution-sandbox/index.js'
import { memberUnassigned, withMemberPreview } from '../../domain/channel-member-skills.js'
import { parseBotAssistantOptions } from '../admin/local-bots-admin.js'
import { asObject, asArray } from '../local-bot-prompt.js'
import { inferModelSupportsVision } from '../../domain/model-vision.js'
import { checkHome } from './matter-home.js'
import type { LocalBotsAdmin } from '../admin/local-bots-admin.js'
import type { Workbench } from '../../../spec-governance/index.js'
import type { BotDirectoryRepository } from '../../infrastructure/bot-cognition-repositories.js'
import type { GuiControlService } from '../../../execution-sandbox/index.js'
import type { MatterContext } from './matter-selection.js'

interface CapabilityPorts {
  admin: LocalBotsAdmin
  workbench: Workbench
  directory: BotDirectoryRepository
  guiControl?: GuiControlService
  ensureSkillCatalog?: () => Promise<unknown>
  assistantBusy?: (id: string) => boolean
  dataDir: string
}

type RuntimeInfo = Pick<ChannelCapability, 'vision' | 'blocked' | 'model'>
type Target = ReturnType<typeof runtimeTarget>

function runtimeTarget(settings: Record<string, unknown>) {
  const runtime = asObject(settings.runtime)
  const host = normalizeActiveAgentHost(runtime.host)
  const model = asObject(runtime.model)
  const selectedModel = typeof model.id === 'string' && typeof model.provider === 'string'
    ? { provider: model.provider, id: model.id } : null
  return { host, selectedModel, key: JSON.stringify([host, selectedModel]) }
}

function runtimeInfo(probe: AgentProbeResult, target: Target): RuntimeInfo {
  const model = probe.status.model
  const selected = target.selectedModel
  const spec = model && probe.models.find(item => item.id === model.id && item.provider === model.provider)
  return {
    model: model?.id ?? selected?.id ?? null,
    vision: probe.status.supportsUserImages === false ? 'text_only' : spec?.vision ?? 'unknown',
    blocked: !probe.status.available ? '宿主暂不可用' : selected &&
      (model?.provider !== selected.provider || model.id !== selected.id) ? '模型与选择不符' : undefined,
  }
}

/** Preview metadata only. No tokens, private options or model output are cached. */
export class MemberCapabilities {
  private health = new Map<string, { expires: number; info: RuntimeInfo }>()
  private checking = new Map<string, Promise<RuntimeInfo>>()
  constructor(private readonly ports: CapabilityPorts) {}

  private config(id: string) {
    const catalog = this.ports.directory.find('botCatalog', 'main')
    return asObject(asArray(catalog?.assistants).find(row => row.id === id && !row.archived)?.settings)
  }

  private async probe(target: Target, fresh: boolean): Promise<RuntimeInfo> {
    const { host, selectedModel, key } = target
    if (!host || !getDefaultAgentRuntimeRegistry().get(host)) return { model: null, vision: 'unknown', blocked: '宿主配置不可用' }
    const previous = this.health.get(key)
    if (!fresh && previous && previous.expires > Date.now()) return previous.info
    const running = this.checking.get(key)
    if (running) return running
    const promise = getDefaultAgentRuntimeRegistry().probe(host, { dataDir: this.ports.dataDir, selectedModel })
      .then(result => runtimeInfo(result, target))
      .catch((): RuntimeInfo => ({ model: selectedModel?.id ?? null, vision: 'unknown', blocked: '宿主状态待核对' }))
      .then(info => {
        this.health.set(key, { info, expires: Date.now() + 15_000 })
        if (this.health.size > 128) this.health.delete(this.health.keys().next().value!)
        return info
      }).finally(() => this.checking.delete(key))
    this.checking.set(key, promise)
    return promise
  }

  async summary(ctx: MatterContext, homes: () => Promise<MatterHome[]>, allowedProjectIds?: readonly string[] | Set<string>) {
    const visible = allowedProjectIds && new Set(allowedProjectIds)
    const members = await this.preview(ctx, visible)
    const complete = members.length === ctx.memberIds.length && (!visible || visible.has(ctx.projectId))
    const home = complete && ctx.projectId ? await homes().catch(() => undefined) : undefined
    return {
      mainProjectId: !visible || visible.has(ctx.projectId) ? ctx.projectId || null : null,
      inherited: members.filter(row => row.projectSource === 'channel').length,
      overrides: members.filter(row => row.projectSource === 'member').length,
      home: home?.length ? home.map(h => ({ id: h.id, name: h.name, members: h.members.map(p => p.projectId) }))
        : home ? '未建立匹配的产品 Home' : '未核对',
      members: complete ? members : members.map(m => ({ ...m, primaryProjectId: null })),
    }
  }

  async prepare() {
    await this.ports.ensureSkillCatalog?.().catch(() => null)
  }

  async preview(ctx: MatterContext, visible?: Set<string>, includeDirectories = false) {
    const ids = ctx.memberIds.filter(id => !visible || !ctx.projectsByMember?.[id] || visible.has(ctx.projectsByMember[id]!))
    await Promise.all([this.prepare(),
      ...ids.map(id => this.probe(runtimeTarget(this.config(id)), false))])
    return ids.map(id => this.describe(ctx, id, undefined, undefined, includeDirectories))
  }

  private gui(ctx: MatterContext, id: string, projectId: string | null, vision: ChannelCapability['vision'], enabled: boolean) {
    const settings = asObject(asArray(this.ports.directory.find('botCatalog', 'main')?.channels).find(c => c.id === ctx.channelId)?.settings)
    const opts = parseBotAssistantOptions(this.ports.directory.find('botAssistantOptions', id))
    const conv = this.ports.directory.find('botConversation', ctx.conversationId)
    const gui = conversationGuiControlConfigSchema.safeParse(conv?.guiControl)
    return resolveEffectiveGuiControlPolicy({
      assistantConfig: withMemberPreview(opts.guiControl, settings, id, projectId),
      conversationConfig: gui.success ? gui.data : undefined,
      hasBoundValidProject: !!projectId,
      modelSupportsVision: vision === 'supported' || (vision === 'unknown' && inferModelSupportsVision(runtimeTarget(this.config(id)).selectedModel)),
      forceG0: !enabled,
    })
  }

  describe(ctx: MatterContext, id: string, matter?: ChannelMatter, override?: string | null, includeDirectories = false) {
    return this.inspect(ctx, id, matter, override, includeDirectories).result
  }

  /** Compare one historical selection. Never change the configured model or grant execution. */
  compareDeliveryModel(ctx: MatterContext, id: string, previous: { provider: string; id: string }) {
    const { result, selected, tagFor } = this.inspect(ctx, id)
    if (result.blocked || !selected || (previous.id === selected.id && previous.provider === selected.provider)) return
    return { current: selected, tag: result.deliveryTag, previousTag: tagFor({ provider: previous.provider, id: previous.id }) }
  }

  private inspect(ctx: MatterContext, id: string, matter?: ChannelMatter, override?: string | null, includeDirectories = false) {
    const cfg = this.config(id)
    const target = runtimeTarget(cfg)
    const channel = asArray(this.ports.directory.find('botCatalog','main')?.channels).find(c => c.id === ctx.channelId)
    const settings = asObject(channel?.settings)
    const unassigned = memberUnassigned(settings, id)
    const projectId = unassigned ? null : (override !== undefined ? override : matter && !matter.projectId ? null : ctx.projectsByMember?.[id]) || null
    const conv = asObject(this.ports.directory.find('botConversation', ctx.conversationId))
    const opts = parseBotAssistantOptions(this.ports.directory.find('botAssistantOptions', id))
    const host = target.host
    const registry = getDefaultAgentRuntimeRegistry()
    const port = host && registry.get(host)
    const dedicated = !!ctx.coordinationOnlyIds?.includes(id)
    const hostId = matter?.hostId ?? ctx.hostId
    const hostPolicy = parseBotAssistantOptions(this.ports.directory.find('botAssistantOptions', hostId)).delegation
    const profile = String(cfg.profile ?? 'custom')
    const role = ctx.roles?.[id] ?? profile
    const health = port && this.health.get(target.key)
    const info = health && health.expires > Date.now() ? health.info : undefined
    const vision = !port?.supportsUserImages ? 'text_only' : info?.vision ??
      (target.selectedModel && !inferModelSupportsVision(target.selectedModel) ? 'text_only' : 'unknown')
    let blocked = !port || !ctx.memberIds.includes(id) ? '成员或宿主已不可用'
      : port.requiresExplicitModel && !target.selectedModel ? '未选定模型' : info?.blocked
    const result: ChannelCapability = {
      assistantId: id, profile, role, dedicated, projectId, primaryProjectId: ctx.projectId || null, projectName: null,
      duty: String(asObject(settings.memberDuties)[id] || cfg.title || botProfiles[profile as BotProfile]?.description || role),
      hostCanAssign: hostId === id ? !dedicated : hostPolicy.canDelegate &&
        (hostPolicy.allowedTargetMode !== 'selected' || hostPolicy.allowedTargetIds.includes(id)),
      projectSource: unassigned ? 'unassigned' : !projectId ? 'materials' : override && override !== ctx.projectsByMember?.[id] ? 'temporary'
        : asObject(settings.memberProjects)[id] ? 'member'
        : settings.memberProjectDefault === 'channel' || !opts.projectBinding.enabled || !opts.projectBinding.projectId ? 'channel' : 'assistant',
      permission: 'readOnly', folderScope: 'blocked',
      skills: [], manual: [], disabled: [], unavailable: [],
      host: host ?? 'unknown', model: info?.model ?? target.selectedModel?.id ?? null,
      vision, guiLevel: 'G0', busy: this.ports.assistantBusy?.(id) ?? false,
      tools: {
        files: false, canRequestWrite: false, command: false, browser: false, preview: false,
        delegate: !unassigned && !!port?.channelCollaboration?.delegate && opts.delegation.canDelegate,
        receive: !unassigned && !dedicated && !!port?.channelCollaboration?.receiveDelegation && opts.delegation.allowBeingDelegated,
        engineering: 'none',
      },
    }
    let assignedRoot: unknown
    const inScope = !matter || !projectId || checkHome(matter, projectId)
    if (!inScope) blocked = '目标工程不在本事项授权范围'
    if ((projectId || unassigned) && inScope && ctx.memberIds.includes(id)) {
      try {
        const project = projectId ? this.ports.workbench.project(projectId) : undefined
        if (projectId !== ctx.projectId) assignedRoot = project?.rootPath
        if (projectId && (!project?.active || !this.ports.workbench.projectDirectoryStatus(projectId).available))
          blocked = '工程已停用或目录不可用'
        else {
          const { skills, scope } = this.ports.admin.configuration(id, { projectId, channelId: ctx.channelId, composer: '1' })
          result.projectName = project ? String(project.name) : null
          result.folderScope = scope.mode
          if (includeDirectories && scope.mode === 'selected') result.restrictedDirectories = Object.keys(scope.directories)
          if (!unassigned && (scope.mode === 'blocked' || scope.reason)) blocked = '成员工程目录范围不可用'
          for (const skill of skills) {
            if (!skill.available) result.unavailable.push({ name: skill.name, status: skill.status ?? 'missing' })
            else if (!skill.selectable) result.disabled.push(skill.name)
            else if (skill.manualOnly) result.manual.push(skill.name)
            else if (skill.enabled) result.skills.push(skill.name)
          }
        }
      } catch { blocked = '工程或技能来源待核对' }
    }
    const able = !!projectId && !blocked
    const step = matter?.plan?.steps.find(s => s.assistantId === id)
    const ceiling = conversationPermission(conv.permission, channelPermission(settings))
    if (!matter) result.permissionReason = ceiling === 'readOnly' ? '运行设置为仅工作区'
      : result.projectSource === 'temporary' ? '临时选择的工程仅可读取' : undefined
    const product = asObject(channel?.scenarioHome)
    const productEntries = asArray(product.projects)
    const seat = !channel?.scenarioHome || (asObject(product.profiles)[id] === profile &&
      productEntries[0]?.projectId === ctx.projectId &&
      productEntries.some(e => e.projectId === projectId && (profile !== 'test' || e.role === 'spec')))
    if (!seat) result.permissionReason = '岗位或工程已变化，请核对原产品 Home 分配'
    const canEdit = seat && able && (!!matter || assignedChannelProject(result)) && ceiling !== 'readOnly' && !matter?.readOnly &&
      (!matter || checkHome(matter, projectId!, true))
    result.tools.canRequestWrite = canEdit && !!port?.channelCollaboration?.managedWorkspaceWrite
    if (canEdit && !step?.independent && !step?.readOnly && (!matter || matter.scopes.some(s =>
      s.assistantId === id && s.projectId === projectId && s.status === 'approved' && !s.withdrawnAt)))
      result.permission = ceiling
    result.tools.files = able && !!port?.supportsWorkspaceFiles
    result.tools.command = result.tools.files && !!port?.automation?.controlledVerify && !dedicated
    result.tools.engineering = !unassigned && !matter && !dedicated && (result.skills.includes('setup-yss-harness') ||
      result.skills.includes('yss-home-repo')) ? 'owner' : 'none'
    const resolved = this.gui(ctx, id, projectId, vision, able && !dedicated && !port?.ordinaryOnly)
    if (resolved.ok) {
      result.guiLevel = resolved.policy.level
      result.tools.browser = ['G2', 'G3'].includes(result.guiLevel)
      result.tools.preview = result.tools.browser && resolved.policy.allowProjectPrototypePreview
    }
    if (blocked) result.blocked = blocked
    const endpoint = port?.channelServiceTag?.(this.ports.dataDir)
    const identity = (model: Target['selectedModel']) => [ctx.channelId, id, host, model, endpoint]
    result.service = [port?.displayName, target.selectedModel?.provider, result.model].filter(Boolean).join(' / ')
    const tagFor = (model: Target['selectedModel']) => sha256(JSON.stringify(['channel-delivery', identity(model), cfg.profile,
      opts.defaultSandbox, projectId && opts.folders[projectId],
      ...(channel?.scenarioHome ? [product, productEntries.map(e => opts.folders[String(e.projectId)]), ctx.projectsByMember, ctx.coordinationOnlyIds] : []),
      ctx.projectId, projectId, result.folderScope,
      result.projectSource, conv.checkout, conv.contextStart, ...(assignedRoot ? [assignedRoot] : [])]))
    result.deliveryTag = tagFor(target.selectedModel)
    if (port?.supportsIsolatedChannelSelection && target.selectedModel && endpoint && !blocked)
      result.selectorTag = sha256(JSON.stringify(['channel-selector-text', identity(target.selectedModel)]))

    return { result, selected: target.selectedModel, tagFor }
  }

  async verify(ctx: MatterContext, id: string, matter?: ChannelMatter) {
    const target = runtimeTarget(this.config(id))
    const pid = (matter && !matter.projectId) ? null : ctx.projectsByMember?.[id]
    const [info] = await Promise.all([
      this.probe(target, true),
      pid ? this.ports.admin.checkout(pid) : null,
      this.prepare(),
    ])
    if (info.blocked) throw new WorkbenchError('NOT_READY', info.blocked + '，未派发任何分工。', 503)
    const entry = this.describe(ctx, id, matter)
    // Oral goals need not name an engineering role. Recheck the authorized
    // skills and write limits for the actual assignment at dispatch time.
    const step = matter?.plan?.steps.find(s => s.assistantId === id)
    let goal = matter?.goal ?? ''
    if (matter?.specSource && step?.write && (step.role === 'frontend' || step.role === 'backend')) {
      if (step.projectChanged || entry.role !== step.role || step.projectId !== entry.projectId)
        throw new WorkbenchError('CONFLICT', '实施成员的岗位或工程已变化，请核对分工。', 409)
      goal += step.role === 'frontend' ? ',完成前端开发' : ',完成后端开发'
    }
    const issue = capabilityIssue(goal, entry.role, entry, true)
    if (issue) throw new WorkbenchError('CONFLICT', String(this.config(id).name) + '：' + issue + '。请检查成员能力。', 409)
    if (matter && requiresBrowser(channelWork(matter.goal), entry.role)) {
      const policy = this.gui(ctx, id, entry.projectId, entry.vision, entry.tools.browser)
      const guiService = this.ports.guiControl
      const ready = policy.ok && guiService && (guiService.canBypassCuaDriverForPolicy(policy.policy) ||
        (await guiService.getStatus({ refresh: true }).catch(() => null))?.ready)
      if (!ready)
        throw new WorkbenchError('NOT_READY', '受控浏览器暂不可用，尚未执行验证。', 503)
    }
  }
}

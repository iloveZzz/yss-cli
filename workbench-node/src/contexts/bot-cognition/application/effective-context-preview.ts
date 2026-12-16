import { personalForTurn, isActiveFact } from '../domain/memory-policy.js'
import { botPermissionLabels } from '../../../protocol/contracts/bot-access.js'
import { PROFILE_INSTRUCTIONS, MAX_SKILL_INDEX_BYTES, formatSkillPointerIndexBlock } from './memory-context-compiler.js'
import {
  computeBotFolderScope,
  discoverAssistantSkillsWithContent,
  type StoredOptions,
} from './admin/local-bots-admin.js'
import type { BotMemoryFactsService, MemoryBudgetSnapshot } from '../infrastructure/bot-memory-facts.js'
import type { CliBundleCatalogSnapshot } from '../domain/bundle-profiles-port.js'
import { computeMemoryBudget } from '../infrastructure/bot-memory-facts.js'
import { WorkbenchError } from '../../../protocol.js'
import type { ModelRow } from '../../../store.js'
import { getRoot, type Workbench } from '../../spec-governance/index.js'

function hasEnabledBundleSkill(options: StoredOptions): boolean {
  return Object.entries(options.skills).some(([id, choice]) => choice.enabled && id.startsWith('bundle:'))
}

export function buildCliProfileInspectList(catalog: CliBundleCatalogSnapshot | null | undefined) {
  if (!catalog) return []
  return Object.values(catalog.profileCatalog).map(entry => ({
    id: entry.id,
    defaultSkills: [...entry.defaultSkills],
    optionalSkills: [...entry.optionalSkills],
    retiredCount: Object.keys(entry.retiredSkills).length,
    totalSkills: Object.keys(entry.skills).length,
  }))
}

export function assembleEffectiveContextPreview(input: {
  workbench: Workbench
  memoryFacts?: BotMemoryFactsService
  bundleCatalog?: CliBundleCatalogSnapshot | null
  assistantId: string
  settings: ModelRow
  options: StoredOptions
  allowedProjectIds?: ReadonlySet<string> | null
}): Record<string, unknown> {
  const { workbench, memoryFacts, bundleCatalog, assistantId, settings, options, allowedProjectIds } = input
  const projectId = options.projectBinding.projectId
  const bindingIssue = { kind: 'assistantProjectBinding' }
  const allowNoProject = !projectId && (!!options.skillComposition || hasEnabledBundleSkill(options))
  if (!projectId && !allowNoProject) {
    throw new WorkbenchError('CONFLICT', '助手尚未绑定项目，无法生成预览。', 409, bindingIssue)
  }
  if (projectId && allowedProjectIds && !allowedProjectIds.has(projectId)) {
    throw new WorkbenchError('FORBIDDEN', '当前账号无权查看助手绑定项目的上下文。', 403, bindingIssue)
  }

  let projectName: string | null = null
  let rootPath: string | null = null
  let folderScope: ReturnType<typeof computeBotFolderScope> | null = null

  if (projectId) {
    let project: ModelRow
    try {
      project = workbench.project(projectId)
    } catch (error) {
      if (!(error instanceof WorkbenchError) || error.status !== 404) throw error
      throw new WorkbenchError('CONFLICT', '助手绑定的项目已不在登记列表中。', 409, bindingIssue)
    }
    if (project.active !== true) {
      throw new WorkbenchError('CONFLICT', '助手绑定的项目已停用。', 409, bindingIssue)
    }
    try {
      rootPath = getRoot(project)
    } catch {
      throw new WorkbenchError('CONFLICT', '助手绑定项目的本机目录不可用。', 409, bindingIssue)
    }
    projectName = String(project.name ?? projectId)
    folderScope = computeBotFolderScope(options, projectId, rootPath)
  }

  const profile = typeof settings.profile === 'string' ? settings.profile : 'custom'
  const profileInstruction = PROFILE_INSTRUCTIONS[profile] ?? ''
  const assistantInstruction = String(settings.instruction ?? '')

  const activeSavedMemories = personalForTurn(options, projectId, true)
  const residentMemories = activeSavedMemories.filter(m => m.pinned !== false)
  const topicMemories = activeSavedMemories.filter(m => m.pinned === false)
  const memoryBudget: MemoryBudgetSnapshot = computeMemoryBudget(residentMemories.map(m => String(m.text)))

  let projectFactsInfo: {
    projectId: string
    projectName: string
    count: number
    residentCount: number
    budget: MemoryBudgetSnapshot
    items: Array<{ topic: string, text: string, pinned: boolean }>
  } | null = null
  let residentFactChars = 0
  if (projectId && projectName && memoryFacts) {
    const bundle = memoryFacts.getProjectFacts(projectId)
    const activeFacts = bundle.doc.facts.filter(isActiveFact)
    const residentFacts = activeFacts.filter(f => f.pinned)
    residentFactChars = residentFacts.reduce((sum, f) => sum + f.text.length, 0)
    projectFactsInfo = {
      projectId,
      projectName,
      count: activeFacts.length,
      residentCount: residentFacts.length,
      budget: bundle.budget,
      items: activeFacts.slice(0, 20).map(f => ({ topic: f.topic, text: f.text, pinned: f.pinned })),
    }
  }

  const skills = discoverAssistantSkillsWithContent(
    workbench,
    options,
    projectId,
    folderScope?.mode === 'blocked' ? null : rootPath,
    profile,
    folderScope,
    false,
    undefined,
    bundleCatalog,
  )
  const enabledSkills = skills.filter(s => s.enabled)
  const availableSkills = enabledSkills.filter(s => s.available)
  const skillIndex = formatSkillPointerIndexBlock(availableSkills) ?? ''

  const memoryTextLen = options.memoryEnabled
    ? residentMemories.reduce((sum, m) => sum + String(m.text).length, 0)
    : 0
  const totalChars = profileInstruction.length + assistantInstruction.length + memoryTextLen + residentFactChars + skillIndex.length
  const estimatedTokens = Math.ceil(totalChars / 2.6)

  const boundaries: string[] = [
    `助手的工程权限上限为「${botPermissionLabels[options.permission]}」。实际会话权限依据会话档位、有效检出及目录规则确定。`,
    ...(options.permission === 'requestEdit' ? ['本轮首次写入每个目标工程时，工作台会分别请求确认。'] : []),
  ]
  if (!projectId || !projectName || !folderScope) {
    boundaries.push('未绑定本地工程时无法读写工程文件。仅可使用未绑定范围内已选定的 CLI 技能和导入副本。')
  } else if (options.folders[projectId]?.review) {
    boundaries.push(`对工程「${projectName}」的目录范围当前处于「待核对关闭」状态，工程文件访问已关闭，绝不自动回退工程默认范围。`)
  } else if (folderScope.mode === 'blocked') {
    boundaries.push(`对工程「${projectName}」已设为「禁止访问工程文件」，无法读取或修改该工程任何路径。`)
  } else if (folderScope.mode === 'selected') {
    const validDirs = Object.keys(folderScope.directories)
    boundaries.push(
      validDirs.length > 0
        ? `对工程「${projectName}」仅限访问已选定目录（${validDirs.join('、')}），禁止越界读取其他目录或受保护路径（.git/.yss/.env）。`
        : `对工程「${projectName}」当前没有有效已选目录（${folderScope.reason ?? '已关闭'}），已关闭工程文件访问。`,
    )
  } else if (!options.folders[projectId] || options.folders[projectId]?.mode === 'related') {
    boundaries.push(`在桌面和本机浏览器的个人单聊中，可按权限访问「${projectName}」、已核验的 Home 成员和手动添加的同级文件夹。实际范围见运行设置。受保护文件始终不可访问。`)
  } else if (options.folders[projectId]?.mode === 'project') {
    boundaries.push(`仅可访问「${projectName}」内的普通文件，受保护文件始终不可访问。`)
  } else {
    boundaries.push(`对工程「${projectName}」按工程默认目录范围访问，始终屏蔽 .git、.yss、.env 与密钥文件。`)
  }
  boundaries.push(
    '个人单聊记忆严格隔离于该助手个人单聊，绝不注入频道或泄漏给其他助手；不会静默写入长期记忆。',
    '对话中提交的配置提案未经你显式点击「确认应用」或「微调后应用」绝不落盘，且禁止通过对话提案归档或删除任何助手、频道或文件夹。',
    '不会自动签发 Mandate、不会自动推送代码/合入 PR、不会在保存配置或点击「暂不采用」后偷跑模型。',
  )

  return {
    assistantId,
    assistantName: String(settings.name ?? assistantId),
    soloContextNotice: projectId
      ? '此预览按助手设置中保存的绑定项目装配个人单聊上下文。具体会话以运行设置中的项目为准，频道使用自己的指令和记忆规则。'
      : '此预览展示未绑定本地工程时基于 CLI Bundle 随包只读技能、Profile 规则与个人记忆装配的个人单聊上下文。',
    selectedProject: projectId && projectName ? { id: projectId, name: projectName } : null,
    sections: {
      profileRule: {
        profile,
        text: profileInstruction,
        chars: profileInstruction.length,
        estimatedTokens: Math.ceil(profileInstruction.length / 2.6),
      },
      assistantInstruction: {
        text: assistantInstruction,
        chars: assistantInstruction.length,
        estimatedTokens: Math.ceil(assistantInstruction.length / 2.6),
      },
      personalMemory: {
        enabled: options.memoryEnabled,
        pausedNotice: options.memoryEnabled ? null : '个人记忆已暂停，当前不注入',
        residentCount: residentMemories.length,
        topicRecallCount: topicMemories.length,
        budget: memoryBudget,
        previewItems: options.memoryEnabled
          ? residentMemories.slice(0, 12).map(m => ({ topic: String(m.topic || '默认'), text: String(m.text) }))
          : [],
      },
      projectFacts: projectFactsInfo,
      skills: {
        loadingMode: 'on_demand_index' as const,
        totalEnabled: enabledSkills.length,
        availableCount: availableSkills.length,
        totalBytes: Buffer.byteLength(skillIndex, 'utf8'),
        maxBytes: MAX_SKILL_INDEX_BYTES,
        driftedCount: enabledSkills.filter(s => s.reason?.includes('已更新')).length,
        items: enabledSkills.map(s => ({
          id: s.id,
          name: s.name,
          source: s.source,
          bytes: Buffer.byteLength(s.content, 'utf8'),
          available: s.available,
          drifted: Boolean(s.reason?.includes('已更新')),
          reason: s.reason,
        })),
      },
    },
    totalChars,
    estimatedTokens,
    boundaries,
  }
}

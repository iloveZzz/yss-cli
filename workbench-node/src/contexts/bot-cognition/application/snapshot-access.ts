import { isDeepStrictEqual } from 'node:util'
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { WorkbenchError } from '../../../protocol.js'
import { botPermissionLabels, botPermissions } from '../../../protocol/contracts/bot-access.js'
import { assistantDelegationPolicySchema, type AssistantDelegationPolicy } from '../../../protocol/contracts/bot-delegation.js'
import { guiControlLevelRank } from '../../../protocol/contracts/gui-control.js'
import type { ModelRow } from '../../../store.js'
import { getRoot } from '../../spec-governance/index.js'
import type { SetupActorContext, StoredBotConfigSnapshot, StoredCatalog } from '../domain/setup-schema.js'
import { parseBotAssistantOptions } from './admin/local-bots-admin.js'

// A missing policy predates snapshot support. Never fill in an old or partial grant with permissive defaults.
function snapshotDelegation(
  saved: AssistantDelegationPolicy | undefined, current: AssistantDelegationPolicy,
  targetId: string, catalog: StoredCatalog, warnings: string[], riskWarnings: string[],
): AssistantDelegationPolicy | undefined {
  if (saved === undefined) return
  const parsed = assistantDelegationPolicySchema.safeParse(saved)
  if (!parsed.success || Object.keys(parsed.data).some(key => saved[key as keyof AssistantDelegationPolicy] === undefined)) {
    throw new WorkbenchError('CONFLICT', '快照中的委派策略不完整，无法恢复。请手动核对委派设置。', 409)
  }
  const policy = parsed.data
  if (policy.allowedTargetMode === 'selected') {
    const active = new Set(catalog.assistants.filter(a => !a.archived && a.id !== targetId).map(a => String(a.id)))
    const available = policy.allowedTargetIds.filter(id => active.has(id))
    const skipped = policy.allowedTargetIds.length - available.length
    if (skipped) warnings.push('将跳过 ' + skipped + ' 个不可用的委派目标，仍仅允许指定的助手。')
    policy.allowedTargetIds = available
  }
  if (policy.allowBeingDelegated && !current.allowBeingDelegated) {
    riskWarnings.push('恢复后将允许其他助手向此助手委派任务。')
  }
  if (policy.canDelegate && (!current.canDelegate || (current.allowedTargetMode === 'selected' &&
    (policy.allowedTargetMode === 'all_active' || policy.allowedTargetIds.some(id => !current.allowedTargetIds.includes(id)))))) {
    riskWarnings.push(policy.allowedTargetMode === 'all_active'
      ? '恢复后可向所有在用助手委派任务。' : '恢复后可向指定的 ' + policy.allowedTargetIds.length + ' 个助手委派任务。')
  }
  return policy
}

export function reviewSnapshotAccess(
  snapOpts: StoredBotConfigSnapshot['snapshot']['options'],
  curOpts: ReturnType<typeof parseBotAssistantOptions>,
  targetId: string, catalog: StoredCatalog, actor: SetupActorContext,
  visibleProjects: ReadonlyMap<string, ModelRow>, warnings: string[], riskWarnings: string[],
) {
  let blockedReason: string | null = null
  const restoredDelegation = snapshotDelegation(snapOpts?.delegation, curOpts.delegation, targetId, catalog, warnings, riskWarnings)
  const delegationChanged = restoredDelegation && !isDeepStrictEqual(restoredDelegation, curOpts.delegation)
  if (delegationChanged && !actor.canChangeAssistantControls) {
    blockedReason = '该快照会更改委派策略，请在本机桌面或本机浏览器核对。'
  }
  if (snapOpts) {
    if (snapOpts.guiControl) {
      const saved = parseBotAssistantOptions({ guiControl: snapOpts.guiControl }).guiControl
      const active = curOpts.guiControl
      if (!isDeepStrictEqual(saved, active) && !actor.canChangeAssistantControls) {
        blockedReason = '该快照会更改桌面与浏览器控制，请在本机桌面或本机浏览器核对。'
      }
      if (guiControlLevelRank(saved.maxLevel) > guiControlLevelRank(active.maxLevel)) {
        riskWarnings.push('桌面与浏览器控制上限将从 ' + active.maxLevel + ' 提升至 ' + saved.maxLevel + '。')
      }
      if (saved.allowedNativeApps.some(app => !active.allowedNativeApps.some(a => a.appId === app.appId && a.platform === app.platform)) ||
        active.blockedSites.some(site => !saved.blockedSites.includes(site)) ||
        (saved.allowProjectPrototypePreview && !active.allowProjectPrototypePreview) || (saved.allowAttachChrome && !active.allowAttachChrome)) {
        riskWarnings.push('恢复会扩大应用或浏览器的可用范围，请核对历史授权。')
      }
    }
    if (botPermissions.indexOf(snapOpts.permission) > botPermissions.indexOf(curOpts.permission)) {
      riskWarnings.push(`回滚将单聊默认权限从「${botPermissionLabels[curOpts.permission]}」调整为「${botPermissionLabels[snapOpts.permission]}」。`)
    }
    const boundProject = snapOpts.projectBinding?.projectId
    if (boundProject && !visibleProjects.has(boundProject)) {
      warnings.push(`默认项目「${boundProject}」已失效，回滚时保留当前绑定。`)
    }
    for (const [pid, rule] of Object.entries(snapOpts.folders)) {
      const project = visibleProjects.get(pid)
      if (!project) {
        warnings.push(`工程「${pid}」已取消登记或当前无 view 权，回滚时将自动跳过且不恢复。`)
        continue
      }
      const curRule = curOpts.folders[pid]
      if (!curRule || (curRule.mode === 'blocked' && rule.mode !== 'blocked') || (curRule.mode === 'selected' && rule.mode === 'default')) {
        riskWarnings.push(`回滚将放宽工程「${String(project.name ?? pid)}」的目录访问范围。`)
      }
      if (rule.mode === 'selected') {
        const rootPath = getRoot(project)
        const missingDirs = Object.keys(rule.directories).filter(d => {
          try {
            const abs = join(rootPath, d)
            return !existsSync(abs) || !lstatSync(abs).isDirectory()
          } catch {
            return true
          }
        })
        if (missingDirs.length > 0) {
          warnings.push(`工程「${String(project.name ?? pid)}」中历史目录已不存在（${missingDirs.join('、')}），将标为「目录已失效」且绝不回退工程默认范围。`)
        }
      }
    }
  }
  return { restoredDelegation, blockedReason }
}

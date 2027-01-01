import type { AssistantDelegationPolicy } from '@/services/workbench-bots'

export function delegationLabel(policy: AssistantDelegationPolicy) {
  const { allowBeingDelegated = true, canDelegate = true, allowedTargetMode, allowedTargetIds } = policy
  if (!canDelegate) return allowBeingDelegated ? '仅接受委派' : '已关闭委派'
  if (allowedTargetMode === 'selected') {
    if (!allowedTargetIds?.length) return allowBeingDelegated ? '接受委派 · 未选目标' : '未选委派目标'
    return (allowBeingDelegated ? '双向' : '仅主动') + ' · 白名单 ' + allowedTargetIds.length + ' 项'
  }
  return allowBeingDelegated ? '允许双向委派' : '仅主动委派'
}

export function revisionLabel(version: number, optionsRevision?: number) {
  return optionsRevision === undefined ? '修订 ' + version : '基础 ' + version + ' · 设置 ' + optionsRevision
}

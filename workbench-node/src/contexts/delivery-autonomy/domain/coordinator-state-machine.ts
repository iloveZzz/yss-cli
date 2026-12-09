import { WorkbenchError } from '../../../protocol.js'

/**
 * Pure state machine & DAG validation helpers for Wave 3 Coordinator Mandate (FR-03, FR-04).
 * Zero I/O, zero store/fs imports (`DOMAIN_PURITY`).
 */

export const COORDINATOR_CHILD_STATUSES = [
  'waitingStage',
  'running',
  'blockedByDependency',
  'paused',
  'frozen',
  'frozenWaived',
  'failedOrSuspended',
  'upstreamChanged',
  'revoking',
  'revoking_paused',
  'revoked',
] as const

export type CoordinatorChildStatus = (typeof COORDINATOR_CHILD_STATUSES)[number]

export const COORDINATOR_PARENT_STATUSES = [
  'active',
  'suspended',
  'revoking',
  'revoked',
  'completed',
  'superseded',
] as const

export type CoordinatorParentStatus = (typeof COORDINATOR_PARENT_STATUSES)[number]

export const COORDINATOR_CHILD_TRANSITIONS: Readonly<Record<CoordinatorChildStatus, readonly CoordinatorChildStatus[]>> = {
  waitingStage: ['running', 'blockedByDependency', 'paused', 'upstreamChanged', 'revoking', 'revoked'],
  running: ['paused', 'frozen', 'failedOrSuspended', 'upstreamChanged', 'revoking', 'revoked'],
  blockedByDependency: ['waitingStage', 'running', 'paused', 'upstreamChanged', 'revoking', 'revoked'],
  paused: ['waitingStage', 'running', 'frozen', 'failedOrSuspended', 'upstreamChanged', 'revoking', 'revoked'],
  frozen: ['upstreamChanged', 'frozenWaived', 'revoking', 'revoked'],
  frozenWaived: ['upstreamChanged', 'revoking', 'revoked'],
  failedOrSuspended: ['waitingStage', 'running', 'paused', 'upstreamChanged', 'revoking', 'revoked'],
  upstreamChanged: ['waitingStage', 'running', 'frozenWaived', 'paused', 'revoking', 'revoked'],
  revoking: ['revoking_paused', 'revoked'],
  revoking_paused: ['revoked'],
  revoked: [],
}

export const COORDINATOR_PARENT_TRANSITIONS: Readonly<Record<CoordinatorParentStatus, readonly CoordinatorParentStatus[]>> = {
  active: ['suspended', 'revoking', 'revoked', 'completed', 'superseded'],
  suspended: ['active', 'revoking', 'revoked', 'completed', 'superseded'],
  revoking: ['revoked', 'suspended', 'superseded'],
  completed: ['suspended', 'superseded'],
  revoked: [],
  superseded: [],
}

export function canTransitionCoordinatorChild(from: CoordinatorChildStatus, to: CoordinatorChildStatus): boolean {
  if (from === to) return true
  return COORDINATOR_CHILD_TRANSITIONS[from].includes(to)
}

export function assertCoordinatorChildTransition(from: CoordinatorChildStatus, to: CoordinatorChildStatus): void {
  if (canTransitionCoordinatorChild(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `Coordinator 子仓节点不允许从状态 "${from}" 流转到 "${to}"。`,
    409,
    { from, to },
  )
}

export function canTransitionCoordinatorParent(from: CoordinatorParentStatus, to: CoordinatorParentStatus): boolean {
  if (from === to) return true
  return COORDINATOR_PARENT_TRANSITIONS[from].includes(to)
}

export function assertCoordinatorParentTransition(from: CoordinatorParentStatus, to: CoordinatorParentStatus): void {
  if (canTransitionCoordinatorParent(from, to)) return
  throw new WorkbenchError(
    'CONFLICT',
    `Coordinator Mandate 不允许从状态 "${from}" 流转到 "${to}"。`,
    409,
    { from, to },
  )
}

export interface CoordinatorDagNode {
  projectId: string
  dependsOn: string[]
  status: CoordinatorChildStatus
  wasFrozen: boolean
  frozenOid: string | null
  waivedUpstreamOids: Record<string, string>
  suspendedReason: string | null
}

export function validateCoordinatorDag(nodes: Array<{ projectId: string, dependsOn: string[] }>): string | null {
  if (nodes.length < 2) return '跨仓 Coordinator Mandate 至少需要 2 个不同登记工程。'
  const byId = new Map<string, string[]>()
  for (const node of nodes) {
    if (!node.projectId) return '子仓工程 ID 不能为空。'
    if (byId.has(node.projectId)) return `跨仓拓扑存在重复工程：${node.projectId}`
    byId.set(node.projectId, [...new Set(node.dependsOn)])
  }
  for (const [id, deps] of byId.entries()) {
    for (const dep of deps) {
      if (dep === id) return `工程 ${id} 不能依赖自身。`
      if (!byId.has(dep)) return `工程 ${id} 声明了未参与拓扑的上游依赖：${dep}`
    }
  }
  const color = new Map<string, 0 | 1 | 2>()
  const visit = (id: string): boolean => {
    color.set(id, 1)
    for (const dep of byId.get(id) ?? []) {
      const c = color.get(dep) ?? 0
      if (c === 1) return true
      if (c === 0 && visit(dep)) return true
    }
    color.set(id, 2)
    return false
  }
  for (const id of byId.keys()) {
    if ((color.get(id) ?? 0) === 0 && visit(id)) {
      return '跨仓依赖拓扑存在循环依赖（非有向无环图），已拒绝签发。'
    }
  }
  return null
}

export function transitiveDescendants(nodes: CoordinatorDagNode[], sourceProjectId: string): string[] {
  const children = new Map<string, string[]>()
  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      const list = children.get(dep) ?? []
      list.push(node.projectId)
      children.set(dep, list)
    }
  }
  const visited = new Set<string>()
  const queue = [...(children.get(sourceProjectId) ?? [])]
  const ordered: string[] = []
  while (queue.length > 0) {
    const next = queue.shift()!
    if (visited.has(next)) continue
    visited.add(next)
    ordered.push(next)
    for (const child of children.get(next) ?? []) {
      if (!visited.has(child)) queue.push(child)
    }
  }
  return ordered
}

export function isUpstreamSatisfied(status: CoordinatorChildStatus): boolean {
  return status === 'frozen' || status === 'frozenWaived'
}

export function computeUnlockableProjects(nodes: CoordinatorDagNode[]): string[] {
  const byId = new Map(nodes.map(n => [n.projectId, n]))
  const unlockable: string[] = []
  for (const node of nodes) {
    if (node.status !== 'waitingStage' && node.status !== 'blockedByDependency') continue
    const ready = node.dependsOn.every(dep => {
      const up = byId.get(dep)
      return up !== undefined && isUpstreamSatisfied(up.status)
    })
    if (ready) unlockable.push(node.projectId)
  }
  return unlockable
}

export function applyCrashRecoveryToNodes(nodes: CoordinatorDagNode[]): boolean {
  let changed = false
  for (const node of nodes) {
    if (node.status === 'running' || node.status === 'waitingStage') {
      node.status = 'paused'
      node.suspendedReason = 'restart_paused'
      changed = true
    } else if (node.status === 'revoking') {
      node.status = 'revoking_paused'
      node.suspendedReason = 'revoking_restart_paused'
      changed = true
    }
  }
  return changed
}

/**
 * Pure state machine & DAG validation helpers for Wave 3 Coordinator Mandate (FR-03, FR-04).
 * Zero I/O, zero store/fs imports (`PURE_STATE_MACHINE_BOUNDARY`).
 */

export type CoordinatorChildStatus =
  | 'waitingStage'
  | 'running'
  | 'blockedByDependency'
  | 'paused'
  | 'frozen'
  | 'frozenWaived'
  | 'failedOrSuspended'
  | 'upstreamChanged'
  | 'revoking'
  | 'revoking_paused'
  | 'revoked'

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
  // Kahn / 3-color cycle detection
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

/** Returns all direct and indirect descendants depending on `sourceProjectId` in topological order. */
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

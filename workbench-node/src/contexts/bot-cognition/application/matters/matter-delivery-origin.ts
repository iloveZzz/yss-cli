import type { ModelRow } from '../../../../store.js'
import { asObject, asArray } from '../local-bot-prompt.js'

export interface MatterOriginPorts {
  listCoordinators?: () => ReadonlyArray<{
    status: string; id: string
    children: ReadonlyArray<{ deliveryId: string | null; status: string; suspendedReason: string | null; frozenOid: string | null }>
  }>
  teamDetail?: (specId: string, roundId: string) => Promise<unknown>
}

interface TeamCheck { version: string; gaps: string[] }

function checkTeam(binding: ModelRow, detail: ModelRow, digest: unknown): TeamCheck {
  const unavailable = (reason: string) => ({ version: '', gaps: [reason] })
  const value = asObject(detail.value)
  const round = asObject(value.round)
  const goal = asObject(round.goal)
  const target = asObject(goal.value)
  const progress = asObject(round.progress)
  const step = asArray(progress.steps).find(s => s.id === binding.stepId)
  if (detail.freshness !== 'online' || detail.delegatedBy || !detail.accountId ||
      (binding.accountId && binding.accountId !== detail.accountId) ||
      !Array.isArray(value.permissions) || !value.permissions.includes('view')) {
    return unavailable('团队权限或在线验收记录无法核对，请回到原轮次确认。')
  }
  if (!binding.bindingId || !['bound', 'ended'].includes(String(binding.bindingState)) ||
      round.projectId !== binding.projectId || round.id !== binding.roundId || round.specId !== binding.teamSpecId ||
      !goal.version || goal.version !== binding.goalVersion || !target.specDigest || target.specDigest !== binding.specDigest ||
      !target.candidate || target.candidate !== binding.roundCandidate || !step || step.repository !== binding.repository) {
    return unavailable('团队轮次、采用版本、候选或步骤归属已变化，请在原交付复核。')
  }
  const report = asArray(round.reports).find(r => r.id === step.lastReport && r.attribution === 'current' && r.invalidated === false)
  const input = asObject(report?.input)
  const gaps: string[] = []
  if (step.state !== 'done' || input.step !== step.id || input.goalVersion !== goal.version || !digest ||
      asObject(input.deliveryArtifact).frozenDigest !== digest) gaps.push('团队步骤尚无匹配当前冻结版本的有效交付报告。')
  const items = asArray(progress.items)
  const locked = new Set(Array.isArray(binding.lockedItemIds) ? binding.lockedItemIds : [])
  for (const item of items) if (item.required) locked.add(item.id)
  if (!locked.size) gaps.push('尚未核对团队必验项。')
  for (const id of locked) {
    if (!items.some(item => item.id === id && item.passed === true)) gaps.push('团队验收项 ' + id + ' 未通过')
  }
  if (round.active !== false || progress.status !== 'done' || asArray(round.outcomes).at(-1)?.kind !== 'closed') {
    gaps.push('团队轮次尚未正式结案。')
  }
  return { version: '团队 ' + round.id + ' · ' + goal.version + ' · 步骤 ' + step.id + ' ' + step.state, gaps }
}

/** Keep only minimal facts, never team credentials, full reports or artifacts. Signing always requests a new reading. */
export class MatterDeliveryOrigins {
  private readonly checks = new Map<string, { key: string; until: number; proof: TeamCheck }>()

  constructor(private readonly ports: MatterOriginPorts) {}

  private key(row: ModelRow) { return JSON.stringify([row.version, row.teamBinding, asArray(row.freezes).at(-1)]) }

  async refresh(row: ModelRow | null, force: boolean) {
    if (!row || !this.ports.teamDetail) return
    const binding = asObject(row.teamBinding)
    if (binding.mode !== 'teamBound' || !binding.teamSpecId || !binding.roundId) return
    const id = String(row.id)
    const key = this.key(row)
    const current = this.checks.get(id)
    if (!force && current && current.key === key && current.until > Date.now()) return
    const pending = { key, until: Date.now() + 15000, proof: { version: '', gaps: ['团队在线验收记录待核对。'] } }
    this.checks.set(id, pending)
    try {
      const detail = await this.ports.teamDetail(String(binding.teamSpecId), String(binding.roundId))
      pending.proof = checkTeam(binding, asObject(detail), asArray(row.freezes).at(-1)?.digest)
    } catch {
      pending.proof.gaps = ['无法在线核对团队原轮次，保留未验收状态。']
    }
  }

  read(row: ModelRow) {
    const team = asObject(row.teamBinding).mode === 'teamBound'
    const cached = team && this.checks.get(String(row.id))
    const proof = cached && cached.key === this.key(row) && cached.until > Date.now() ? cached.proof : undefined
    const gaps = team ? [...(proof?.gaps ?? ['团队在线验收记录待核对。'])] : []
    const versions = proof?.version ? [proof.version] : []
    for (const parent of this.ports.listCoordinators?.() ?? []) {
      const child = parent.children.find(c => c.deliveryId === row.id)
      if (!child || parent.status === 'superseded') continue
      versions.push('跨仓 ' + parent.id + ' · ' + parent.status + ' · 子仓 ' + child.status + (child.frozenOid ? ' ' + child.frozenOid : ''))
      if (!['frozen', 'frozenWaived'].includes(child.status) || ['revoked', 'revoking', 'suspended'].includes(parent.status)) {
        gaps.push(child.suspendedReason || '请核对原跨仓交付的暂停、撤销或子仓冻结状态。')
      }
    }
    return { team, gaps, versions }
  }
}

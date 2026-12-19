import { sha256 } from '../../../../protocol.js'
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

function checkTeam(binding: ModelRow, detail: ModelRow, digest: unknown, verified: Set<unknown>): TeamCheck {
  const unavailable = (reason: string) => ({ version: '', gaps: [reason] })
  const value = asObject(detail.value)
  const spec = asObject(value.spec)
  if (detail.freshness !== 'online' || detail.delegatedBy || !detail.accountId || binding.accountId !== detail.accountId ||
      !Array.isArray(value.permissions) || !value.permissions.includes('view') || spec.id !== binding.teamSpecId ||
      spec.projectId !== binding.projectId) return unavailable('无法核实团队交付的当前查阅权限。')
  if (!binding.bindingId || !binding.goalVersion || !binding.specDigest || !digest ||
      !['bound', 'ended'].includes(String(binding.bindingState))) return unavailable('无法核实原作业和受测版本。')

  // Check the original audience and scope even for local verifier results.
  const items = Array.isArray(binding.lockedItemIds) ? binding.lockedItemIds : []
  if (items.length && binding.bindingState !== 'drifted' && items.every(id => verified.has(id)))
    return { version: '自动实测 · ' + binding.specDigest, gaps: [] }
  const facts = asArray(asObject(value.reader).evidence)
  const delivery = sha256(JSON.stringify([binding.bindingId, digest]))
  const covered = items.length && items.every(item => {
    const subject = sha256(JSON.stringify([binding.roundId, binding.goalVersion, item]))
    const receipt = facts.findLast(entry => entry.version === binding.specDigest && entry.actor &&
      asObject(entry.signed).subject === subject)
    const signed = asObject(receipt?.signed)
    return signed.outcome === 'accept' && Array.isArray(signed.deliveries) && signed.deliveries.includes(delivery)
  })
  if (!covered) return unavailable('当前冻结版本和原委托范围缺少可核实的团队签收回执。')
  return { version: '团队原始签收 · ' + binding.specDigest, gaps: [] }
}

/** Keep only minimal facts, never team credentials, full reports or artifacts. Signing always requests a new reading. */
export class MatterDeliveryOrigins {
  private readonly checks = new Map<string, { key: string; until: number; proof: TeamCheck }>()

  constructor(private readonly ports: MatterOriginPorts) {}

  private key(row: ModelRow) { return JSON.stringify([row.version, row.teamBinding, asArray(row.freezes).at(-1)]) }

  async refresh(row: ModelRow | null, _force: boolean) {
    if (!row || !this.ports.teamDetail) return
    const binding = asObject(row.teamBinding)
    if (binding.mode !== 'teamBound' || !binding.teamSpecId || !binding.roundId) return
    const id = String(row.id)
    const key = this.key(row)
    const pending = { key, until: Date.now() + 15000, proof: { version: '', gaps: ['无法核实团队原始签收回执。'] } }
    this.checks.set(id, pending)
    try {
      const detail = await this.ports.teamDetail(String(binding.teamSpecId), String(binding.roundId))
      pending.proof = checkTeam(binding, asObject(detail), asArray(row.freezes).at(-1)?.digest, new Set(Array.isArray(row.measuredItems) ? row.measuredItems : []))
    } catch {
      pending.proof.gaps = ['无法在线核对团队原始签收回执。']
    }
  }

  read(row: ModelRow) {
    const team = asObject(row.teamBinding).mode === 'teamBound'
    const cached = team && this.checks.get(String(row.id))
    const proof = cached && cached.key === this.key(row) && cached.until > Date.now() ? cached.proof : undefined
    const gaps = team ? [...(proof?.gaps ?? ['无法核实团队原始签收回执。'])] : []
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

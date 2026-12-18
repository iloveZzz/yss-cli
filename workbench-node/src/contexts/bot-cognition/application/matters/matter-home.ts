import { sha256, WorkbenchError } from '../../../../protocol.js'
import type { ChannelMatter, MatterHome } from '../../../../protocol/contracts/bot-matter.js'
import type { SpecGovernanceRepository } from '../../../spec-governance/index.js'
import type { LocalBotsAdmin } from '../admin/local-bots-admin.js'

export interface MatterHomePorts {
  admin: Pick<LocalBotsAdmin, 'checkout'>
  maps: Pick<SpecGovernanceRepository, 'discoverBotHomeMaps' | 'verifyBotHomeMember'>
}

/** Check all grants against one current checkout per project, including a
 * shared project whose contributors hold different directory grants. */
export async function changedScopeIds(admin: MatterHomePorts['admin'], matter: ChannelMatter) {
  const approved = matter.scopes.filter(scope => scope.status === 'approved')
  const checkouts = new Map<string, string>()
  for (const id of new Set(approved.map(scope => scope.projectId)))
    checkouts.set(id, (await admin.checkout(id)).identity)
  return approved.filter(scope => scope.checkout !== checkouts.get(scope.projectId)).map(scope => scope.id)
}

function stale(): never {
  throw new WorkbenchError('CONCURRENT_CHANGE', 'Home 成员、检出或项目范围已变化，请重新核对。', 409)
}

/** Never resolve from personal folder choices, imported siblings or per-Bot restoration overrides. */
export async function eligibleHomes(ports: MatterHomePorts, projectId: string, eligible: string[]): Promise<MatterHome[]> {
  if (!projectId) return []
  const anchor = await ports.admin.checkout(projectId)
  const result: MatterHome[] = []
  for (const map of await ports.maps.discoverBotHomeMaps(anchor.path, undefined)) {
    const members: MatterHome['members'] = []
    const seen = new Set<string>()
    let ambiguous = false
    for (const member of map.members) {
      if (member.reason) continue
      for (const choice of member.choices) {
        const id = choice.projectId
        if (!id || !eligible.includes(id) || !choice.active || ['archived','removed'].includes(choice.disposition)) continue
        const checkout = await ports.admin.checkout(id).catch(() => null)
        if (!checkout || checkout.path !== choice.root) continue
        try { await ports.maps.verifyBotHomeMember(map, member, checkout.path) } catch { continue }
        if (seen.has(checkout.repositoryKey) || members.some(row => row.key === member.key || row.projectId === id)) ambiguous = true
        seen.add(checkout.repositoryKey)
        members.push({ key: member.key, projectId: id, name: checkout.name, checkout: checkout.identity,
          baseline: checkout.head ?? '', readOnly: member.readOnly })
      }
    }
    if (ambiguous || !members.some(row => row.projectId === anchor.projectId && row.checkout === anchor.identity)) continue
    const mapDigest = sha256(JSON.stringify([map.id, map.members.map(m => [m.key,m.fingerprint,m.readOnly])]))
    result.push({ id: map.id, name: map.name, mapDigest, members })
  }
  return result
}

export function chooseHome(available: MatterHome[], id: string, digest: string, projectIds: string[], anchor: string) {
  const home = available.find(h => h.id === id && h.mapDigest === digest)
  if (!home || !projectIds.includes(anchor)) stale()
  const members = home.members.filter(p => projectIds.includes(p.projectId))
  if (members.length !== projectIds.length) stale()
  return { ...home, members }
}

export function checkHome(m: ChannelMatter, projectId: string, write = false, checkout?: string) {
  if (!m.home) return !m.homeRequired || projectId === m.projectId
  const member = m.home.members.find(p => p.projectId === projectId)
  return !!member && !(write && member.readOnly) && (!checkout || member.checkout === checkout)
}

export async function verifyHome(ports: MatterHomePorts, m: ChannelMatter, projectId?: string | null) {
  if (!m.home) return
  if (projectId && !checkHome(m, projectId)) stale()
  const ids = m.home.members.map(p => p.projectId)
  const homes = await eligibleHomes(ports, m.projectId, ids)
  const next = chooseHome(homes, m.home.id, m.home.mapDigest, ids, m.projectId)
  if (next.members.some(n => !m.home!.members.some(p => p.projectId === n.projectId && p.key === n.key &&
      p.checkout === n.checkout && p.baseline === n.baseline && p.readOnly === n.readOnly))) stale()
}

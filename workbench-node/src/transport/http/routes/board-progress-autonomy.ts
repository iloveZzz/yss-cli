import { conflict, inaccessible } from '../../../contexts/team-forge/index.js'
import type { ProgressConfig } from '../../../protocol/board-progress.js'
import { channelEntries, load } from './acceptance-board-source.js'
import { hash, type Binding, type Seat, type Session, type PreviewFacts } from './board-progress-model.js'

type Scope = Omit<Session, 'config' | 'binding'>
type Home = NonNullable<Binding['home']>
type Choice = { channel?: string; reviewer?: string; verificationOnly?: boolean }

// Resolve from the user's active channel, never from a model's project names
// or the list of all projects visible on this device.
function select(s: Scope, ids: Set<string>, choice: Choice) {
  const {ctx, identity, allowed, source} = s
  const eligible = channelEntries(ctx, load(ctx, identity), allowed, choice).flatMap(({ channel: c, projectId, capabilities }) => {
    if (c.sync || !ctx.bots.isChannelOwner(c.id) || !ids.has(projectId)) return []
    const task = ctx.bots.queuedAccess(c.conversation).taskAccess
    const members = c.members.flatMap(m => {
      if (!ids.has(m.project) || !m.deliveryTag) return []
      const cap = capabilities.get(m.id)
      if (!cap?.tools.files || cap.blocked || cap.folderScope === 'blocked' || cap.dedicated) return []
      const seat: Seat = {channel:c.id, conversation:c.conversation, project:m.project, bot:m.id, tag:m.deliveryTag}
      const developer = cap.permission === 'fullAccess' && cap.tools.canRequestWrite && cap.profile !== 'test'
      const executable = task.permission === 'fullAccess' && cap.permission === 'fullAccess' && cap.folderScope !== 'selected'
      const rank = (executable ? 64 : 0) + (cap.profile === 'test' ? 16 : 0) +
        (c.defaultBot === m.id ? 2 : 0) + Number(m.project === source)
      return [{seat, rank, developer, permission: cap.permission, profile: cap.profile, scope:cap.folderScope}]
    }).sort((a,b) => b.rank - a.rank || a.seat.bot.localeCompare(b.seat.bot))
    const reviewer = members.find(m => !choice.reviewer || choice.reviewer === m.seat.bot)
    if (!reviewer) return []
    const full = task.permission === 'fullAccess'
    const developer = !choice.verificationOnly && full ? members.filter(m => m.developer)
      .sort((a,b) => Number(/^(developer|backend|frontend|engineer)$/.test(b.profile)) -
        Number(/^(developer|backend|frontend|engineer)$/.test(a.profile)))[0]?.seat : undefined
    return [{review:reviewer.seat, developer, command:full && reviewer.permission === 'fullAccess' &&
      reviewer.scope !== 'selected', permission:task.permission, accessRevision:String(task.revision),
      rank: (projectId === source ? 32 : 0) + reviewer.rank + Number(full)*4}]
  }).sort((a,b) => b.rank-a.rank || a.review.channel.localeCompare(b.review.channel))
  return eligible[0]
}

// Use the same ranking as execution. The preview confers no authority.
export function previewReceiver(s: Scope, projects: string[]) {
  if (projects.some(id => !s.allowed.has(id))) return
  if (!s.ctx.bots.catalog().catalog.channels.some(c => !c.archived)) return null
  const match = select(s, new Set([s.source, ...projects]), {verificationOnly:true})
  return match?.command ? {channel:match.review.channel, member:match.review.bot} : null
}

export async function resolveAutomatic(s: Scope, choice: Choice, preview?: PreviewFacts) {
  const {ctx, allowed, source, identity} = s
  await s.access(source, 'read')
  const home = await (preview?.home() ?? ctx.specGovernance.channelHomeBindings(source))
  const members: Home['members'] = (home?.projects ?? []).map(p => ({
    project:p.projectId, entry:p.entryId, role:p.role, writable:!p.readOnly
  }))
  if (!members.some(m => m.project === source))
    members.unshift({project:source, entry:'main', role:home ? 'spec' : 'project', writable:!home})
  const ids = new Set(members.map(m => m.project))
  if ([...ids].some(id => !allowed.has(id))) inaccessible()
  const selected = select(s, ids, choice)
  if (!selected) conflict('该产品没有可接收任务的本机频道成员，请核对当前频道的工程和成员权限。', {receiver:'missing'})
  // Only a fresh, unassigned verification needs a runnable receiver here.
  // Existing assignments and explicitly selected channels retain their binding.
  if (choice.verificationOnly && !choice.channel && !choice.reviewer && !selected.command)
    conflict('当前频道或成员未获准运行工程测试，请核对原授权。', {receiver:'missing'})
  const { review, developer, permission, command, accessRevision } = selected
  const config: ProgressConfig = {
    automatic:true, verificationOnly:!!choice.verificationOnly, targets:[],
    reviewer:review.bot, reviewChannel:review.channel, jointProject:review.project, jointVerifier:'home',
    inputs:[...ids].filter(id => id !== review.project).map(project => ({project})),
  }
  const checkouts: Record<string,string> = {}
  const pins = await Promise.all([...ids].map(async id => {
    await s.access(id, 'read')
    return preview?.checkout(id) ?? ctx.botsAdmin.checkout(id)
  }))
  const trees = new Set<string>()
  const locations:Record<string,string>={}
  for (const c of pins) {
    trees.add(c.worktreeKey)
    checkouts[c.projectId] = c.managedIdentity
    locations[c.projectId]=hash([c.repositoryKey,c.worktreeKey,c.path,c.branch,
      home?.projects.find(m=>m.projectId===c.projectId)?.pin])
  }
  if (identity !== ctx.teamBridge.team.memoryIdentity()) inaccessible()
  const binding: Binding = {
    review, host:review, targets:[], joint:'home', checkouts, inputs:config.inputs,
    home:{id:home?.id ?? source, revision:home?.revision ?? source, members, developer, command, permission, accessRevision}
  }
  Object.defineProperty(binding,'worktrees',{value:[...trees]})
  Object.defineProperty(binding,'locations',{value:locations})
  const session = {...s, config, binding}
  assertAutomatic(session)
  return session
}

export const seatChanged = '频道、成员或权限已变化，已停止本轮操作。'
export function assertAutomatic(s: Session) {
  const home = s.binding.home!
  const match = select(s, new Set(Object.keys(s.binding.checkouts)), {
    channel:s.config.reviewChannel, reviewer:s.config.reviewer, verificationOnly:s.config.verificationOnly,
  })
  if (!match) conflict(seatChanged)
  const {rank, review, ...permissions} = match
  if (hash(review) !== hash(s.binding.review) ||
      hash(permissions) !== hash({developer:home.developer,command:home.command,permission:home.permission,
        accessRevision:home.accessRevision})) conflict(seatChanged)
}

export async function bindAutomatic(s: Omit<Session, 'binding'>, preview?: PreviewFacts) {
  const {binding,config} = await resolveAutomatic(s, {
    channel:s.config.reviewChannel, reviewer:s.config.reviewer, verificationOnly:s.config.verificationOnly,
  }, preview)
  if (hash(config) !== hash(s.config)) conflict('Home 成员范围已变化，请按当前产品重新推进。')
  return binding
}

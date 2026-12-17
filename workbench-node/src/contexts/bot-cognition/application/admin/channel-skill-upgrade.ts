import { z } from 'zod'
import { identifier, sha256, WorkbenchError } from '../../../../protocol.js'
import { recordedJob, terminalJobStatus } from '../../../../kernel/storage/history.js'
import type { ModelRow } from '../../../../store.js'
import { getRoot } from '../../../spec-governance/index.js'
import { bindSkill, emptyComposition, initialSource, readComposition, scopedBindings, type SkillBinding, type SkillComposition } from '../../domain/skill-composition.js'
import { memberUnassigned, memberAdditions, memberPrototypeAllowed, memberSkillGroup } from '../../domain/channel-member-skills.js'
import { compositionFor, resolveComposition, skillCatalog } from './skill-discovery-service.js'
import { BOT_CATALOG_KIND, BOT_CONVERSATION_KIND, BOT_OPTIONS_KIND, computeBotFolderScope, loadBotCatalog,
  parseOptions, type LocalBotsAdminContext } from './admin-types-and-options.js'

const request = z.object({
  conversationId: identifier,
  action: z.enum(['preview','apply','undo']),
  digest: z.string().length(64).optional(),
  choices: z.array(z.object({ id: identifier, names: z.array(z.string().min(1).max(512)).max(512),
    preview: z.boolean().optional() }).strict()).max(100).default([]),
  batchId: z.string().optional(),
}).strict()
type Change = { id: string, scope: string, name: string, digest: string,
  before: null, after: Pick<SkillBinding,'id'|'fingerprint'|'manualOnly'> }
function bindingDigest(b: SkillBinding) {
  return sha256(JSON.stringify([b.scope,b.id,b.fingerprint,b.manualOnly,b.sourceFingerprint,
    Object.entries(b.resources ?? {}).sort(([a],[z])=>a.localeCompare(z)),b.legacy]))
}
type Batch = { id: string, at: string, changes: Change[] }
function stale(): never {
  throw new WorkbenchError('CONCURRENT_CHANGE','频道、成员、来源或授权范围已变化，请重新检查。',409)
}
function conflict(message: string): never { throw new WorkbenchError('CONFLICT', message, 409) }

function snapshot(ctx: LocalBotsAdminContext, channelId: string, conversationId: string) {
  const catalog = loadBotCatalog(ctx.directoryRepo, true)
  const channel = catalog.channels.find(c=>c.id===channelId && !c.archived)
  const topic = ctx.directoryRepo.findForWrite(BOT_CONVERSATION_KIND,conversationId)
  if (!channel || !topic || topic.archived || topic.ownerId !== channelId) stale()
  const settings = channel.settings as ModelRow
  const main = String((topic.checkout as ModelRow | undefined)?.projectId ?? '')
  const overrides = (settings.memberProjects ?? {}) as Record<string,string>
  const seats = (settings.memberIds as string[]).map(id => {
    const bot = catalog.assistants.find(a => a.id === id && !a.archived)
    if (!bot) stale()
    const config = bot.settings as ModelRow
    const options = parseOptions(ctx.directoryRepo.findForWrite(BOT_OPTIONS_KIND,id))
    const fallback = settings.memberProjectDefault === 'channel' || !options.projectBinding.enabled
      ? main : options.projectBinding.projectId || main
    const unassigned = memberUnassigned(settings, id)
    const scope = main && !unassigned ? overrides[id] || fallback : ''
    return { id, scope, profile: String(config.profile ?? 'custom'), name: String(config.name ?? id),
      unassigned, projectSource: unassigned ? '未分配' : !scope ? '仅材料' : overrides[id] ? '单独指定' : fallback === main ? '跟随主工程' : '助手工程',
      version: bot.version, options }
  })
  return { catalog, channel, settings, seats, main }
}

// Re-read after asynchronous rights checks. Nothing awaits between validation and the atomic write.
export async function channelSkillUpgrade(ctx: LocalBotsAdminContext, id: string, payload: unknown,
  check: (project: string) => Promise<void>) {
  const channelId = identifier.parse(id)
  const input = request.parse(payload)
  const snapshotNow = () => snapshot(ctx, channelId, input.conversationId)
  const initial = snapshotNow()
  const allowed = new Set([initial.main,...initial.seats.map(s=>s.scope)].filter(Boolean))
  for (const project of allowed) await check(project)
  const { catalog, channel, settings, seats, main } = snapshotNow()
  if ((main && !allowed.has(main)) || seats.some(s=>s.scope && !allowed.has(s.scope))) stale()
  const bundle = ctx.bundleProfiles?.cachedCatalogSync()
  const unavailable = !bundle ? '未取得 CLI 默认清单，请检查 CLI 后重试。当前仅可撤销原有的预览授权。' : ''
  const independent = readComposition(settings.skillComposition)?.mode === 'independent'
  const additions = { ...(settings.memberSkillAdditions ?? {}) as Record<string,SkillComposition> }
  const grants = { ...(settings.memberPrototypeProjects ?? {}) as Record<string,string> }
  let history = structuredClone((settings.memberSkillHistory ?? []) as Batch[])
  const people = seats.map(({ options, ...seat }) => {
    const { id, scope, profile } = seat
    const entry = bundle?.profileCatalog[profile]
    const own = compositionFor(options, profile)
    const effective = memberSkillGroup(settings,id,scope || null,own)
    const project = scope ? ctx.workbench.project(scope) : undefined
    const folders = (() => {
      if (!project?.active) return null
      try { return computeBotFolderScope(options,scope,getRoot(project)) } catch { return null }
    })()
    const reason = seat.unassigned ? '未分配工程，仅可使用随包技能' : !scope ? '仅材料，绑定工程后可采用' : !project?.active ? '工程已停用' :
      !folders || folders.mode === 'blocked' ? '目录访问受限' : unavailable ||
      (!entry && profile !== 'custom' ? 'CLI 未提供该角色' : '')
    const pool = reason && !seat.unassigned ? [] : skillCatalog(ctx.workbench,options,scope || null,null,independent ? 'custom' : profile,folders,undefined,bundle)
    const resolved = resolveComposition(ctx.workbench,effective,scope || null,pool)
    const defaults = entry?.defaultSkills ?? []
    const skills = Array.from(new Set([...defaults,...effective.items.map(x=>x.name)])).map(name => {
      const current = effective.items.find(i=>i.name===name)
      const row = resolved.find(i=>i.name===name)
      const candidate = initialSource(name,scope,profile,pool)
      const extra = !defaults.includes(name)
      const assignable = !independent && !reason && !extra && !!candidate && (!current ||
        current.enabled && !current.pending && !scopedBindings(current,scope).length)
      const state = current && !current.enabled ? '已停用' : seat.unassigned && row?.selectable ? '随包技能' : reason ? '受限' : assignable
        ? current ? '本工程待绑定' : '可新增' : row?.selectable ? extra ? '额外技能' :
          current?.origin === 'user' ? '自定义来源' : '已配置'
        : row?.reason || (independent ? '独立组合未选择' : '来源缺失、受限或存在歧义')
      const source = assignable ? candidate : row
      return { name, state, assignable, source: source?.id, fingerprint: source?.fingerprint, manualOnly: !!source?.manualOnly,
        active: !!row?.selectable && (!reason || seat.unassigned), extra }
    })
    return { ...seat, revision: options.revision, projectName: String(project?.name ?? ''), reason, skills,
      preview: memberPrototypeAllowed(settings,id,scope), inheritedPreview: !seat.unassigned && !!options.guiControl.allowProjectPrototypePreview,
      previewRole: ['spec','frontend','test'].includes(profile), gui: options.guiControl.maxLevel, pool }
  })
  const members = people.map(({ pool: _pool, ...rest })=>rest)
  const digest = sha256(JSON.stringify([channelId,input.conversationId,channel.version,main,bundle?.bundleDigest,independent,members]))
  const batches = history.map(b=>({ id:b.id, at:b.at, count:b.changes.length,
    changes:b.changes.filter(c=>people.some(p=>p.id===c.id && p.scope===c.scope))
      .map(c=>({ member:c.id, name:c.name, source:c.after?.id })) }))
  if (input.action === 'preview') return { digest, independent, members, batches, unavailable }
  if (digest !== input.digest || new Set(input.choices.map(x=>x.id)).size !== input.choices.length) stale()
  const topics = new Set(ctx.directoryRepo.list(BOT_CONVERSATION_KIND).filter(c=>c.ownerId===channelId).map(c=>String(c.id)))
  const revokeOnly = input.action === 'apply' && input.choices.length > 0 &&
    input.choices.every(choice => choice.preview === false && choice.names.length === 0)
  if (!revokeOnly && unavailable) conflict(unavailable)
  if (!revokeOnly && ([...topics].some(t=>ctx.busyConversations.has(t) || ctx.delegationGuard?.hasBlockingForConversation(t)) ||
      ctx.jobLedger.listJobs().some(j=>{
        const job = recordedJob(j)
        return !terminalJobStatus(String(job.status)) && topics.has(String((job.bot as ModelRow | undefined)?.conversationId))
      }))) conflict('频道还有任务在运行，请在本轮结束后应用。')
  const changes: Change[] = []
  const batchId = sha256(JSON.stringify([digest, input.choices])).slice(0,24)
  let previewChanges = 0
  let skipped = 0
  if (input.action === 'apply') {
    for (const choice of input.choices) {
      const person = people.find(p=>p.id===choice.id)
      if (!person || !person.scope || new Set(choice.names).size!==choice.names.length) stale()
      if (choice.preview !== undefined && choice.preview !== person.preview) {
        if (!person.previewRole || (choice.preview && person.reason)) stale()
        if (choice.preview) grants[choice.id]=person.scope
        else delete grants[choice.id]
        previewChanges++
      }
      if (!choice.names.length) continue
      const group = memberAdditions(settings,choice.id) ?? emptyComposition('inherit')
      for (const name of choice.names) {
        const skill = person.skills.find(s=>s.name===name && s.assignable)
        const candidate = person.pool.find(s=>s.id===skill?.source)
        if (!candidate || !skill || independent || !candidate.available || candidate.fingerprint!==skill.fingerprint) stale()
        bindSkill(group,name,person.scope,candidate,true,'template')
        const binding = scopedBindings(group.items.find(i=>i.name===name)!,person.scope)[0]!
        changes.push({id:choice.id,scope:person.scope,name,digest:bindingDigest(binding),before:null,
          after:{id:binding.id,fingerprint:binding.fingerprint,manualOnly:binding.manualOnly}})
      }
      group.revision++
      additions[choice.id]=group
    }
    if (!changes.length && !previewChanges) conflict('请先选择需要补齐的技能或调整预览授权。')
    if (changes.length) {
      // An identical pin recreated after removing a member is owned by this batch only.
      const key = (c:Change) => JSON.stringify([c.id,c.scope,c.name])
      const replaced = new Set(changes.map(key))
      history = history.map(b=>({...b,changes:b.changes.filter(c=>!replaced.has(key(c)))})).filter(b=>b.changes.length)
      history.unshift({ id: batchId, at: new Date().toISOString(),changes })
    }
  } else {
    if (!input.batchId || independent) stale()
    const batch = history.find(b=>b.id===input.batchId)
    if (!batch) stale()
    for (const change of batch.changes) {
      const person = people.find(p=>p.id===change.id && p.scope===change.scope)
      const group = additions[change.id]
      const item = group?.items.find(i=>i.name===change.name)
      const pin = item && scopedBindings(item,change.scope)[0]
      if (!person || !group || !item?.enabled || item.origin!=='template' || !pin ||
          scopedBindings(item,change.scope).length !== 1 || bindingDigest(pin)!==change.digest) { skipped++; continue }
      item.bindings=item.bindings.filter(b=>b.scope!==change.scope)
      group.items=group.items.filter(i=>i.bindings.length)
      group.revision++
      changes.push(change)
    }
    if (!changes.length) conflict('该批技能已变化或不属于本话题的工程，没有可撤销的项。')
    batch.changes=batch.changes.filter(c=>!changes.includes(c))
    if (!batch.changes.length) history.splice(history.indexOf(batch),1)
  }
  channel.settings = { ...settings, memberSkillAdditions:additions, memberPrototypeProjects:grants, memberSkillHistory:history.slice(0,20) }
  channel.version = Number(channel.version ?? 0)+1
  catalog.version++
  ctx.store.commitEffects({records:[{ kind:BOT_CATALOG_KIND, id:'main',payload:{ ...catalog } }]})
  return { changed: changes.length, skipped, previewChanges, batchId: input.batchId ?? batchId }
}

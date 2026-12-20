import { z } from 'zod'
import { normalizeRelativePath } from '../../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { listAllowedFiles, searchWorkspaceFiles, workspaceSampler } from '../../../agent-runtime/index.js'
import { memberUnassigned } from '../../domain/channel-member-skills.js'
import { computeBotFolderScope, parseBotAssistantOptions } from '../admin/admin-types-and-options.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import type { ExecuteRoundParams, RoundRuntimeContext } from './round-types.js'

const request = z.strictObject({
  action: z.enum(['select', 'list', 'search', 'read']),
  project: z.string().min(1).max(128),
  path: z.string().trim().min(1).max(4096).optional(),
  query: z.string().trim().min(1).max(256).regex(/^[^\r\n\0]+$/).optional(),
  offset: z.int().nonnegative().optional(),
})
const registration = z.object({
  homeId: z.string(), preparationId: z.string(), profiles: z.record(z.string(), z.string()),
  projects: z.array(z.object({
    entryId: z.string(), projectId: z.string(), role: z.enum(['spec','backend','frontend']),
  })).min(1).max(3),
})
function denied(): never {
  throw new WorkbenchError('FORBIDDEN', '频道岗位、工程或 Home 授权已变化，请核对本机绑定和接收范围。', 403)
}

// The marker comes from the setup transaction. Never infer authority from names,
// relative paths, prompt text, a matching topic title or a shared parent folder.
export async function channelHome(ctx: RoundRuntimeContext, p: ExecuteRoundParams, verify: () => void) {
  const child = p.delegation?.sourceChannel
  const id = child || p.channelId
  if (!id || !p.checkoutSnapshot || p.channelMaterials) return
  const owner = child ? p.delegation!.rootConversationId : p.convId
  const catalog = () => ctx.directoryRepo.find('botCatalog', 'main')
  const channel = () => asArray(catalog()?.channels).find(c => c.id === id && !c.archived)
  const initial = channel()?.scenarioHome
  if (!initial) return
  const product = registration.parse(initial)
  const main = product.projects[0].projectId
  const assigned = String(p.checkoutSnapshot.projectId)
  const profile = product.profiles[p.assistantId]
  const current = product.projects.find(e => e.projectId === assigned)
  const rootRun = () => child ? ctx.activeJobs.get(p.delegation!.rootJobId) : undefined
  const root = rootRun()
  const access = child ? root?.channelAccess : p.projectAccess
  const readers = new Set([p.assistantId, ...(p.channelReaders ?? [])])
  if (root?.assistantId) readers.add(root.assistantId)

  function checkSeat(member: string, write = false) {
    verify()
    const live = channel()
    const settings = asObject(live?.settings)
    const conv = ctx.directoryRepo.find('botConversation', owner)
    const role = product.profiles[member]
    const assistant = asArray(catalog()?.assistants).find(a => a.id === member && !a.archived)
    const project = product.projects.find(e => e.role === (role === 'test' ? 'spec' : role))
    if (!live || JSON.stringify(live.scenarioHome) !== JSON.stringify(initial) || conv?.ownerId !== id ||
        conv.archived || asObject(conv.checkout).projectId !== main || !assistant || !project ||
        asObject(assistant.settings).profile !== role || !Array.isArray(settings.memberIds) ||
        !settings.memberIds.includes(member) || memberUnassigned(settings, member) ||
        ctx.matters?.projectFor(member, main, owner) !== project.projectId ||
        member === p.assistantId && assigned !== project.projectId ||
        write && (settings.channelReadOnly || Array.isArray(settings.coordinationOnlyIds) && settings.coordinationOnlyIds.includes(member)) ||
        p.controller.signal.aborted || ctx.isClosing()) denied()
  }

  // Only a live interactive request supplies this callback. No persisted token,
  // schedule, retry, native child, external request or summary can recreate it.
  const readable = !!access && !!(child ? root && root.conversationId === owner : p.channelReaders?.length) &&
    !p.fromQueuedNote && !p.fromExternalRequest && !p.automatedMatter && !p.matterId &&
    !p.playbookAutomatic && !p.receivingSummary && !p.matterExpert && !p.folderScope?.reason && p.folderScope?.mode !== 'blocked'

  async function bindings() {
    const home = (await ctx.specGovernance?.listHomes(product.homeId))?.homes[0]
    if (!home || !home.scenarioMapDigest || home.stale || home.rows.length !== product.projects.length) denied()
    const members = new Map<string, { root: string, pin: string, readOnly: boolean }>()
    for (const entry of product.projects) {
      const row = home.rows.find(r => r.id === entry.entryId)
      const binding = home.bindings.find(b => b.projectId === entry.projectId && b.entryId === entry.entryId)
      if (!row || !binding?.available || !binding.localIdentity || binding.identityMismatch || !home.projectIds.includes(entry.projectId)) continue
      const project = ctx.workbench.project(entry.projectId)
      if (!project.active || project.rootPath !== binding.rootPath || (project.disposition ?? 'registered') !== 'registered') continue
      members.set(entry.entryId, {root: binding.rootPath, readOnly: !!row.readOnly,
        pin: sha256(JSON.stringify([home.scenarioMapDigest, binding.localIdentity, binding.rootPath, row.git]))})
    }
    if (members.get(product.projects[0].entryId)?.root !== home.root) denied()
    return members
  }

  type Entry = typeof product.projects[number]
  async function scope(entry: Entry, members: Awaited<ReturnType<typeof bindings>>, write = false) {
    const bound = members.get(entry.entryId)
    if (!bound || !access || child && (rootRun() !== root || !root || root.controller.signal.aborted)) denied()
    await access(entry.projectId, write ? 'write' : 'read')
    const folders = [...(write ? [p.assistantId] : readers)].map(member => {
      checkSeat(member, write)
      const options = parseBotAssistantOptions(ctx.directoryRepo.find('botAssistantOptions', member))
      const folder = computeBotFolderScope(options, entry.projectId, bound.root)
      if (folder.mode === 'blocked' || folder.reason) denied()
      return folder.mode === 'selected' ? Object.keys(folder.directories).sort() : []
    })
    const permits = (file: string, descend = false) => canRead(file) && folders.every(dirs => !dirs.length ||
      dirs.some(dir => file === dir || file.startsWith(dir + '/') || descend && dir.startsWith(file + '/')))
    return { ...bound, permits, token: sha256(JSON.stringify([bound.pin, folders, bound.readOnly])) }
  }

  const canRead = (path: string) => !path.split('/').some(part => part.toLowerCase() === '.yss')
  const canWrite = (path: string) => canRead(path) && !!current && current.role === (profile === 'test' ? 'spec' : profile) &&
    (profile !== 'test' || path.startsWith('docs/test/'))
  const verifyWrite = async (path?: string) => {
    if (!current || !canWrite(path === undefined ? '' : normalizeRelativePath(path)) || p.accessMode === 'readOnly' || !access) denied()
    const target = await scope(current, await bindings(), true)
    if (target.readOnly || target.root !== p.checkoutSnapshot?.path || path && !target.permits(normalizeRelativePath(path))) denied()
  }
  const guard = { canRead, canWrite, verifyWrite, test: profile === 'test', tools: undefined, names: undefined, checkDelivery: undefined }
  if (!readable || !current) return guard
  const entries = new Map<string, {entry: Entry, token: string}>()
  const initialBindings = await bindings()
  for (const entry of product.projects) {
    try {
      const {token} = await scope(entry, initialBindings)
      entries.set(entry.entryId, {entry, token})
    } catch { /* Unavailable members must not appear in the tool or prompt. */ }
  }
  if (!entries.has(current.entryId)) return guard
  const used = new Set<string>()
  const recheck = async (name: string, verified?: Awaited<ReturnType<typeof bindings>>) => {
    const item = entries.get(name)
    if (!item) denied()
    const next = await scope(item.entry, verified ?? await bindings())
    if (next.token !== item.token) denied()
    return next
  }
  const checkDelivery = async () => {
    if (!used.size) return
    const live = await bindings()
    for (const name of used) await recheck(name, live)
  }
  const tools = {
    definitions: [{ name: 'channel_home', description: '只读核对频道 Home 成员、列文件、搜索或读取。project 必须使用完整工程名。路径相对该仓根。',
      inputSchema: { type: 'object', additionalProperties: false, required: ['action','project'], properties: {
        action: {type:'string', enum: ['select','list','search','read']}, project: {type:'string', enum:[...entries.keys()]},
        path: {type:'string'}, query: {type:'string'}, offset: {type:'integer', minimum:0},
      }} }],
    async invoke(_name: string, raw: Record<string,unknown>, signal = p.controller.signal) {
      try {
        const {action, project, path, query, offset = 0} = request.parse(raw)
        const member = entries.get(project)
        if (!member) denied()
        signal.throwIfAborted()
        const {root, permits} = await recheck(project)
        // Keep generated skill mirrors out of root inventories and searches.
        // A caller can still explicitly inspect an allowed skill directory.
        const descend = (file: string) => permits(file, true) &&
          ((path && path !== '.') || !file.startsWith('.'))
        const source = { project, role: member.entry.role, path: path ?? '.' }
        let result: unknown
        if (action === 'read') {
          const file = normalizeRelativePath(path)
          const sample = workspaceSampler(root, permits)(file)
          if (!sample) denied()
          const text = sample.text.slice(offset, offset + 12000)
          result = { text, next: offset + text.length < sample.text.length ? offset + text.length : null }
        } else if (action === 'list') {
          result = listAllowedFiles(root, path, permits, { mayDescend: descend, signal })
        } else if (action === 'search') {
          if (!query) denied()
          result = JSON.parse(await searchWorkspaceFiles(root, path, query, permits, descend, signal))
        } else result = { readOnly: true }
        await recheck(project)
        signal.throwIfAborted()
        used.add(project)
        return {text: JSON.stringify({source, result})}
      } catch {
        return { text: '请核对完整工程名、授权及仓内相对路径。仅支持 select、list、search 和 read。', isError: true, errorCode: 'channel_home_denied' }
      }
    },
  }
  return { ...guard, tools, checkDelivery, names: [...entries.values()].map(({entry}) => entry.entryId + '（' + entry.role + '）').join('、') }
}

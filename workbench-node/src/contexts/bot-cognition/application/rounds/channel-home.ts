import { z } from 'zod'
import { normalizeRelativePath } from '../../../../kernel/paths.js'
import { sha256, WorkbenchError } from '../../../../protocol.js'
import { listAllowedFiles, searchWorkspaceFiles, workspaceSampler } from '../../../agent-runtime/index.js'
import { memberUnassigned } from '../../domain/channel-member-skills.js'
import { computeBotFolderScope, parseBotAssistantOptions } from '../admin/admin-types-and-options.js'
import { asArray, asObject } from '../local-bot-prompt.js'
import { currentAccess } from '../task-access.js'
import { channelHomeFile, type ChannelFileHooks } from './channel-home-file.js'
import type { PageLedger } from '../../../agent-runtime/index.js'
import type { ExecuteRoundParams, RoundRuntimeContext } from './round-types.js'

const queryActions = ['select', 'list', 'search', 'read'] as const
const request = z.strictObject({
  action: z.enum([...queryActions, 'run', 'write', 'edit']),
  project: z.string().min(1).max(128),
  path: z.string().trim().min(1).max(4096).optional(),
  query: z.string().trim().min(1).max(256).regex(/^[^\r\n\0]+$/).optional(),
  offset: z.int().nonnegative().optional(),
  digest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  oldText: z.string().min(1).max(524288).optional(),
  newText: z.string().max(524288).optional(),
  content: z.string().max(524288).optional(),
  argv: z.array(z.string().min(1).max(1024).regex(/^[^\r\n\0]+$/)).min(1).max(64).optional(),
})
const registration = z.object({
  homeId: z.string(), preparationId: z.string(), profiles: z.record(z.string(), z.string()),
  projects: z.array(z.object({
    entryId: z.string(), projectId: z.string(), role: z.string(),
  })).min(1).max(256),
})
function denied(): never {
  throw new WorkbenchError('FORBIDDEN', '频道岗位、工程或 Home 授权已变化，请核对本机绑定和接收范围。', 403)
}

export async function channelHome(ctx: RoundRuntimeContext, p: ExecuteRoundParams, verify: () => void, files?: ChannelFileHooks) {
  const child = p.delegation?.sourceChannel
  const id = child || p.channelId
  if (!id || !p.checkoutSnapshot || p.channelMaterials) return
  const owner = child ? p.delegation!.rootConversationId : p.convId
  const catalog = () => ctx.directoryRepo.find('botCatalog', 'main')
  const channel = () => asArray(catalog()?.channels).find(c => c.id === id && !c.archived)
  const initial = channel()?.scenarioHome
  const scenario = initial ? registration.parse(initial) : undefined
  const main = scenario?.projects[0].projectId ?? String(asObject(ctx.directoryRepo.find('botConversation', owner)?.checkout).projectId ?? '')
  const assigned = String(p.checkoutSnapshot.projectId)
  const rootRun = () => child ? ctx.activeJobs.get(p.delegation!.rootJobId) : undefined
  const root = rootRun()
  const access = child ? root?.channelAccess : p.projectAccess
  const readers = new Set([p.assistantId, ...(p.channelReaders ?? [])])
  if (root?.assistantId) readers.add(root.assistantId)

  // No persisted token, schedule, retry, native child or prompt can supply
  // live channel authority. Board dispatches additionally carry a project cap.
  const readable = !!access && !!(child ? root && root.conversationId === owner : p.channelReaders?.length) &&
    !p.fromQueuedNote && !p.fromExternalRequest && !p.automatedMatter && !p.matterId &&
    !p.playbookAutomatic && !p.receivingSummary && !p.matterExpert && !p.folderScope?.reason && p.folderScope?.mode !== 'blocked'
  if (!scenario && (!readable || !main)) return
  const board = p.boardProjects && new Set(p.boardProjects)
  const direct = !child && !p.channelCall && !p.limitToPreview && p.channelTarget?.assigned &&
    p.taskAccess.conversationId === owner && readers.size === 1
  const commands = board && direct ? p.boardCommands : undefined
  const profile = () => asObject(asArray(catalog()?.assistants).find(a => a.id === p.assistantId)?.settings).profile
  const role = profile()
  const mayEdit = direct && files && p.accessMode === 'fullAccess' && !p.channelTarget?.intent.readOnly &&
    !p.channelTarget?.intent.only && !p.unknownReceipt && role !== 'test' && !!ctx.projectWriteClaimAcquirer
  const governance = ctx.specGovernance
  const resolve = async () => {
    if (!governance) return
    const home = await governance.channelHomeBindings(main, scenario?.homeId)
    if (home) {
      if (!scenario) return home
      // Existing setup registrations are pins, not a source of extra authority.
      const projects = home.projects.flatMap(entry => {
        const saved = scenario.projects.find(s => s.entryId === entry.entryId && s.projectId === entry.projectId)
        return saved ? [{ ...entry, role: saved.role }] : []
      })
      if (!projects.some(b => b.projectId === main && b.root === home.root)) denied()
      return { ...home, projects }
    }
    if (scenario) denied()
    if (!board) return
    if (board.size !== 1 || !board.has(main) || assigned !== main) denied()
    const project = ctx.workbench.project(main)
    const root = String(project.rootPath)
    if (!project.active || (project.disposition ?? 'registered') !== 'registered' || root !== p.checkoutSnapshot?.path) denied()
    let readOnly = false
    try { governance.assertProjectPreparation(root, main) } catch { readOnly = true }
    const pin = sha256(JSON.stringify([main, root, project.updatedAt, readOnly]))
    return { id: '', revision: pin, root, projects: [{
      entryId: 'main', projectId: main, role: '主工程', root, pin, readOnly,
    }] }
  }
  const home = await resolve().catch(error => {
    if (scenario || board) throw error
    // An unavailable map must not break ordinary conversation on a bound checkout.
    return undefined
  })
  if (!home) {
    if (board || scenario) denied()
    return
  }
  const current = home.projects.find(e => e.projectId === assigned)
  const seats = new Map([...readers].map(member => [member, ctx.matters?.projectFor(member, main, owner)]))
  function checkSeat(member: string) {
    verify()
    const live = channel()
    const settings = asObject(live?.settings)
    const conv = ctx.directoryRepo.find('botConversation', owner)
    const assistant = asArray(catalog()?.assistants).find(a => a.id === member && !a.archived)
    const projectId = ctx.matters?.projectFor(member, main, owner)
    const project = home?.projects.find(e => e.projectId === projectId)
    const pinnedRole = scenario?.profiles[member]
    if (!live || JSON.stringify(live.scenarioHome) !== JSON.stringify(initial) || conv?.ownerId !== id ||
        conv.archived || asObject(conv.checkout).projectId !== main || !assistant || !project ||
        projectId !== seats.get(member) || profile() !== role ||
        scenario && (asObject(assistant.settings).profile !== pinnedRole || pinnedRole === 'test' && project.role !== 'spec') ||
        !Array.isArray(settings.memberIds) || !settings.memberIds.includes(member) || memberUnassigned(settings, member) ||
        member === p.assistantId && assigned !== project.projectId ||
        p.controller.signal.aborted || ctx.contextSync?.isConversationInvalidated(owner) || ctx.isClosing()) denied()
  }
  const bindings = async () => {
    const live = await resolve()
    if (!live || live.id !== home.id || live.revision !== home.revision) denied()
    return live
  }
  type Entry = typeof home.projects[number]
  const canRead = (path: string) => !path.split('/').some(part => part.toLowerCase() === '.yss')
  async function scope(entry: Entry, live: Awaited<ReturnType<typeof bindings>>, write = false) {
    const bound = live.projects.find(b => b.entryId === entry.entryId && b.projectId === entry.projectId)
    if (!bound || bound.pin !== entry.pin || !access || board && !board.has(entry.projectId) ||
        child && (rootRun() !== root || !root || root.controller.signal.aborted)) denied()
    await access(entry.projectId, write ? 'write' : 'read')
    const checkout = await ctx.admin.checkout(entry.projectId)
    if (checkout.path !== bound.root || !checkout.identity ||
        entry.projectId === assigned && checkout.identity !== p.checkoutSnapshot?.identity) denied()
    const folders = [...(write ? [p.assistantId] : readers)].map(member => {
      checkSeat(member)
      const options = parseBotAssistantOptions(ctx.directoryRepo.find('botAssistantOptions', member))
      const folder = computeBotFolderScope(options, entry.projectId, bound.root)
      if (folder.mode === 'blocked' || folder.reason) denied()
      return folder.mode === 'selected' ? Object.keys(folder.directories).sort() : []
    })
    const permits = (file: string, descend = false) => canRead(file) && folders.every(dirs => !dirs.length ||
      dirs.some(dir => file === dir || file.startsWith(dir + '/') || descend && dir.startsWith(file + '/')))
    const runnable = !!commands && !bound.readOnly && folders.every(dirs => !dirs.length)
    const writable = !!mayEdit && !bound.readOnly && entry.projectId !== assigned &&
      currentAccess(ctx.directoryRepo, p.taskAccess) === 'fullAccess'
    return { ...bound, permits, runnable, writable, token: sha256(JSON.stringify([bound.pin, folders, checkout.identity])) }
  }

  const test = scenario?.profiles[p.assistantId] === 'test'
  const canWrite = (path: string) => canRead(path) && !!current && !current.readOnly &&
    (!test || current.role === 'spec' && path.startsWith('docs/test/'))
  const verifyWrite = async (path?: string) => {
    if (!current || !canWrite(path === undefined ? '' : normalizeRelativePath(path)) || p.accessMode === 'readOnly' || !access) denied()
    const target = await scope(current, await bindings(), true)
    if (target.readOnly || target.root !== p.checkoutSnapshot?.path || path && !target.permits(normalizeRelativePath(path))) denied()
  }
  const guard = { canRead, canWrite, verifyWrite, test, tools: undefined, names: undefined, checkDelivery: undefined, canRun: false, canEdit: false }
  if (!readable || !current) return guard
  const entries = new Map<string, {entry: Entry, token: string, runnable: boolean, writable: boolean, pages: PageLedger}>()
  for (const entry of home.projects) {
    if (!/^[\p{L}\p{N}._ -]{1,128}$/u.test(entry.entryId) || ['.', '..'].includes(entry.entryId)) continue
    try {
      const {token, runnable, writable} = await scope(entry, home)
      let editable = writable
      if (editable) {
        try { await access!(entry.projectId, 'write') } catch { editable = false }
      }
      entries.set(entry.entryId, {entry, token, runnable, writable: editable, pages: new Map()})
    } catch { /* Unavailable members must not appear in the tool or prompt. */ }
  }
  if (!entries.has(current.entryId)) {
    if (board) denied()
    return guard
  }
  const used = new Set<string>()
  const recheck = async (name: string, verified?: Awaited<ReturnType<typeof bindings>>, write = false) => {
    const item = entries.get(name)
    if (!item) denied()
    const next = await scope(item.entry, verified ?? await bindings(), write)
    if (next.token !== item.token || write && (!item.writable || !next.writable)) denied()
    return next
  }
  const checkDelivery = async () => {
    if (!used.size) return
    const live = await bindings()
    for (const name of used) await recheck(name, live)
  }
  const canRun = [...entries.values()].some(item => item.runnable)
  const canEdit = [...entries.values()].some(item => item.writable)
  const verifyCommand = async (name:string) => {
    if (!ctx.activeJobs.has(p.jobId) || currentAccess(ctx.directoryRepo,p.taskAccess)!==p.taskAccess.permission ||
        ctx.activeJobs.get(p.jobId)?.restrictions?.some(rule=>rule.readOnly)) denied()
    const bound=await recheck(name)
    if (!bound.runnable) denied()
    return bound
  }
  // Only the live, explicitly dispatched reviewer gets this callback. Keep
  // controls and folder limits identical to a subsequent channel_home run.
  const measured:string[]=[]
  const hints:string[]=[]
  if (canRun && commands && !canEdit && ctx.activeJobs.has(p.jobId) &&
      !ctx.activeJobs.get(p.jobId)?.restrictions?.some(rule=>rule.readOnly)) {
    const runnable=[...entries].filter(([,member])=>member.runnable)
    // A browser-independent script can yield a first observation while the
    // longer build is pending. Keep original order if the cap could hide it.
    const passes=runnable.length<=3 ? ['scripts','build'] as const : ['all'] as const
    for (const prepare of passes) for (const [name] of runnable) {
      if (measured.length>=4) break
      const {root,projectId}=await verifyCommand(name)
      const result=await commands({project:projectId,root,argv:[],prepare,
        signal:p.controller.signal,sandboxMode:p.sandboxMode,verifyScope:async()=>{await verifyCommand(name)}})
      if (!result) continue
      await verifyCommand(name)
      used.add(name)
      for (const summary of JSON.parse(result))
        (summary.historyHint ? hints : measured).push(JSON.stringify({project:name,...summary}))
    }
    measured.push(...hints.slice(0,4))
  }
  const actions = [...queryActions, ...(canRun ? ['run'] : []), ...(canEdit ? ['edit', 'write'] : [])]
  const tools = {
    definitions: [{ name: 'channel_home', description: '按工程标识查阅频道工程。路径相对该仓根。' +
      (canEdit ? '编辑已有文件前先 read，续读带回 offset 和 digest。edit 传唯一 oldText 及 newText，write 传 content。' : '') +
      (canRun ? 'run 使用 argv:["discover"] 查询本仓验证命令，再原样传入返回的 argv，取得结果及证据编号。' : ''),
      inputSchema: { type: 'object', additionalProperties: false, required: ['action','project'], properties: {
        action: {type:'string', enum: actions}, project: {type:'string', enum:[...entries.keys()]},
        path: {type:'string'}, query: {type:'string'}, offset: {type:'integer', minimum:0},
        ...(canEdit ? {digest:{type:'string'}, oldText:{type:'string'}, newText:{type:'string'}, content:{type:'string'}} : {}),
        ...(canRun ? {argv: {type:'array', items:{type:'string'}, minItems:1, maxItems:64}} : {}),
      }} }],
    async invoke(_name: string, raw: Record<string,unknown>, signal = p.controller.signal) {
      try {
        const {action, project, path, query, offset = 0, argv, ...fields} = request.parse(raw)
        const member = entries.get(project)
        const writing = action === 'edit' || action === 'write'
        if (!member || writing && !member.writable || action !== 'run' && argv ||
            path && path !== '.' && !canRead(normalizeRelativePath(path))) denied()
        signal.throwIfAborted()
        const bound = await recheck(project, undefined, writing)
        const {root, permits, runnable, projectId} = bound
        const descend = (file: string) => permits(file, true) &&
          ((path && path !== '.') || !file.startsWith('.'))
        const source = { project, path: path ?? '.' }
        let result: unknown
        if (action === 'run') {
          if (!commands || !runnable || !argv || path || query || raw.offset !== undefined) denied()
          await verifyCommand(project)
          result = await commands({ project: projectId, root, argv, sandboxMode: p.sandboxMode,
            verifyScope:async()=>{await verifyCommand(project)},
            signal: AbortSignal.any([signal, p.controller.signal]) })
          // The board returns JSON already. Avoid double-encoding large test lists.
          if (typeof result==='string') {
            try { result=JSON.parse(result) } catch { /* Plain diagnostic. */ }
          }
        } else if (writing || action === 'read' && member.writable) {
          if (!files || !path || !permits(normalizeRelativePath(path))) denied()
          const response = await channelHomeFile(ctx, files, bound, member.pages, action, {
            path, ...fields, ...(raw.offset === undefined ? {} : {offset}),
          }, async write => {
            if (write) await ctx.getDelegation()?.boardRuns.assertWrite(p.jobId, undefined, false, path)
            await recheck(project, undefined, write)
          }, AbortSignal.any([signal, p.controller.signal]))
          await recheck(project)
          signal.throwIfAborted()
          used.add(project)
          return response
        } else if (action === 'read') {
          const file = normalizeRelativePath(path)
          const sample = workspaceSampler(root, permits)(file)
          if (!sample) denied()
          const text = sample.text.slice(offset, offset + (commands ? 4600 : 12000))
          result = { text, next: offset + text.length < sample.text.length ? offset + text.length : null }
        } else if (action === 'list') {
          const list = listAllowedFiles(root, path, permits, { mayDescend: descend, signal })
          if (!commands) result=list
          else {
            let end=offset, size=0
            while (end<list.files.length) {
              const length=JSON.stringify(JSON.stringify(list.files[end])).length+1
              if (end>offset && size+length>4800) break
              size+=length
              end++
            }
            result={...list,files:list.files.slice(offset,end),truncated:list.truncated || end<list.files.length,
              next:end<list.files.length?end:null}
          }
        } else if (action === 'search') {
          if (!query) denied()
          result = JSON.parse(await searchWorkspaceFiles(root, path, query, permits, descend, signal,
            undefined, commands ? n=>Math.min(4800,n) : undefined))
        } else result = { readOnly: !member.writable, runnable }
        await recheck(project)
        signal.throwIfAborted()
        used.add(project)
        return {text: JSON.stringify({source, result})}
      } catch (error) {
        if (commands && error instanceof WorkbenchError) {
          if (error.code==='CONFLICT' && error.message==='测试期间工程内容有变化，本轮观察已失效。')
            return {text:'受测内容变化，本轮观察已失效。请停止测试并报告未验证。',isError:true,errorCode:'home_source_changed'}
          if (error.code==='CONFLICT' && ['仅允许执行该仓发现的测试命令。','本条已达本轮测试次数上限。'].includes(error.message))
            return {text:error.message,isError:true,errorCode:'home_test_rejected'}
          if (error.code==='NOT_FOUND')
            return {text:'未找到可用的仓内路径。请从工程根目录逐层 list。',isError:true,errorCode:'home_path_unavailable'}
        }
        return { text: '请核对工程标识、授权及仓内相对路径。支持 ' + actions.join('、') + '。', isError: true, errorCode: 'channel_home_denied' }
      }
    },
  }
  const names = [...entries.values()].map(({entry, writable}) =>
    entry.entryId + (writable ? '（可编辑）' : entry.projectId === assigned ? '（当前工程）' : '')).join('、')
  return { ...guard, tools, checkDelivery, canRun, canEdit, names, measured }
}

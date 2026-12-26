import { channelPermission, conversationPermission } from '../../../../protocol/contracts/bot-access.js'
import { join } from 'node:path'
import { z } from 'zod'
import { terminalJobStatus } from '../../../../kernel/storage/history.js'
import { opaqueId, sha256, WorkbenchError } from '../../../../protocol.js'
import { newId, type ModelRow } from '../../../../store.js'
import { explicitSpecDirectory, projectRoles, standardInitialization, type InitializationView } from '../../../../protocol/contracts/bot-initialization.js'
import { checkChannelChild, inspectChannelProject } from '../../../execution-sandbox/index.js'
import { asObject } from '../local-bot-prompt.js'
import { asArray, BOT_CONVERSATION_KIND, BOT_OPTIONS_KIND, computeBotFolderScope, loadBotCatalog, parseOptions, type LocalBotsAdminContext } from './admin-types-and-options.js'
import type { AssistantConfigService } from './assistant-config-service.js'
import type { ConversationMutationService } from './conversation-mutation-service.js'
import { directoryPin, prepareSpecDirectories, rejectHome, specDirectories } from './channel-home-files.js'
import { checkPath, planTarget, problem, snapshot, verifyTarget, type Target } from './channel-initialization-targets.js'
import type { Access, Services } from './project-operations.js'

const key = { conversationId: opaqueId, intakeId: opaqueId, revision: z.int().nonnegative() }
const choice = z.strictObject({ role: z.enum(projectRoles), directory: z.string().trim().max(100) })
const input = z.strictObject({
  targets: z.array(choice).min(1).max(3), backend: z.enum(['ddd7', 'ddd', 'mvc']),
  basePackage: z.string().trim().max(150), groupId: z.string().trim().max(150),
})
const command = z.discriminatedUnion('action', [
  z.strictObject({ ...key, action: z.literal('latest') }),
  z.strictObject({ ...key, action: z.literal('preview'), input, previous: opaqueId.optional() }),
  z.strictObject({ ...key, action: z.literal('submit'), input, direct: z.string().length(64) }),
  z.strictObject({ ...key, action: z.literal('confirm'), id: opaqueId, attach: z.boolean() }),
  z.strictObject({ ...key, action: z.enum(['advance', 'stop']), id: opaqueId }),
])
type Command = z.infer<typeof command>
type Task = Omit<InitializationView, 'rows'> & {
  rows: Target[]
  scope: string
  git: string
  stopped?: boolean
}
function view(task: Task): InitializationView {
  const { id, root, status, input, rows } = task
  return { id, root, status, input, rows: rows.map(({ previewId, receipt, before, bundle, pin, ...row }) => row) }
}
const changed = () => rejectHome('原消息、工程或操作已变化。请核对当前进度，旧确认不会重复执行。')

// One intake owns one plan, even across browser windows. The client can submit
// names only during preview. Every later write uses the server's frozen target.
export class ChannelInitialization {
  private readonly busy = new Set<string>()
  constructor(private ctx: LocalBotsAdminContext, private config: AssistantConfigService,
    private conversations: ConversationMutationService) {}

  private current(cmd: Command) {
    const repo = this.ctx.directoryRepo
    const catalog = loadBotCatalog(repo, true)
    const conv = repo.findForWrite(BOT_CONVERSATION_KIND, cmd.conversationId)
    const channel = catalog.channels.find(c => c.id === conv?.ownerId)
    if (!conv || !channel || channel.archived || conv.archived || channel.currentId !== conv.id ||
        asObject(conv.contextSession).invalidatedNeedsFresh) return changed()
    const state = repo.findForWrite('botChannelIntake', cmd.conversationId)
    const items = asArray(state?.items)
    const item = items.find(i => i.id === cmd.intakeId && i.revision === cmd.revision && i.kind === 'scaffold' &&
      (i.contextStart ?? '') === (conv.contextStart ?? ''))
    if (!item) return changed()
    const draft = asObject(item.draft)
    const selection = standardInitialization(String(draft.text))
    const settings = asObject(channel.settings)
    const checkout = asObject(conv.checkout)
    const projectId = String(checkout.projectId ?? '')
    const project = this.ctx.workbench.catalog().projects.find(p => p.id === projectId)
    const root = String(project?.rootPath ?? '')
    if (!selection || (!asObject(settings.routing).enabled && !draft.continuation) || draft.newMatter || draft.replyMatterId ||
        draft.needsRecipient || draft.reference || [draft.images, draft.composerReferences, draft.expectedDelivery]
          .some(list => Array.isArray(list) && list.length)) rejectHome('请在频道中单独提交标准工程初始化，保留其他材料和事项。')
    if (!projectId || !project?.active || (project.disposition ?? 'registered') !== 'registered' ||
        !root || checkout.path !== root || conv.unavailableProject) rejectHome('请先选择或恢复频道当前登记工程。')
    const recipients = Array.isArray(draft.recipientIds) ? draft.recipientIds : []
    if (recipients.length > 1 || recipients.some(id =>
      !Array.isArray(settings.memberIds) || !settings.memberIds.includes(id) ||
      !catalog.assistants.some(a => a.id === id && !a.archived) ||
      (asObject(settings.memberProjects)[id] ?? projectId) !== projectId ||
      Array.isArray(settings.unassignedMemberIds) && settings.unassignedMemberIds.includes(id)))
      rejectHome('点名成员不可用或工程范围不同，请核对后再办理。')
    const options = recipients.map(id => parseOptions(repo.findForWrite(BOT_OPTIONS_KIND, id)))
    const folders = options.map(option => computeBotFolderScope(option, projectId, root))
    const scope = sha256(JSON.stringify([channel.id, conv.contextStart, checkout, conv.permission, channelPermission(settings),
      settings.instruction, folders, item.id, item.revision, draft, projectId, root]))
    const task = item.initialization as Task | undefined
    const writable = (targets: InitializationView['input']['targets']) => {
      if (options.some(option => settings.memberProjectDefault !== 'channel' && !asObject(settings.memberProjects)[recipients[0]] &&
          option.projectBinding.enabled && option.projectBinding.projectId && option.projectBinding.projectId !== projectId))
        rejectHome('点名成员绑定了其他工程，请核对目标。')
      if (folders.some(folder => folder.reason || folder.mode === 'blocked' ||
          folder.mode === 'selected' && targets.some(t => !Object.hasOwn(folder.directories, t.directory))))
        rejectHome('目标超出点名成员的目录范围，请核对工程和允许目录。')
      if (conversationPermission(conv.permission, channelPermission(settings)) === 'readOnly')
        rejectHome('频道或当前话题已设为只读，请先核对工程写入权限。')
      this.conversations.assertEditableConversation(conv, catalog, cmd.conversationId)
    }
    return { state, items, item, selection, task, scope, projectId, root, checkout, writable,
      direct: conversationPermission(conv.permission, channelPermission(settings)) === 'fullAccess' && !recipients.length && explicitSpecDirectory(String(draft.text)) }
  }

  private async identity(projectId: string, root: string, stored: ModelRow) {
    const current = await this.config.checkout(projectId)
    if (!directoryPin(root) || current.path !== root || current.identity !== stored.identity)
      rejectHome('登记工程、分支、提交或索引已变化，请重新核对当前工程。')
    return (await inspectChannelProject(root)).digest
  }

  async command(body: unknown, services: Services, access: Access, signal: AbortSignal) {
    const cmd = command.parse(body)
    const { task, projectId, root, scope, selection, checkout, writable, direct } = this.current(cmd)
    await access(projectId, 'read')
    const unresolved = (row: Target) => {
      if (!task || row.done || !row.jobId) return false
      const job = this.ctx.store.jobByRequest(task.id + '.' + row.role)
      return !job || job.id !== row.jobId || job.status === 'recoveryRequired' || job.status === 'interrupted'
    }
    if (cmd.action === 'latest') {
      const summary = task && view(task)
      if (summary?.status === 'blocked')
        for (const row of summary.rows) row.receiptUnknown = unresolved(row)
      return { root, task: summary }
    }
    if (this.busy.has(cmd.intakeId)) throw new WorkbenchError('LOCKED', '正在核对原请求，请稍后刷新进度。', 409)
    this.busy.add(cmd.intakeId)
    try {
      const version = JSON.stringify(task)
      const guard = (write = true) => {
        services.active()
        const current = this.current(cmd)
        if (current.scope !== scope || JSON.stringify(current.task) !== version) return changed()
        if (write) current.writable('input' in cmd ? cmd.input.targets : task?.input.targets ?? [])
        return current
      }
      const save = (next: Task) => {
        const current = guard(false)
        if (task?.status === 'blocked' && task.id !== next.id) {
          current.item.history = [...asArray(current.item.history), {
            id: task.id, revision: cmd.revision, createdAt: new Date().toISOString(), reason: '上次初始化',
            text: task.rows.map(r => [r.directory, r.done ? '已核验' : r.issue || '未完成', r.jobId].filter(Boolean).join(' · ')).join('\n'),
          }]
        }
        current.item.initialization = next
        this.ctx.directoryRepo.saveIntakes(cmd.conversationId, current.items, current.state)
        return { root, task: view(next) }
      }
      if (cmd.action === 'preview' || cmd.action === 'submit') {
        if ((cmd.action === 'preview' ? cmd.previous : undefined) !== task?.id || task?.status === 'running' || task?.status === 'completed') return changed()
        const { targets } = cmd.input
        if (new Set(targets.map(t => t.role)).size !== targets.length ||
            new Set(targets.map(t => t.directory.normalize('NFKC').toLowerCase())).size !== targets.length ||
            targets.some(t => !selection.candidates.includes(t.role))) rejectHome('请核对所选类型，目标目录不能重合。')
        writable(targets)
        await access(projectId, 'write')
        const git = await this.identity(projectId, root, checkout)
        const rows: Target[] = []
        for (const target of targets) {
          guard()
          rows.push(await planTarget(root, this.ctx.store.directory, target, cmd.input, services, signal))
        }
        guard()
        signal.throwIfAborted()
        // A preview must not replace an uncertain job with a fresh request id.
        // Reuse is safe only after verifying the actual output at the same location.
        for (const old of task?.rows.filter(unresolved) ?? []) {
          const checked = rows.find(r => r.role === old.role && r.directory === old.directory)
          if (task?.root !== root || !checked || checked.issue || (!checked.done && checked.operation !== 'directories'))
            rejectHome('原作业结果仍待核对，请查看原目录和执行回执。未重新初始化。')
        }
        const admitted = cmd.action === 'submit' && !task && !!cmd.direct && cmd.direct === checkout.identity && direct && rows.length === 1 &&
          rows[0]?.role === 'spec' && rows[0].directory === direct && rows[0].operation === 'init' && !rows[0].issue
        return save({ id: newId(), status: rows.every(r => r.done) ? 'completed' : admitted ? 'running' : 'preview',
          root, scope, git, input: cmd.input, rows })
      }
      if (!task || task.id !== cmd.id) return changed()
      if (task.status === 'completed' || task.status === 'blocked' ||
          cmd.action === 'confirm' && task.status === 'running') return { root, task: view(task) }
      if (cmd.action === 'confirm') {
        if (task.status !== 'preview' || task.scope !== scope || !task.rows.some(r => !r.done && !r.issue))
          return changed()
        if (task.rows.some(r => !r.issue && r.operation === 'attach') && !cmd.attach)
          rejectHome('请先查看差异并单独同意接入已有目录。')
        await access(projectId, 'write')
        if (await this.identity(projectId, root, checkout) !== task.git) return changed()
        // Recheck retained outputs without mutating the stored preview.
        for (const existing of task.rows.filter(r => r.done)) {
          const path = checkPath(root, existing.directory, this.ctx.store.directory)
          if (snapshot(path, existing.role === 'spec') !== existing.before)
            rejectHome(existing.directory + ' 的复用依据已变化，请重新核对差异。')
          await verifyTarget(path, { ...existing }, services, signal)
        }
        guard()
        return save({ ...task, status: 'running' })
      }
      if (task.status !== 'running') return changed()
      const row = task.rows.find(r => !r.done && !r.issue)
      if (!row) return save({ ...task, status: task.rows.every(r => r.done) ? 'completed' : 'blocked' })
      const requestId = task.id + '.' + row.role
      const job = this.ctx.store.jobByRequest(requestId)
      if (job && (job.kind !== 'engineering' || job.engineeringPreviewId !== row.previewId)) return changed()
      if (cmd.action === 'stop') {
        task.stopped = true
        if (job && !terminalJobStatus(String(job.status))) services.engineering.cancel(String(job.id))
      }
      if (job && !terminalJobStatus(String(job.status)))
        return task.stopped || !row.jobId ? save({ ...task, rows: task.rows.map(r => r === row ? { ...r, jobId: String(job.id) } : r) })
          : { root, task: view(task) }
      try {
        delete row.waiting
        if (task.stopped) rejectHome('已停止后续操作，请重新核对已写入内容。')
        if (job && job.status !== 'completed') rejectHome(String(asObject(job.error).message ?? '工程维护未完成，请核对作业回执。'))
        if (!job && row.jobId) rejectHome('原作业结果未知，未重复执行。请先查明原回执。')
        if (task.scope !== scope) return changed()
        const authorize = async () => {
          await access(projectId, 'write')
          guard()
          if (await this.identity(projectId, root, checkout) !== task.git) return changed()
          await checkChannelChild(join(root, row.directory))
          guard()
          return checkPath(root, row.directory, this.ctx.store.directory)
        }
        const path = await authorize()
        const spec = row.role === 'spec'
        if (!job && row.previewId) {
          const admit = () => {
            guard()
            checkPath(root, row.directory, this.ctx.store.directory)
            if (snapshot(path, spec) !== row.before) rejectHome(row.directory + ' 的内容或身份已变化，请重新预览。')
          }
          admit()
          const started = await services.engineering.start({ previewId: row.previewId, requestId }, signal, admit, 'preparation')
          row.jobId = String(started.id)
        } else {
          const release = await services.claim(root)
          try {
            await authorize()
            if ((row.pin && directoryPin(path) !== row.pin) || (!job && snapshot(path, spec) !== row.before))
              rejectHome(row.directory + ' 的目录身份或内容已变化，请重新核对。')
            const pin = directoryPin(path)
            await verifyTarget(path, row, services, signal)
            await authorize()
            if (directoryPin(path) !== pin) return changed()
            if (spec) {
              prepareSpecDirectories(path, row.directories)
              if (specDirectories(path).length) rejectHome('项目已安装，规格目录尚未补齐。')
              row.detail += ' · docs/spec/、prototypes/ 已核验'
            }
            row.done = true
          } finally { release() }
        }
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof WorkbenchError && error.code === 'LOCKED') {
          row.waiting = true
          return JSON.stringify(task) === version ? { root, task: view(task) } : save(task)
        }
        row.issue = problem(error)
        if (job && !row.jobId) row.jobId = String(job.id)
        row.receiptUnknown = unresolved(row)
        if (row.receiptUnknown || task.scope !== scope || task.stopped || error instanceof WorkbenchError && error.status === 403) task.status = 'blocked'
      }
      if (task.rows.every(r => r.done || r.issue)) task.status = task.rows.every(r => r.done) ? 'completed' : 'blocked'
      return save(task)
    } finally { this.busy.delete(cmd.intakeId) }
  }
}

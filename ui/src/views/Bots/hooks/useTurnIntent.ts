import { computed, nextTick, shallowRef, watch, type Ref } from 'vue'
import { offeredTargets, fileOutcome, readOnlyInquiry, requestsFileChange, shortReply, targetPaths, type BotTurnPolicy } from '@yss/protocol/contracts/bot-turn-outcome.js'
import { topicPreviewOnly } from '@yss/protocol/contracts/bot-matter-control.js'
import type { BotPermission, BotRound } from '@/services/workbench-bots'
import type { useBots } from './useBots'

interface Choice { id: string; at: string; path: string; assistant: string; project: string; failed: boolean }
type Panel = { kind: 'choose'; choices: Choice[] } | { kind: 'merge'; choice: Choice; text: string } |
  { kind: 'blocked'; reason: string; round?: string }

export function useTurnIntent(state: ReturnType<typeof useBots>, permission: () => BotPermission,
  readOnlyReason: Ref<string>, focus: () => void, jump: (id: string) => Promise<void>) {
  const { editor, view, selectedRecipients, channelOwner, channelRoster, effectiveChannelProject, intent, recipient, active } = state
  const panel = shallowRef<Panel>()
  const draft = computed(() => editor.value?.text.trim() ?? '')
  const brief = computed(() => shortReply(draft.value) && !editor.value?.intakeId && !active.value)
  const preview = computed(() => editor.value?.previewOnly || topicPreviewOnly(draft.value))
  const question = computed(() => readOnlyInquiry(draft.value))
  const writing = computed(() => !preview.value && !brief.value && (editor.value?.prepared || requestsFileChange(draft.value)))
  const project = computed(() => channelOwner.value ? effectiveChannelProject.value : view.value?.conversation.checkout?.projectId)
  const projectName = computed(() => state.catalog.value?.projects.find(p => p.id === project.value)?.name ?? '仅本次材料')
  const effective = computed(() => readOnlyReason.value ? 'readOnly' : permission())
  const candidates = computed(() => {
    const result: Choice[] = []
    const seen = new Set<string>()
    for (const job of [...view.value?.rounds ?? []].reverse()) {
      const { bot } = job
      const scope = bot.checkout
      if (!scope || bot.contextStart !== view.value?.conversation.contextStart || bot.delegation || bot.consultation || bot.matterId || bot.verificationSource) continue
      const prefix = scope.projectId + '\n'
      const files = bot.fileOutcome ?? (job.status === 'completed' && bot.accessMode === 'readOnly' && !bot.edit
        ? fileOutcome([], [], [], offeredTargets(bot.prompt, job.replyExcerpt ?? '')) : undefined)
      if (!files) {
        if (bot.edit) targetPaths(bot.prompt).forEach(path => seen.add(prefix + path))
        continue
      }
      for (const path of [...files.written, ...files.identical, ...files.uncertain]) seen.add(prefix + path)
      const cap = channelRoster.capabilities.find(m => m.assistantId === bot.assistantId)
      const assignment = channelOwner.value ? cap?.projectId : project.value
      const checkout = view.value?.conversation.checkout
      const stale = assignment !== scope.projectId || cap?.blocked ||
        (checkout?.projectId === scope.projectId && (checkout.branch !== scope.branch || checkout.head !== scope.head ||
          checkout.identity && scope.identity && checkout.identity !== scope.identity))
      for (const path of [...files.failed, ...files.pending]) {
        if (seen.has(prefix + path)) continue
        seen.add(prefix + path)
        if (stale || view.value?.continuationHeads?.[job.id] || job.status === 'recoveryRequired' ||
            !targetPaths(' ' + path).includes(path) || (files.written.length && !files.failed.includes(path))) continue
        result.push({ id: job.id, at: job.updatedAt, path, assistant: bot.assistantId, project: scope.name, failed: files.failed.includes(path) })
      }
    }
    return result
  })
  const linked = computed(() => candidates.value.filter(item =>
    (!selectedRecipients.value.length || selectedRecipients.value.length === 1 && item.assistant === selectedRecipients.value[0]) &&
    (!editor.value?.reference || editor.value.reference.roundId === item.id) &&
    (!state.channelProject.value || view.value?.rounds.find(job => job.id === item.id)?.bot.checkout?.projectId === project.value)))
  const choices = computed(() => brief.value && !editor.value?.detached ? linked.value : [])
  const isCurrent = (choice: Choice) => candidates.value.some(c => c.id === choice.id && c.at === choice.at && c.path === choice.path)
  const locks = computed(() => {
    const paths = targetPaths(draft.value)
    return view.value?.rounds.find(job => job.bot.checkout?.projectId === project.value &&
      (job.bot.fileOutcome?.uncertain.some(path => !paths.length || paths.includes(path)) ||
      job.status === 'recoveryRequired' && job.bot.edit))
  })
  const blocked = computed(() => {
    if (!writing.value || active.value || state.infoQuery.value) return ''
    const paths = targetPaths(draft.value)
    const source = editor.value?.prepared
    if (locks.value) return '原操作的写入结果待核对，请先查看原轮。'
    if (source && (!candidates.value.some(c => c.id === source.id && c.at === source.at && c.path === source.path &&
      c.assistant === recipient.value?.id && original(c)?.checkout?.projectId === project.value) ||
      paths.length !== 1 || paths[0] !== source.path))
      return '原接手人、目标或版本已变化，请重新准备。'
    if (channelOwner.value && intent.value.mode === 'coordinate' && !source && !channelOwner.value.settings.channelReadOnly &&
      (intent.value.candidatesOnly || !intent.value.readOnly)) return ''
    if (/^(?:请|帮我)?(?:写入|落盘|写回|修改|保存|执行)(?:文件|工程)?[。！!]*$/.test(draft.value)) return '缺少明确的写入目标，请补充文件或任务。'
    if (effective.value === 'readOnly') return (readOnlyReason.value || '当前工程权限只读或尚未核实') + '，本次不能写入。'
    return ''
  })
  const summary = computed(() => {
    if (preview.value) return '仅预览 · 不写入'
    if (brief.value) return choices.value.length ? '仅准备 · ' + (choices.value.length === 1 ? choices.value[0]!.path : '选择待写入目标')
      : editor.value?.detached ? '新问题 · 只读答复' : '未关联有效目标 · 只读澄清'
    if (blocked.value) return '无法执行 · ' + blocked.value
    if (channelOwner.value && intent.value.mode === 'coordinate') return state.dispatchRoute.value?.access
    if (question.value || readOnlyReason.value || effective.value === 'readOnly') return '只读答复'
    if (effective.value === 'requestEdit') return '写入前需确认'
    return '本次可编辑'
  })
  const describe = (choice: Choice) => state.memberName(choice.assistant) + ' · ' + choice.project + ' · ' + choice.path
  const original = (choice: Choice) => view.value?.rounds.find(job => job.id === choice.id)?.bot
  function instruction(choice: Choice) {
    const source = original(choice)
    const targets = targetPaths(source?.prompt ?? '')
    if (source && !choice.failed && targets.length === 1 && targets[0] === choice.path &&
        !source.fileOutcome?.written.length && requestsFileChange(source.prompt)) return source.prompt
    return '请先核对原轮内容，' + (choice.failed ? '仅重新写入未成功的文件' : '仅写入文件') + ' ' + choice.path + ' 。'
  }
  function cancel() { panel.value = undefined }
  function apply(choice: Choice, replaceShort = false) {
    const value = editor.value
    if (!value || !isCurrent(choice) || active.value || state.hasReceipt.value || state.receiving.value) {
      panel.value = { kind: 'blocked', reason: '原操作或目标已变化，请核对后再准备。' }
      return
    }
    const extra = instruction(choice)
    const existing = replaceShort ? '' : value.text
    const text = existing.includes(extra) ? existing : existing ? existing + '\n\n' + extra : extra
    if (text.length > 32000 || new TextEncoder().encode(text).length > 32768) {
      panel.value = { kind: 'blocked', reason: '追加后超过草稿长度上限，请先缩短原文。' }
      return
    }
    const source = original(choice)
    const requirements = [...new Set([...(value.expectedDelivery ?? []), ...(source?.expectedDelivery ?? [])])]
    if (requirements.length > 30 || requirements.join('\n').length > 4000) {
      panel.value = { kind: 'blocked', reason: '追加后交付要求超过上限，请先精简要求。' }
      return
    }
    const images = value.images?.length ? value.images : source?.images?.filter(image =>
      !image.purged && !image.sourceDeleted && !image.redactedForReadonly)
    cancel()
    value.prepared = { id: choice.id, at: choice.at, path: choice.path }
    state.changeTaskDetails({ text, images, expectedDelivery: requirements,
      reference: value.reference ?? source?.reference ?? { kind: 'conclusion', roundId: choice.id } })
    if (channelOwner.value) state.chooseRecipients([choice.assistant], text)
    state.approveWrites.value = false
    focus()
  }
  function choose(choice: Choice, viaReply = false) {
    const record = editor.value
    if (!record) return
    if (record.text.includes(instruction(choice)) && record.prepared?.id === choice.id && recipient.value?.id === choice.assistant) { cancel(); focus(); return }
    if (record.text.trim() && !viaReply || record.reference || record.images?.length || record.composerReferences?.length ||
        !!state.channelProject.value || selectedRecipients.value.some(id => id !== choice.assistant) || record.previewOnly || record.intakeId)
      panel.value = { kind: 'merge', choice, text: instruction(choice) }
    else apply(choice, viaReply)
  }
  function prepare(list: Choice[], viaReply = false) {
    if (list.length === 1) choose(list[0]!, viaReply)
    else if (list.length) panel.value = { kind: 'choose', choices: list }
  }
  function action(job: BotRound) {
    if (active.value || state.hasReceipt.value || view.value?.conversation.archived) return []
    const last = view.value?.rounds.at(-1)
    if (last && /(?:为什么|怎么|没有).{0,10}权限/.test(last.bot.prompt) && last.bot.assistantId === job.bot.assistantId)
      return job.id === last.id ? candidates.value.filter(c => c.assistant === job.bot.assistantId) : []
    return candidates.value.filter(item => item.id === job.id)
  }
  function changePreview(value: boolean) {
    if (editor.value) {
      editor.value.previewOnly = value
      state.changeDraft(editor.value.text)
    }
    state.approveWrites.value = false
    cancel()
    focus()
  }
  function beforeSend(): BotTurnPolicy | false | undefined {
    if (panel.value) return false
    if (preview.value) return { action: 'preview' }
    if (question.value) return { action: 'question' }
    if (brief.value) {
      if (choices.value.length) { prepare(choices.value, true); return false }
      return { action: 'question' }
    }
    if (blocked.value) { panel.value = { kind: 'blocked', reason: blocked.value, round: locks.value?.id }; return false }
    const current = effective.value
    if (writing.value && current !== 'readOnly' && (!channelOwner.value || intent.value.mode !== 'coordinate'))
      return { action: 'edit', permission: current, source: editor.value?.prepared }
  }
  function rejected(reason: string) {
    if (draft.value && !active.value) panel.value = { kind: 'blocked', reason: blocked.value || reason }
  }
  function locate(id: string) { cancel(); void nextTick(() => jump(id)) }
  watch([state.draftKey, () => editor.value?.changes, active], cancel, { flush: 'sync' })
  return { rejected, panel, choices, brief, linked, summary, projectName, describe, action, prepare, choose, apply, cancel, changePreview, beforeSend, locate }
}

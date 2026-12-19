import { computed, nextTick, shallowRef, watch } from 'vue'
import { asksForAnswer, asksForStatus, asksToContinue, implementationIntent } from '@yss/protocol/contracts/bot-channel-routing.js'
import { wholeSpecDelivery } from '@yss/protocol/contracts/bot-channel-capabilities.js'
import { matchesRuleReply } from '@yss/protocol/contracts/bot-channel-plan.js'
import { deliveryIdentity } from '@yss/protocol/contracts/bot-matter-experience.js'
import { namedContinuation, revisionGoal } from '@yss/protocol/contracts/bot-matter-target.js'
import { errorMessage } from '@/services/workbench'
import type { ChannelMatter } from '@/services/workbench-matters'
import { isClosedMatter } from '../schemas/channel-matter'
import type { useBots } from './useBots'

export function useWorkCommands(state: ReturnType<typeof useBots>, select: (conversation: string, matter?: string) => Promise<void>, difference: () => string | undefined,
    dispatch: () => void) {
  const { selected, editor, matters, draftKey, selectedRecipients, invalidRecipients, channelOwner, view } = state
  const finder = shallowRef<'all'|'channel'>()
  const held = shallowRef<{ key: string; text: string }>()
  const waiting = computed(() => held.value?.key === draftKey.value && held.value.text === editor.value?.text)
  const needs = computed(() => {
    const draft = editor.value
    if (!channelOwner.value || !draft || selectedRecipients.value.length || matters.currentId || draft.replyMatterId ||
        draft.reference || !/规格|spec/i.test(draft.text) || asksForStatus(draft.text) || asksForAnswer(draft.text)) return []
    const goal = implementationIntent(draft.text)
    // The server resolves the confirmed version before it can infer a writer.
    if (!goal.allReadOnly && wholeSpecDelivery(draft.text)) return ['test']
    const sides = ['frontend','backend'] as const
    const roles: string[] = sides.filter(side => goal.writes(side))
    if (roles.length && (roles.length === 2 || /联调|验收|独立测试|复验|实测/.test(draft.text)) && !/(?:不要|无需|不用|别)(?:验收|复验|测试)/.test(draft.text)) roles.push('test')
    return roles
  })
  const ruleTargets = computed(() => {
    const draft = editor.value
    if (!channelOwner.value || !draft || !matters.canManage || draft.newMatter || draft.images?.length ||
        draft.composerReferences?.length || draft.expectedDelivery?.length || selectedRecipients.value.length) return []
    const reply = draft.reference && view.value?.rounds.find(r => r.id === draft.reference?.roundId)?.bot.matterId
    if (draft.reference && !reply) return []
    const target = reply || draft.replyMatterId || matters.currentId
    return matters.unfinished.filter(m => (!target || target === m.id) && matchesRuleReply(m, draft.text))
  })
  const local = computed(() => {
    const draft = editor.value
    if (!draft || !channelOwner.value || !matters.canCoordinate || matters.busy || matters.uncertain || matters.stalled) return false
    if (issue.value || ruleTargets.value.length) return true
    return !selectedRecipients.value.length && !draft.newMatter && !draft.reference && !draft.composerReferences?.length &&
      !draft.images?.length && !draft.expectedDelivery?.length && asksToContinue(draft.text) && !asksForStatus(draft.text)
  })
  const missing = computed(() => needs.value.filter(role => !Object.values(state.channelRoles.value).includes(role)))
  const issue = computed(() => {
    if (!needs.value.length) return ''
    if (!view.value?.conversation.checkout?.projectId) return '此频道仅讨论。绑定主工程后可接回这次交办。'
    if (!missing.value.length) return ''
    return '缺少' + missing.value.map(r => r === 'test' ? '独立验收' : r === 'frontend' ? '前端' : '后端').join('、') + '成员。请先在频道设置中补充。'
  })
  watch(selected, () => { finder.value = undefined })
  watch(() => editor.value?.text, () => { if (held.value?.key === draftKey.value && !waiting.value) held.value = undefined })
  function cancel() { held.value = undefined }
  async function enter(fresh: boolean, text = '') {
    finder.value = undefined
    const id = selected.value
    if (!id || !channelOwner.value || !matters.canCoordinate || state.hasReceipt.value) return
    if (matters.currentId) await select(id)
    if (id !== selected.value || matters.currentId || !editor.value) return
    state.switchChannelDraft(fresh)
    const available = text && editor.value.newMatter && !editor.value.text && !editor.value.images?.length &&
        !editor.value.composerReferences?.length && !selectedRecipients.value.length && !editor.value.reviewDraft && !editor.value.expectedDelivery?.length && !editor.value.reference
    if (available) state.resolveMatter('',true,text,[])
    else if (text) matters.notice = '新交办已有草稿。请先处理原稿，再从原回执继续新版。'
    await nextTick()
    document.getElementById('bot-draft')?.focus()
    return !!available
  }
  async function revision(version: string) {
    const current = matters.current
    const source = current?.specSource
    if (!source || !current.subscribed || !matters.canManage || current.status !== 'completed' || difference() !== version) return
    const goal = revisionGoal(current.goal)
    const existing = matters.items.filter(m => m.specSource?.specId === source.specId &&
      revisionGoal(m.goal) === goal &&
      m.specSource.version === version && m.specSource.projectId === source.projectId && m.status !== 'terminated')
    if (existing.length) {
      if (existing.length === 1) await select(current.conversationId, existing[0]!.id)
      else finder.value = 'channel'
      matters.notice = '新版已有工作，请核对原回执。未重复交办。'
      return
    }
    const next = goal + '\n规格编号 ' + source.specId + ' 确认版本 ' + version
    if (await enter(true, next) && selected.value === current.conversationId && editor.value?.text === next &&
        editor.value.newMatter && !state.routeChanged.value && state.canSend.value && !issue.value) dispatch()
  }
  async function choose(id: string, matter: string) {
    finder.value = undefined
    if (id === selected.value && !matter) await enter(false)
    else await select(id,matter)
  }
  async function openRepair(id:string) {
    const current = matters.current
    if (!current || !matters.canManage || matters.busy || matters.uncertain) return
    await matters.refresh()
    if (selected.value !== current.conversationId || matters.currentId !== current.id || !matters.canManage || matters.uncertain) return
    const target = matters.items.find(m => m.id === id && m.conversationId === current.conversationId)
    const source = matters.current
    if (target && source && (target.repairSource?.matterId === source.id && target.repairSource.deliveryId === deliveryIdentity(source) ||
        source.repairSource?.matterId === target.id && source.repairSource.deliveryId === deliveryIdentity(target)))
      await select(current.conversationId,target.id)
    else matters.notice = '无法核对关联回执或交付版本，请重新读取。'
  }
  async function control(item: ChannelMatter, action: 'takeover'|'resume') {
    if (!matters.canCoordinate || matters.uncertain || matters.busy || isClosedMatter(item)) return
    try {
      return await matters.submit({ action, requestId: crypto.randomUUID(), matterId: item.id, version: item.version })
    } catch (cause) { if (selected.value === item.conversationId) matters.notice = errorMessage(cause) }
  }
  async function handle() {
    const draft = editor.value
    if (!channelOwner.value || !draft || !draft.text.trim()) return false
    // The composer already identifies the invalid recipient and keeps the draft editable.
    if (invalidRecipients.value.length) return true
    if (issue.value) { held.value = { key: draftKey.value, text: draft.text }; return true }
    if (waiting.value && state.routeChanged.value) return true
    if (waiting.value && !state.canSend.value) return true
    cancel()
    const rule = ruleTargets.value[0]
    if (rule?.ruleQuestion) {
      if (ruleTargets.value.length > 1) { state.selectionRequired.value = ruleTargets.value.map(m => m.id); return true }
      if (matters.uncertain || matters.busy || state.routeChanged.value) {
        matters.notice = '请先核对连接和接收范围，原规则保持暂停。'
        return true
      }
      const key = draftKey.value
      const answer = draft.text
      if (rule.id !== matters.currentId) await select(rule.conversationId, rule.id)
      if (matters.current?.version !== rule.version || matters.current?.id !== rule.id || !matters.canManage ||
          matters.uncertain || draft.text !== answer) return true
      try {
        await matters.submit({ action: 'decision', requestId: crypto.randomUUID(), matterId: rule.id, version: rule.version,
          keepRuleId: rule.ruleQuestion.id, reason: answer })
        if (draftKey.value === key && draft.text === answer) state.changeDraft('')
      } catch (cause) { if (selected.value === rule.conversationId) matters.notice = errorMessage(cause) }
      return true
    }
    if (selectedRecipients.value.length || draft.newMatter || draft.reference || draft.composerReferences?.length ||
        draft.images?.length || draft.expectedDelivery?.length || !asksToContinue(draft.text) || asksForStatus(draft.text)) return false
    if (matters.current && isClosedMatter(matters.current) && /^继续[。！! ]*$/.test(draft.text.trim())) {
      const version = difference()
      if (version) await revision(version)
      else matters.notice = '这件工作已经结束。可查看过程或另起交办。'
      return true
    }
    const named = namedContinuation(draft.text, matters.items)
    if (!named && !/^(?:请|帮我)?(?:继续|接着|恢复)(?:处理|办理|执行|原任务)?[。！! ]*$/.test(draft.text.trim())) return false
    const target = draft.replyMatterId || (!named && matters.currentId)
    const choices = target ? matters.items.filter(m => m.id === target) : named ?? matters.unfinished
    if (choices.length !== 1) {
      if (choices.length) state.selectionRequired.value = choices.map(m => m.id)
      else matters.notice = '没有找到可继续的事项，请核对名称或另起交办。'
      return true
    }
    const item = choices[0]!
    if (isClosedMatter(item) || item.status === 'stopping') { matters.notice = '原工作已结束或正在停止，请查看原回执。'; return true }
    if (!matters.canCoordinate || matters.uncertain || matters.busy) { matters.notice = '连接或权限待核对，未恢复工作。'; return true }
    if (!item.takenOver && !item.deferred) {
      if (!target && item.id !== matters.currentId) state.resolveMatter(item.id)
      return false
    }
    const originId = matters.currentId
    const original = draft.text
    const id = selected.value
    const version = item.version
    if (matters.currentId !== item.id) await select(id,item.id)
    if (id !== selected.value || matters.current?.id !== item.id || matters.current.version !== version || draft.text !== original) {
      matters.notice = '原工作已变化，未恢复，请重新核对。'
      return true
    }
    if (await control(item,'resume') && draft.text === original) {
      if (editor.value === draft) state.changeDraft('')
      else {
        draft.text = ''
        draft.changes++
        await state.saveDraft(id,false,draft === state.editor.value ? matters.currentId : originId)
      }
    }
    return true
  }
  return { finder, waiting, local, missing, issue, enter, revision, openRepair, choose, handle, control, cancel }
}

import { nextTick, reactive, watch, type Ref } from 'vue'
import type { Assistant, BotCatalog, ChannelSettings } from '@/services/workbench-bots'

export function newChannelEditor() {
  return { query: '', details: '', expanded: false, extra: '', error: '', confirmedMembers: [] as string[] }
}
export type ChannelEditor = ReturnType<typeof newChannelEditor>

export function suggestChannelMembers(source: BotCatalog): ChannelSettings['memberIds'] {
  const available = source.catalog.assistants.filter(bot => {
    const runtime = bot.settings.runtime
    const support = source.channelRuntimes?.find(rt => rt.host === runtime.host)
    return !bot.archived && support?.receiveDelegation && (!support.requiresExplicitModel || runtime.model)
  })
  const selected = ['spec', 'backend', 'frontend', 'test'].flatMap(profile => {
    const options = available.filter(bot => bot.settings.profile === profile)
    return options.length === 1 ? [options[0]!.id] : []
  })
  return selected.length || available.length !== 1 ? selected : [available[0]!.id]
}

export function channelIssue(settings: ChannelSettings, assistants: Assistant[]) {
  if (!settings.name.trim()) return '请输入频道名称。'
  if (!settings.memberIds.length) return '请至少选择一位成员。'
  if (settings.memberIds.some(id => !assistants.some(bot => bot.id === id))) return '请先移除已不可用的成员。'
  const active = (id: string) => settings.memberIds.includes(id) && assistants.some(bot => bot.id === id && !bot.archived)
  if (!active(settings.defaultAssistantId)) return '请在成员分工中指定一位在用成员答复。'
  if (settings.coordinatorId && !active(settings.coordinatorId)) return '请在成员分工中指定合格成员协调新工作。'
  return ''
}

export function channelErrorField(error: string) {
  if (error.startsWith('请输入频道名称')) return 'name'
  return /项目|目录|工程已|话题已更新/.test(error) ? 'project' : 'search'
}

export function showChannelError(editor: ChannelEditor, error: string, creating = false) {
  editor.error = error
  if (!error) return
  void nextTick(() => {
    const id = (creating ? 'new-channel-' : 'edit-channel-') + channelErrorField(error)
    document.getElementById(id)?.focus()
  })
}

// The two containers have independent lifetimes. Retain only the editor for each open channel.
export function useChannelEditor(wide: Ref<boolean>) {
  const editors = reactive(new Map<string, ChannelEditor>())
  const creationEditor = reactive(newChannelEditor())
  function editorFor(id: string) {
    if (!editors.has(id)) editors.set(id, newChannelEditor())
    return editors.get(id)!
  }
  function resetEditor(id: string) { Object.assign(editorFor(id), newChannelEditor()) }

  let pending: { id: string; start?: number | null; end?: number | null } | undefined
  function restore(event?: Event) {
    if (!pending) return
    const current = document.getElementById(pending.id)
    if (!current?.closest('#bot-channel-settings-form')) return
    event?.preventDefault()
    current.focus()
    if (pending.start != null && pending.end != null &&
      (current instanceof HTMLInputElement || current instanceof HTMLTextAreaElement))
      current.setSelectionRange(pending.start, pending.end)
    pending = undefined
  }
  watch(wide, docked => {
    const active = document.activeElement
    pending = undefined
    if (!(active instanceof HTMLElement) || !active.closest('#bot-channel-settings-form') || !active.id) return
    pending = { id: active.id }
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
      pending.start = active.selectionStart
      pending.end = active.selectionEnd
    }
    if (docked) void nextTick(() => restore())
  }, { flush: 'sync' })
  return { editorFor, resetEditor, creationEditor, restore }
}

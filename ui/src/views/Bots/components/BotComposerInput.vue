<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { inputPreferences, macKeyboard, preferencesReady } from '@/services/composer-preferences'
import { Bot, EyeOff, History, Puzzle, X } from '@lucide/vue'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { InputGroupTextarea } from '@/components/ui/input-group'
import { useDelayedBusy } from '@/hooks/useDelayedBusy'
import { assistantLabel, composerReferenceLabel, type Assistant, type BotComposerReference, type BotSkill, type BotMemory } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'
import { useHistoryReferences } from '../hooks/useHistoryReferences'
import { ignoreReference } from '../hooks/memoryActions'

const props = defineProps<{
  text: string
  conversationId?: string
  projectId?: string
  memories?: BotMemory[]
  nextRound?: boolean
  actionLabel?: string
  references: BotComposerReference[]
  assistants: Assistant[]
  manageSkills?: boolean
  skills: BotSkill[]
  channel: boolean
  disabled: boolean
  skillsLoading: boolean
  skillsError: string
  placeholder: string
}>()
const emit = defineEmits<{
  text: [string]
  references: [text: string, references: BotComposerReference[]]
  recipient: [text: string, id: string]
  manageSkills: []
  skillsOpen: []
  pasteFiles: [File[]]
  send: []
}>()

type Trigger = { character: '@' | '$'; start: number; end: number; query: string }
type Candidate = {
  reference: BotComposerReference
  description: string
  source: string
  assistant?: Assistant
  displayName?: string
}

const popupId = useId()
const trigger = shallowRef<Trigger | null>(null)
const list = useTemplateRef<HTMLUListElement>('list')
const activeKey = shallowRef<string>()
const pendingSkill = shallowRef<Extract<BotComposerReference, { kind: 'skill' }>>()
const textarea = shallowRef<HTMLTextAreaElement>()
const limit = 20
const isSkill = computed(() => trigger.value?.character === '$')
const checking = useDelayedBusy(() => isSkill.value && props.skillsLoading, () => 160)
const open = computed(() => !!trigger.value && !props.disabled &&
  (!isSkill.value || !props.skillsLoading || props.skills.length > 0 || checking.value))
// Size the upward-opening menu from the catalog, not each keystroke's results.
const skillRows = computed(() => Math.min(4, props.skills.length || (props.skillsLoading ? 4 : 1)))
const isMention = computed(() => trigger.value?.character === '@' && !props.channel && !!props.conversationId)
const { tabs, source, label: sourceLabel, term, history, selected: historyRefs, hits, referenceTitle, loading, failure, remember, step } =
  useHistoryReferences(props, () => isMention.value ? trigger.value?.query : undefined)
const label = computed(() => trigger.value?.character === '$' ? '技能' : isMention.value ? sourceLabel.value : '助手')
watch(source, () => { activeKey.value = undefined })
function icon(kind: BotComposerReference['kind']) {
  return { assistant: Bot, skill: Puzzle, history: History, ignore_memory: EyeOff }[kind]
}
const skillOptions = computed(() => props.skills.map(skill => {
  const source = skill.source + (skill.manualOnly ? ' · 手动调用' : '')
  return {
    reference: { kind: 'skill' as const, id: skill.id, name: skill.name.slice(0, 240), fingerprint: skill.fingerprint },
    description: skill.description,
    source,
    name: skill.name.toLocaleLowerCase(),
    details: (skill.description + '\n' + source).toLocaleLowerCase(),
  }
}))
const candidateKey = ({ reference }: Candidate) => reference.kind + ':' + reference.id
const candidates = computed<Candidate[]>(() => {
  if (!trigger.value || props.disabled) return []
  const selected = new Set(props.references.map(item => item.kind + ':' + item.id))
  const query = (isMention.value ? term.value : trigger.value.query.trim()).toLocaleLowerCase()
  if (isSkill.value) {
    // Keep catalog order within each group, with name hits ahead of incidental description hits.
    const names: Candidate[] = []
    const details: Candidate[] = []
    for (const skill of skillOptions.value) {
      if (selected.has(candidateKey(skill))) continue
      if (skill.name.includes(query)) names.push(skill)
      else if (skill.details.includes(query)) details.push(skill)
    }
    return names.concat(details)
  }
  if (isMention.value && history.value) {
    return hits.value.filter(hit => !selected.has('history:' + hit.id)).map(hit => ({
      reference: { kind: 'history', id: hit.id, name: hit.title.slice(0, 240) || sourceLabel.value || '历史', fingerprint: hit.fingerprint, query: term.value },
      description: hit.snippet,
      source: hit.updatedAt.slice(0, 10),
    }))
  }
  if (isMention.value && source.value === 'ignore_memory') {
    return (props.memories ?? []).filter(row => !selected.has('ignore_memory:' + row.id)
      && [row.text, row.topic, ...(row.aliases ?? [])].some(text => text?.toLocaleLowerCase().includes(query)))
      .map(row => ({
        reference: ignoreReference(row), description: row.text,
        source: row.scope === 'project' ? '工程私用' : '本助手通用',
      }))
  }
  const rows: Candidate[] = props.assistants.map(assistant => ({
    reference: { kind: 'assistant', id: assistant.id, name: assistant.settings.name },
    assistant,
    displayName: assistantLabel(assistant, props.assistants),
    description: (assistant.settings.instruction || assistant.settings.title).slice(0, 240),
    source: props.channel ? '频道成员' : '助手',
  }))
  return rows.filter(({ reference, displayName, description, source }) => (
    !selected.has(reference.kind + ':' + reference.id) &&
    [displayName ?? reference.name, description, source].some(text => text.toLocaleLowerCase().includes(query))
  ))
})
const optionId = (i: number) => `${popupId}-${i}`
const index = computed(() => activeKey.value
  ? Math.max(0, candidates.value.findIndex(item => candidateKey(item) === activeKey.value))
  : 0)
const status = computed(() => {
  if (props.references.length >= limit && !(props.channel && trigger.value?.character === '@')) return '本轮最多可添加 20 个引用。'
  if (trigger.value?.character === '$') {
    if (props.skillsError) return '技能列表读取失败。'
    if (props.skillsLoading && !candidates.value.length) return '正在核对本轮可用技能…'
  } else if (isMention.value && history.value) {
    if (historyRefs.value.length >= 3) return '已选择 3 项历史引用。请先移除一项再选择。'
    if (loading.value) return '正在核对可引用的来源…'
    if (failure.value) return failure.value
  } else if (isMention.value && source.value === 'ignore_memory') {
    if (!props.memories?.length) return '没有可在本轮忽略的个人记忆。'
  } else if (!props.channel && !props.assistants.length) {
    return '暂无其他可引用的助手。'
  }
  return candidates.value.length ? '' : `没有匹配的${label.value}`
})

watch(candidates, rows => {
  if (activeKey.value && !rows.some(row => candidateKey(row) === activeKey.value)) activeKey.value = undefined
})
watch(() => props.disabled, disabled => { if (disabled) trigger.value = null })

// Wheel scrolling moves rows under a stationary pointer. Keyboard scrolling
// must not let those same pointerenter events take over the selection.
let wheelNavigation = false
function revealSelection() {
  wheelNavigation = false
  const panel = list.value
  const row = panel?.children[index.value]
  if (!panel || !(row instanceof HTMLElement)) return
  const top = row.offsetTop
  const bottom = top + row.offsetHeight
  if (top < panel.scrollTop) panel.scrollTop = top - 4
  else if (bottom > panel.scrollTop + panel.clientHeight) panel.scrollTop = bottom - panel.clientHeight + 4
}
watch([list, trigger, source, () => isSkill.value && props.skills], revealSelection, { flush: 'post' })

function updateTrigger(event: Event) {
  const field = event.target
  if (!(field instanceof HTMLTextAreaElement) || (event as InputEvent).isComposing) return
  textarea.value = field
  const end = field.selectionStart
  if (end !== field.selectionEnd) {
    trigger.value = null
    return
  }
  const match = /(?:^|[\s\p{Script=Han}，。！？；：、（【])([@$])([^@$\r\n]{0,64})$/u.exec(field.value.slice(0, end))
  const character = match?.[1]
  const query = match?.[2] ?? ''
  const next: Trigger | null = character === '@' || (character === '$' && !/^\d/u.test(query))
    ? { character, start: end - query.length - 1, end, query }
    : null
  const same = next && next.character === trigger.value?.character && next.start === trigger.value.start
  if (same && next.query === trigger.value?.query) return
  if (!same) {
    activeKey.value = undefined
    if (next?.character === '$') emit('skillsOpen')
  }
  trigger.value = next
}

// During a same-scope refresh allow navigation, but commit only the exact
// skill the user chose once the latest configuration confirms it.
watch([trigger, activeKey], () => { pendingSkill.value = undefined }, { flush: 'sync' })
watch(() => props.skillsLoading, loading => {
  const requested = pendingSkill.value
  if (loading || !requested) return
  pendingSkill.value = undefined
  const row = candidates.value[index.value]
  const ref = row?.reference
  if (row && ref?.kind === 'skill' && ref.id === requested.id && ref.fingerprint === requested.fingerprint) pick(row)
})

function pick(candidate: Candidate) {
  const field = textarea.value
  const context = trigger.value
  if (!field || !context || props.disabled || status.value) return
  if (field.selectionStart !== context.end || field.selectionEnd !== context.end ||
    field.value.slice(context.start, context.end) !== context.character + context.query) {
    trigger.value = null
    return
  }
  const ref = candidate.reference
  if (ref.kind === 'skill' && props.skillsLoading) {
    activeKey.value = candidateKey(candidate)
    pendingSkill.value = ref
    return
  }
  const text = field.value.slice(0, context.start) + field.value.slice(context.end)
  if (ref.kind === 'history' && !remember(ref)) return
  if (props.channel && ref.kind === 'assistant') emit('recipient', text, ref.id)
  else emit('references', text, [...props.references, ref])
  trigger.value = null
  void nextTick(() => {
    field.focus({ preventScroll: true })
    field.setSelectionRange(context.start, context.start)
  })
}

function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && event.repeat) { event.preventDefault(); return }
  if (trigger.value && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    trigger.value = null
    return
  }
  if (isMention.value && event.altKey && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault()
    step(event.key === 'ArrowRight' ? 1 : -1)
    return
  }
  if (trigger.value && !status.value) {
    const count = candidates.value.length
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = (index.value + (event.key === 'ArrowDown' ? 1 : count - 1)) % count
      activeKey.value = candidateKey(candidates.value[next]!)
      void nextTick(revealSelection)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault()
      const candidate = candidates.value[index.value]
      if (candidate) pick(candidate)
      return
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    if (event.altKey || (macKeyboard ? event.ctrlKey : event.metaKey)) return
    if (!preferencesReady.value || inputPreferences.value.modifier !== (macKeyboard ? event.metaKey : event.ctrlKey)) return
    event.preventDefault()
    if (isSkill.value && (status.value || props.skillsLoading)) return
    if (isMention.value && source.value !== 'assistant' && status.value) return
    trigger.value = null
    emit('send')
  }
}

function keyup(event: KeyboardEvent) {
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) updateTrigger(event)
}

function handlePaste(event: ClipboardEvent) {
  if (props.disabled) return
  const data = event.clipboardData
  if (!data) return
  const files: File[] = []
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === 'file') {
      const file = item.getAsFile()
      if (file) files.push(file)
    }
  }
  if (!files.length && data.files?.length) {
    files.push(...Array.from(data.files))
  }
  if (!files.length) return
  const hasPlainText = Boolean(data.getData('text/plain'))
  if (!hasPlainText) {
    event.preventDefault()
  }
  emit('pasteFiles', files)
}
</script>

<template>
  <Popover :open="open">
    <PopoverAnchor class="bot-composer-input">
      <div v-if="references.length" class="bot-composer-chips" aria-label="本轮引用">
        <span v-for="reference in references" :key="reference.kind + ':' + reference.id" class="bot-composer-chip">
          <component :is="icon(reference.kind)" :size="14" aria-hidden="true" />
          <span v-if="reference.kind === 'history'">{{ referenceTitle(reference) }}</span>
          <span v-else :title="composerReferenceLabel(reference)">{{ composerReferenceLabel(reference) }}</span>
          <button type="button" :disabled="disabled" :aria-label="'移除 ' + referenceTitle(reference)"
            @click="emit('references', text, references.filter(item => item !== reference)); textarea?.focus()">
            <X :size="14" aria-hidden="true" />
          </button>
        </span>
      </div>
      <p v-if="historyRefs.length" class="bot-picker-hint">历史引用 {{ historyRefs.length }}/3 · 合计上限 12 KiB。发送时将复核来源和权限，仅作背景。</p>
      <InputGroupTextarea id="bot-draft" :model-value="text" :aria-label="actionLabel || (nextRound ? '下一轮草稿' : '本轮任务')" rows="2"
        :disabled="disabled" :placeholder="placeholder" aria-autocomplete="list"
        :aria-controls="trigger && !status ? popupId : undefined"
        :aria-activedescendant="trigger && !status ? optionId(index) : undefined"
        @update:model-value="emit('text', String($event))" @input="updateTrigger" @compositionstart="pendingSkill = undefined" @compositionend="updateTrigger"
        @click="updateTrigger" @blur="trigger = null" @keydown="keydown" @keyup="keyup" @paste="handlePaste" />
    </PopoverAnchor>
    <PopoverContent v-if="open" class="bot-picker p-0" side="top" align="start"
      :style="isSkill ? { '--skill-rows': skillRows } : undefined"
      :side-offset="6" :collision-padding="8" hide-when-detached :aria-label="'选择' + label"
      @open-auto-focus.prevent @close-auto-focus.prevent @mousedown.prevent>
      <div v-if="isMention" class="bot-picker-tabs" role="group" aria-label="引用类型，按 Alt 加左右方向键切换">
        <button v-for="tab in tabs" :key="tab.kind" type="button" :aria-pressed="source === tab.kind" @click="source = tab.kind">{{ tab.label }}</button>
      </div>
      <header class="bot-picker-header">
        <span>{{ label }}<template v-if="isSkill && !status"> · {{ candidates.length }}</template>
          <span v-if="isSkill && !status && (pendingSkill || checking)" role="status"> · 正在核对…</span>
          <template v-if="isMention && history"> · 输入关键词筛选（{{ historyRefs.length }}/3 项，共 12 KiB）</template>
          <template v-if="isMention && source === 'ignore_memory'"> · 仅对下一次发送生效，届时重建上下文</template></span>
        <div v-if="isSkill" class="bot-picker-actions">
          <span v-if="!status" class="bot-picker-keys">↑↓ 选择　↵ 确认　Esc 关闭</span>
          <button v-if="manageSkills" type="button" class="text-primary" @mousedown.prevent @click="emit('manageSkills')">＋ 添加技能</button>
        </div>
        <span v-else-if="!status">{{ candidates.length }}</span>
      </header>
      <p v-if="status" class="bot-picker-status" role="status">{{ status }}</p>
      <ul v-else :id="popupId" ref="list" role="listbox" :aria-label="'选择' + label" class="bot-picker-list"
        :aria-busy="isSkill && skillsLoading" :class="{ 'bot-picker-expanded': isSkill && candidates.length * 2 <= skillRows }"
        @wheel.passive="wheelNavigation = true">
        <li v-for="(candidate, i) in candidates" :id="optionId(i)" :key="candidateKey(candidate)" role="option"
          :aria-selected="i === index" class="bot-picker-option"
          @pointerenter="wheelNavigation && (activeKey = candidateKey(candidate))"
          @pointermove="event => { if (event.pointerType !== 'touch') activeKey = candidateKey(candidate) }" @click="pick(candidate)">
          <BotAvatar v-if="candidate.assistant" :avatar="candidate.assistant.settings.avatar" :identity="candidate.reference.id" :size="20" />
          <component :is="icon(candidate.reference.kind)" v-else :size="17" aria-hidden="true" />
          <span class="bot-picker-details" :class="{ 'bot-picker-preview': isMention && source !== 'assistant' }" :title="candidate.description">
            <strong>{{ candidate.displayName ?? candidate.reference.name }}</strong>
            <span v-if="candidate.description" class="bot-picker-description">{{ candidate.description }}</span>
          </span>
          <span class="bot-picker-source">{{ candidate.source }}</span>
        </li>
      </ul>
    </PopoverContent>
  </Popover>
</template>

<style scoped>
.bot-picker-tabs { display: flex; gap: 2px; flex-wrap: wrap; padding: 5px 6px 0; }
.bot-picker-tabs button { border-radius: 6px; padding: 4px 7px; font-size: 12px; }
.bot-picker-tabs button:hover, .bot-picker-tabs button[aria-pressed="true"] { background: var(--accent); color: var(--accent-foreground); }
.bot-picker-hint { margin: 0; padding: 5px 12px 0; font-size: 11px; color: var(--muted-foreground); }
.bot-composer-input { position: relative; min-width: 0; width: 100%; }
/* The popover is portalled outside the Bot pane and its scoped theme. */
:global([data-slot="popover-content"].bot-picker) {
  --muted-foreground: var(--desk-secondary, var(--brand-color-text-secondary));
  --accent: var(--yss-colors-primary-bg);
  --accent-foreground: var(--desk-action, var(--yss-color-primary-control));
  display: flex;
  flex-direction: column;
  width: var(--reka-popover-trigger-width);
  max-height: var(--reka-popover-content-available-height);
  overflow: clip;
  border: 1px solid var(--workbench-glass-edge);
  border-radius: 12px;
  background-color: var(--brand-color-bg-elevated);
  background-image: var(--workbench-glass-wash);
  box-shadow: var(--workbench-glass-popup-shadow);
}
.bot-picker-header { display: flex; justify-content: space-between; padding: 8px 12px 4px; font-size: 12px; color: var(--muted-foreground); container-type: inline-size; }
.bot-picker-actions { display: flex; align-items: center; gap: 14px; }
.bot-picker-keys { font-size: 11px; }
@container (width < 400px) { .bot-picker-keys { display: none; } }
.bot-picker-status { display: grid; place-content: center; margin: 0; padding: 7px 12px 11px; color: var(--muted-foreground); font-size: 13px; }
.bot-picker-status, .bot-picker-list { height: calc(var(--skill-rows) * 34px + 8px); max-height: min(15rem, 38vh); }
.bot-picker-list {
  position: relative;
  margin: 0;
  padding: 4px;
  min-height: 0;
  overflow-y: auto;
  overflow-anchor: none;
  overscroll-behavior-y: contain;
  list-style: none;
}
.bot-picker-option { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 7px; cursor: pointer; line-height: 20px; transition: none; }
.bot-picker-option[aria-selected="true"] { background: var(--accent); color: var(--accent-foreground); }
.bot-picker-option > svg { flex: none; color: var(--muted-foreground); }
.bot-picker-details { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; font-size: 13px; }
.bot-picker-details strong, .bot-picker-description, .bot-picker-source {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bot-picker-details.bot-picker-preview, .bot-picker-expanded .bot-picker-details { display: grid; gap: 2px; }
.bot-picker-preview .bot-picker-description, .bot-picker-expanded .bot-picker-description {
  white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical;
}
.bot-picker-expanded .bot-picker-option { align-items: flex-start; padding-block: 6px; }
.bot-picker-expanded .bot-picker-option > svg { margin-top: 2px; }
.bot-picker-expanded .bot-picker-description { line-height: 17px; -webkit-line-clamp: 2; }
.bot-picker-expanded .bot-picker-option:only-child .bot-picker-description { -webkit-line-clamp: min(5, calc(2 * var(--skill-rows) - 2)); }
.bot-picker-details strong { flex: 0 0 auto; max-width: 100%; }
.bot-picker-description, .bot-picker-source { color: var(--muted-foreground); font-size: 12px; }
.bot-picker-source { max-width: 25%; }
.bot-composer-chips { display: flex; flex-wrap: wrap; gap: 5px; padding: 7px 12px 0; }
.bot-composer-chip { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; padding: 3px 5px 3px 7px; border-radius: 6px; background: var(--muted); font-size: 12px; }
.bot-composer-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bot-composer-chip button { padding: 2px; border-radius: 4px; color: var(--muted-foreground); }
.bot-composer-chip button:hover { background: var(--accent); color: var(--accent-foreground); }
</style>

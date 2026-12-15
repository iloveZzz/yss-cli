<script setup lang="ts">
import { computed, nextTick, shallowRef, useId, watch } from 'vue'
import { Bot, EyeOff, History, Puzzle, X } from '@lucide/vue'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { InputGroupTextarea } from '@/components/ui/input-group'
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
const index = shallowRef(0)
const textarea = shallowRef<HTMLTextAreaElement>()
const limit = 20
const isMention = computed(() => trigger.value?.character === '@' && !props.channel && !!props.conversationId)
const { tabs, source, label: sourceLabel, term, history, selected: historyRefs, hits, referenceTitle, loading, failure, remember, step } =
  useHistoryReferences(props, () => isMention.value ? trigger.value?.query : undefined)
const label = computed(() => trigger.value?.character === '$' ? '技能' : isMention.value ? sourceLabel.value : '助手')
watch(source, () => { index.value = 0 })
function icon(kind: BotComposerReference['kind']) {
  return { assistant: Bot, skill: Puzzle, history: History, ignore_memory: EyeOff }[kind]
}
const candidates = computed<Candidate[]>(() => {
  if (!trigger.value || props.disabled) return []
  const selected = new Set(props.references.map(item => item.kind + ':' + item.id))
  const query = (isMention.value ? term.value : trigger.value.query.trim()).toLocaleLowerCase()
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
  const rows: Candidate[] = trigger.value.character === '$'
    ? props.skills.map(skill => ({
        reference: { kind: 'skill', id: skill.id, name: skill.name.slice(0, 240), fingerprint: skill.fingerprint },
        description: skill.description,
        source: skill.source + (skill.manualOnly ? ' · 手动调用' : ''),
      }))
    : props.assistants.map(assistant => ({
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
const status = computed(() => {
  if (props.references.length >= limit && !(props.channel && trigger.value?.character === '@')) return '本轮最多可添加 20 个引用。'
  if (trigger.value?.character === '$') {
    if (props.skillsLoading) return '正在核对本轮可用技能…'
    if (props.skillsError) return '技能列表读取失败。'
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

watch(candidates, rows => { if (index.value >= rows.length) index.value = 0 })
watch(() => props.disabled, disabled => { if (disabled) trigger.value = null })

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
  if (next?.character === '$' && (trigger.value?.character !== '$' || trigger.value.start !== next.start)) emit('skillsOpen')
  trigger.value = next
  index.value = 0
}

function pick(candidate: Candidate) {
  const field = textarea.value
  const context = trigger.value
  if (!field || !context || status.value) return
  const text = field.value.slice(0, context.start) + field.value.slice(context.end)
  const ref = candidate.reference
  if (ref.kind === 'history' && !remember(ref)) return
  if (props.channel && ref.kind === 'assistant') emit('recipient', text, ref.id)
  else emit('references', text, [...props.references, ref])
  trigger.value = null
  void nextTick(() => {
    field.focus()
    field.setSelectionRange(context.start, context.start)
  })
}

function keydown(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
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
  if (isMention.value && source.value !== 'assistant' && status.value && event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    return
  }
  if (trigger.value?.character === '$' && props.skillsLoading && event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    return
  }
  if (trigger.value && !status.value) {
    const count = candidates.value.length
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      index.value = (index.value + (event.key === 'ArrowDown' ? 1 : count - 1)) % count
      void nextTick(() => document.getElementById(optionId(index.value))?.scrollIntoView({ block: 'nearest' }))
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
    event.preventDefault()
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
  <Popover :open="!!trigger && !disabled">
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
      <InputGroupTextarea id="bot-draft" :model-value="text" :aria-label="nextRound ? '下一轮草稿' : '本轮任务'" rows="2"
        :disabled="disabled" :placeholder="placeholder" aria-autocomplete="list"
        :aria-controls="trigger && !status ? popupId : undefined"
        :aria-activedescendant="trigger && !status ? optionId(index) : undefined"
        @update:model-value="emit('text', String($event))" @input="updateTrigger" @compositionend="updateTrigger"
        @click="updateTrigger" @blur="trigger = null" @keydown="keydown" @keyup="keyup" @paste="handlePaste" />
    </PopoverAnchor>
    <PopoverContent v-if="trigger && !disabled" class="bot-picker p-0" side="top" align="start"
      :side-offset="6" :collision-padding="8" hide-when-detached :aria-label="'选择' + label"
      @open-auto-focus.prevent @close-auto-focus.prevent @mousedown.prevent>
      <div v-if="isMention" class="bot-picker-tabs" role="group" aria-label="引用类型，按 Alt 加左右方向键切换">
        <button v-for="tab in tabs" :key="tab.kind" type="button" :aria-pressed="source === tab.kind" @click="source = tab.kind">{{ tab.label }}</button>
      </div>
      <header class="bot-picker-header">
        <span>{{ label }}<template v-if="isMention && history"> · 输入关键词筛选（{{ historyRefs.length }}/3 项，共 12 KiB）</template>
          <template v-if="isMention && source === 'ignore_memory'"> · 仅对下一次发送生效，届时重建上下文</template></span>
        <button v-if="manageSkills && trigger?.character === '$'" type="button" class="text-primary" @mousedown.prevent @click="emit('manageSkills')">＋ 添加技能</button>
        <span v-else-if="!status">{{ candidates.length }}</span>
      </header>
      <p v-if="status" class="bot-picker-status" role="status">{{ status }}</p>
      <ul v-else :id="popupId" role="listbox" :aria-label="'选择' + label" class="bot-picker-list">
        <li v-for="(candidate, i) in candidates" :id="optionId(i)" :key="candidate.reference.kind + candidate.reference.id" role="option"
          :aria-selected="i === index" class="bot-picker-option" @click="pick(candidate)">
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
.bot-picker-header { display: flex; justify-content: space-between; padding: 8px 12px 4px; font-size: 12px; color: var(--muted-foreground); }
.bot-picker-status { margin: 0; padding: 7px 12px 11px; color: var(--muted-foreground); font-size: 13px; }
.bot-picker-list {
  margin: 0;
  padding: 4px;
  min-height: 0;
  max-height: min(15rem, 38vh);
  overflow-y: auto;
  overscroll-behavior-y: contain;
  list-style: none;
}
.bot-picker-option { display: flex; align-items: center; gap: 8px; padding: 7px 8px; border-radius: 7px; cursor: pointer; }
.bot-picker-option[aria-selected="true"], .bot-picker-option:hover { background: var(--accent); color: var(--accent-foreground); }
.bot-picker-option > svg { flex: none; color: var(--muted-foreground); }
.bot-picker-details { display: flex; align-items: baseline; gap: 8px; flex: 1; min-width: 0; font-size: 13px; }
.bot-picker-details strong, .bot-picker-description, .bot-picker-source {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bot-picker-details.bot-picker-preview { display: grid; gap: 2px; }
.bot-picker-preview .bot-picker-description { white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
.bot-picker-details strong { flex: 0 0 auto; max-width: 100%; }
.bot-picker-description, .bot-picker-source { color: var(--muted-foreground); font-size: 12px; }
.bot-picker-source { max-width: 25%; }
.bot-composer-chips { display: flex; flex-wrap: wrap; gap: 5px; padding: 7px 12px 0; }
.bot-composer-chip { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; padding: 3px 5px 3px 7px; border-radius: 6px; background: var(--muted); font-size: 12px; }
.bot-composer-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bot-composer-chip button { padding: 2px; border-radius: 4px; color: var(--muted-foreground); }
.bot-composer-chip button:hover { background: var(--accent); color: var(--accent-foreground); }
</style>

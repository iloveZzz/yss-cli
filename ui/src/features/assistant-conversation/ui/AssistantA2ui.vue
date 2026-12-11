<script setup lang="ts">
import { ArrowRight, Check, TriangleAlert } from '@lucide/vue'
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useWorkbenchFeedback, vWorkbenchArrival } from '@/hooks/useWorkbenchMotion'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { assistantA2uiText, parseAssistantA2ui, type AssistantA2uiSelection } from '../model/assistant-a2ui'
import AssistantA2uiNode from './AssistantA2uiNode.vue'

const props = defineProps<{
  content: string
  textOnly?: boolean
  interactive?: boolean
  append?: (text: string) => Promise<boolean> | boolean
  selectionKey?: string
}>()

type Surface = NonNullable<ReturnType<typeof parseAssistantA2ui>['surface']>
const storagePrefix = 'yss:a2ui-selection:'
const block = useTemplateRef<HTMLElement>('block')
const surface = shallowRef<Surface | null>(null)
const selection = shallowRef<AssistantA2uiSelection>()
const invalidUpdate = ref(false)
const appending = ref(false)
const appendFeedback = shallowRef<'added' | 'failed'>()
const status = useTemplateRef<HTMLElement>('selection-status')
const { capture, highlight } = useWorkbenchFeedback()
const interactive = computed(() => Boolean(!props.textOnly && props.interactive && props.append))
const readableText = computed(() => props.textOnly ? assistantA2uiText(props.content) : '')

function restoreSelection(key: string | undefined, source: Surface) {
  if (!key) return undefined
  try {
    const stored = sessionStorage.getItem(storagePrefix + key)
    const saved: unknown = stored ? JSON.parse(stored) : null
    if (!Array.isArray(saved) || saved.length !== 4 || saved[0] !== source.id || typeof saved[1] !== 'string') return undefined
    const option = source.options.get(saved[1])
    if (option && option.optionLabel === saved[2] && option.text === saved[3]) return option
  } catch {
    // Unavailable storage should not affect the card.
  }
  return undefined
}

watch([() => props.content, () => props.textOnly, () => props.selectionKey], ([content, textOnly, key], previous) => {
  if (textOnly) return
  if (key !== previous?.[2]) {
    surface.value = null
    selection.value = undefined
    appendFeedback.value = undefined
  }
  const next = parseAssistantA2ui(content)
  invalidUpdate.value = next.invalidUpdate
  if (!next.surface) return
  const current = next.surface.id === surface.value?.id ? selection.value : undefined
  const updated = current && next.surface.options.get(current.id)
  if (!current || !updated || updated.text !== current.text || updated.optionLabel !== current.optionLabel) {
    selection.value = restoreSelection(key, next.surface)
    appendFeedback.value = undefined
  }
  surface.value = next.surface
}, { immediate: true })

watch([interactive, surface], async ([enabled]) => {
  if (!enabled) appendFeedback.value = undefined
  const active = document.activeElement
  if (!(active instanceof HTMLButtonElement) || !block.value?.contains(active)) return
  await nextTick()
  if ((!active.isConnected || active.disabled) &&
    (document.activeElement === active || document.activeElement === document.body)) {
    block.value?.focus({ preventScroll: true })
  }
})

function select(option: AssistantA2uiSelection) {
  if (!interactive.value || appending.value || !surface.value) return
  const receipt = selection.value?.id === option.id ? undefined : capture()
  selection.value = option
  appendFeedback.value = undefined
  if (receipt) void nextTick(() => highlight(receipt, status.value))
  if (!props.selectionKey) return
  try {
    sessionStorage.setItem(storagePrefix + props.selectionKey, JSON.stringify([
      surface.value.id, option.id, option.optionLabel, option.text,
    ]))
  } catch {
    // The choice remains usable while this card is mounted.
  }
}

async function appendSelection() {
  const selected = selection.value
  if (!interactive.value || !props.append || !selected || appending.value) return
  const owner = props.selectionKey
  appending.value = true
  appendFeedback.value = undefined
  try {
    const added = await props.append(selected.text)
    if (interactive.value && owner === props.selectionKey && selection.value === selected)
      appendFeedback.value = added ? 'added' : 'failed'
  } catch {
    if (interactive.value && owner === props.selectionKey && selection.value === selected)
      appendFeedback.value = 'failed'
  } finally {
    appending.value = false
  }
}
</script>

<template>
  <p v-if="textOnly" class="a2ui-plain" dir="auto">
    {{ readableText || '此回复未提供可阅读的界面内容。可继续请 Agent 用文字说明。' }}
  </p>
  <article v-else ref="block" class="assistant-a2ui" aria-label="助手回复卡片" tabindex="-1">
    <p v-if="invalidUpdate" class="a2ui-notice" role="status">
      <TriangleAlert aria-hidden="true" class="size-4" />
      <span v-if="surface">这次卡片更新无法显示，仍可查看上次有效的内容和依据。</span>
      <span v-else>收到的卡片格式无法显示，可以继续阅读本轮文字。</span>
    </p>
    <Card v-if="surface" :key="`${selectionKey ?? ''}:${surface.id}`" class="a2ui-surface">
      <AssistantA2uiNode
        :node="surface.root"
        :interactive="interactive"
        :selection-busy="appending"
        :selected-id="selection?.id"
        heading="h3"
        outer
        @select="select"
      />
      <div v-if="(interactive && surface.options.size > 0) || selection" class="a2ui-footer">
        <span ref="selection-status" class="a2ui-selection" role="status" :data-feedback="appendFeedback">
          <template v-if="appending">正在加入草稿…</template>
          <span v-else-if="appendFeedback === 'added'" v-workbench-arrival="true" class="inline-flex items-center gap-1"><Check aria-hidden="true" />已加入草稿</span>
          <template v-else-if="appendFeedback === 'failed'">暂时无法加入草稿，请核对当前会话后再试。</template>
          <span v-else-if="selection" :title="selection.optionLabel">已选「<bdi>{{ selection.optionLabel }}</bdi>」</span>
          <template v-else>选择一项后继续讨论</template>
        </span>
        <Button
          v-if="interactive"
          type="button"
          class="a2ui-continue"
          size="xs"
          :disabled="!selection"
          :aria-disabled="appending || undefined"
          :aria-busy="appending || undefined"
          @click="appendSelection"
        >
          继续讨论
          <LoadingIndicator v-if="appending" :active="appending" />
          <ArrowRight v-else aria-hidden="true" />
        </Button>
      </div>
    </Card>
  </article>
</template>

<style scoped>
.a2ui-plain {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.assistant-a2ui {
  --a2ui-foreground: var(--foreground, var(--brand-color-text));
  --a2ui-muted: var(--muted-foreground, var(--brand-color-text-secondary));
  --a2ui-border: var(--border, var(--yss-colors-border));
  --a2ui-input-border: var(--input, var(--yss-colors-border-control));
  --a2ui-focus: #604b92;
  --a2ui-accent: #eee9fa;
  --a2ui-surface: var(--workbench-glass-card);
  --a2ui-tint: #f2eefa;
  --a2ui-ease: var(--workbench-motion-ease, ease-out);
  container: assistant-card / inline-size;
  width: 100%;
  min-width: 0;
}
.assistant-a2ui:focus-visible,
.a2ui-continue:focus-visible {
  outline: 2px solid var(--a2ui-focus);
  outline-offset: 2px;
}
.a2ui-surface {
  gap: 15px;
  min-width: 0;
  padding: 16px 18px;
  border: 1px solid var(--a2ui-border);
  border-radius: var(--brand-border-radius-lg);
  background: linear-gradient(145deg, var(--a2ui-tint), transparent 62%), var(--a2ui-surface);
  color: var(--a2ui-foreground);
  box-shadow: inset 0 1px 0 #ffffffc9, 0 8px 24px -18px #432d7860;
}
.a2ui-footer {
  display: flex;
  align-items: center;
  gap: 8px 12px;
  padding-block-start: 11px;
  border-block-start: 1px solid var(--a2ui-border);
}
.a2ui-selection {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 5px;
  min-width: 0;
  color: var(--a2ui-muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.a2ui-selection > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.a2ui-selection > svg { flex: none; width: 14px; height: 14px; }
.a2ui-selection[data-feedback='added'] { color: #23664f; }
.a2ui-selection[data-feedback='failed'] { color: var(--destructive, var(--yss-colors-error-text)); }
.a2ui-continue {
  flex: none;
  height: 26px;
  min-height: 26px;
  padding-inline: 10px;
  border-radius: 7px;
  background: var(--a2ui-focus);
  color: var(--primary-foreground, var(--yss-color-on-primary));
  font-size: 12px;
}
.a2ui-continue:hover:not(:disabled, [aria-disabled='true']) { background: #503a82; }
.a2ui-continue[aria-busy='true'] { opacity: .78; cursor: progress; }
@media (prefers-reduced-motion: no-preference) {
  .a2ui-continue > svg { transition: translate 160ms var(--a2ui-ease); }
  .a2ui-continue:hover:not(:disabled, [aria-busy='true']) > svg { translate: 2px 0; }
  .a2ui-selection[data-feedback='added'] > svg { animation: a2ui-confirm 200ms var(--a2ui-ease); }
}
@keyframes a2ui-confirm {
  from { opacity: 0; scale: .62; }
}
.a2ui-notice {
  display: flex;
  align-items: baseline;
  gap: 6px;
  color: var(--destructive, var(--yss-colors-error-text));
  font-size: 12px;
  overflow-wrap: anywhere;
}
.a2ui-notice svg {
  flex: none;
  align-self: start;
}
.a2ui-notice + .a2ui-surface {
  margin-block-start: 8px;
}
@media (max-width: 720px), (any-pointer: coarse) {
  .a2ui-continue {
    min-width: 44px;
    min-height: 44px;
  }
}
@media (max-width: 720px) {
  .a2ui-surface {
    padding-inline: 12px;
  }
}
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active) {
  .a2ui-surface { background: var(--card, var(--brand-color-bg-container)); box-shadow: none; }
}
@media (forced-colors: active) {
  .assistant-a2ui:focus-visible,
  .a2ui-continue:focus-visible {
    outline-color: Highlight;
  }
  .a2ui-continue { border: 1px solid ButtonText; }
}
</style>

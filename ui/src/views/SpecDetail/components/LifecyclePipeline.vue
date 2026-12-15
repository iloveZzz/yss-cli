<script setup lang="ts">
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { ChevronDown, Layers } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { Stage } from '@/services/workbench'
import type { LifecyclePipelineNode } from './lifecycle-stage-meta'

const props = defineProps<{
  nodes: LifecyclePipelineNode[]
  selectedStage?: Stage
  completion?: { completed: number; total: number } | null
  ariaLabel?: string
}>()
const emit = defineEmits<{ select: [stage: Stage]; clear: [] }>()
const selected = computed(() => props.nodes.find(node => node.stage === props.selectedStage))
const detail = useTemplateRef<HTMLElement>('stage-detail')
const list = useTemplateRef<HTMLElement>('stage-list')

function toggle(open: boolean) {
  if (open) emit('select', 'spec')
  else emit('clear')
}
function move(event: KeyboardEvent, index: number) {
  const size = props.nodes.length
  const next = { Home: 0, End: size - 1, ArrowRight: (index + 1) % size, ArrowLeft: (index + size - 1) % size }
  if (!Object.hasOwn(next, event.key)) return
  event.preventDefault()
  const position = next[event.key as keyof typeof next]
  const node = props.nodes[position]
  if (node) {
    emit('select', node.stage)
    list.value?.querySelectorAll('button')[position]?.focus({ preventScroll: true })
  }
}
watch([() => selected.value?.stage, detail], async ([stage, el], _, onCleanup) => {
  if (!stage || !el) return
  let frame = 0
  onCleanup(() => cancelAnimationFrame(frame))
  await nextTick()
  frame = requestAnimationFrame(() => {
    if (el.isConnected && selected.value?.stage === stage) el.scrollIntoView({ block: 'nearest' })
  })
}, { flush: 'post', immediate: true })
</script>

<template>
  <Collapsible class="stage-evidence" :open="!!selected" :aria-label="ariaLabel || '生命周期阶段流程'" @update:open="toggle">
    <CollapsibleTrigger as-child>
      <Button variant="ghost" type="button" class="stage-trigger">
        <Layers aria-hidden="true" />全流程 {{ nodes.length }} 阶段 · 查看依据
        <small v-if="completion?.total" class="text-muted-foreground">已完成 {{ completion.completed }}/{{ completion.total }}</small>
        <ChevronDown aria-hidden="true" class="ml-auto" :class="{ 'rotate-180': selected }" />
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent class="stage-content">
      <div ref="stage-list" class="stage-list" role="group" aria-label="选择阶段">
        <Button v-for="(node, index) in nodes" :key="node.stage" variant="outline" type="button"
          :data-stage="node.stage" :aria-pressed="node.stage === selectedStage"
          @keydown="move($event, index)" @click="emit('select', node.stage)">
          {{ node.label }}
          <small>{{ node.stateLabel }}</small>
        </Button>
      </div>
      <div v-if="selected" ref="stage-detail" class="stage-detail" aria-live="polite">
        <strong>{{ selected.label }} · {{ selected.stateLabel }}</strong>
        <p v-if="selected.hint">{{ selected.hint }}</p>
        <slot :stage="selected.stage" />
      </div>
    </CollapsibleContent>
  </Collapsible>
</template>

<style scoped>
.stage-evidence {
  min-width: 0;
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--workbench-glass-card, var(--brand-color-bg-container));
}
.stage-evidence .stage-trigger {
  width: 100%;
  min-height: 44px;
  height: auto;
  flex-wrap: wrap;
  justify-content: flex-start;
  padding: 9px 16px;
  white-space: normal;
}
.stage-content { padding: 0 16px 14px; }
.stage-list { display: flex; flex-wrap: wrap; gap: 6px; }
.stage-list button[data-slot] {
  flex: 1 1 84px;
  min-width: 0;
  height: auto;
  flex-direction: column;
  gap: 4px;
  padding: 8px 4px;
  white-space: normal;
  overflow-wrap: anywhere;
}
.stage-list button[aria-pressed=true] {
  background: var(--yss-colors-primary-bg);
  color: var(--yss-color-primary-control);
}
.stage-detail {
  background: var(--brand-color-fill-secondary);
  border-radius: 8px;
  margin-top: 12px;
  padding: 10px 14px;
  overflow-wrap: anywhere;
}
.stage-detail p { margin-top: 4px; color: var(--brand-color-text-secondary); font-size: 12px; }
</style>

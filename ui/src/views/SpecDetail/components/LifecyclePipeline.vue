<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock,
  Loader2,
  MinusCircle,
  Sparkles,
} from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import type { Stage } from '@/services/workbench'
import {
  LIFECYCLE_PHASES,
  type LifecyclePipelineNode,
  type PipelineNodeTone,
} from './lifecycle-stage-meta'

const props = withDefaults(defineProps<{
  nodes: LifecyclePipelineNode[]
  selectedStage?: Stage
  referenceMode?: boolean
  completion?: { completed: number; total: number } | null
  allowClearSelection?: boolean
  ariaLabel?: string
}>(), {
  referenceMode: false,
  allowClearSelection: false,
  ariaLabel: '生命周期阶段流程',
})

const emit = defineEmits<{
  select: [stage: Stage]
  clear: []
}>()

const container = useTemplateRef<HTMLElement>('pipeline-root')

const nodeMap = computed(() => new Map(props.nodes.map((node) => [node.stage, node])))

const phaseGroups = computed(() =>
  LIFECYCLE_PHASES.map((phase) => ({
    ...phase,
    items: phase.stages
      .map((stage) => nodeMap.value.get(stage))
      .filter((item): item is LifecyclePipelineNode => Boolean(item)),
  })),
)

const orderedStages = computed(() =>
  phaseGroups.value.flatMap((group) => group.items.map((item) => item.stage)),
)

const completionPercent = computed(() => {
  if (!props.completion || props.completion.total <= 0) return null
  return Math.round((props.completion.completed / props.completion.total) * 100)
})

function isConnectorActive(stage: Stage, indexInAll: number) {
  if (indexInAll <= 0) return false
  const prevStage = orderedStages.value[indexInAll - 1]
  if (!prevStage) return false
  const prev = nodeMap.value.get(prevStage)
  return prev?.tone === 'done'
}

function handleKeydown(event: KeyboardEvent, currentStage: Stage) {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'Home' && event.key !== 'End') {
    return
  }
  const list = orderedStages.value
  const index = list.indexOf(currentStage)
  if (index === -1) return
  let nextIndex = index
  if (event.key === 'ArrowRight') nextIndex = (index + 1) % list.length
  else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + list.length) % list.length
  else if (event.key === 'Home') nextIndex = 0
  else if (event.key === 'End') nextIndex = list.length - 1

  event.preventDefault()
  const nextStage = list[nextIndex]
  if (!nextStage) return
  emit('select', nextStage)
  const button = container.value?.querySelector<HTMLButtonElement>(`button[data-stage="${nextStage}"]`)
  button?.focus()
}

function iconFor(tone: PipelineNodeTone) {
  switch (tone) {
    case 'done':
      return CheckCircle2
    case 'doing':
      return Loader2
    case 'blocked':
      return AlertTriangle
    case 'attention':
      return Clock
    case 'skipped':
      return MinusCircle
    case 'reference':
      return Sparkles
    default:
      return Circle
  }
}
</script>

<template>
  <section
    ref="pipeline-root"
    class="lifecycle-pipeline"
    data-glass-surface=""
    :aria-label="ariaLabel"
  >
    <div class="pipeline-header">
      <div class="pipeline-header-left">
        <span class="pipeline-kicker">全流程 8 阶段</span>
        <Badge v-if="referenceMode" variant="outline" class="pipeline-mode-badge is-reference">
          未开启本轮跟踪 · 显示规格参考线索
        </Badge>
        <Badge v-else-if="completion && completion.total > 0" variant="secondary" class="pipeline-mode-badge">
          适用阶段 {{ completion.completed }} / {{ completion.total }}
        </Badge>
      </div>
      <div class="pipeline-header-right">
        <div v-if="!referenceMode && completionPercent !== null" class="pipeline-progress-inline">
          <Progress
            :model-value="completionPercent"
            :get-value-label="() => '阶段完成度'"
            :get-value-text="() => `${completionPercent}%`"
            class="pipeline-progress-bar"
          />
          <span class="pipeline-progress-pct tabular-nums">{{ completionPercent }}%</span>
        </div>
        <button
          v-if="allowClearSelection && selectedStage"
          type="button"
          class="pipeline-reset-btn"
          @click="emit('clear')"
        >
          查看全部阶段
        </button>
      </div>
    </div>

    <div class="pipeline-phases" role="group" :aria-label="ariaLabel">
      <div
        v-for="(group, groupIdx) in phaseGroups"
        :key="group.id"
        class="pipeline-phase"
        :class="`phase-${group.id}`"
      >
        <div class="phase-header">
          <span class="phase-index">{{ group.index }}</span>
          <strong class="phase-title">{{ group.title }}</strong>
          <span class="phase-subtitle">{{ group.subtitle }}</span>
        </div>

        <ol class="phase-nodes">
          <li
            v-for="(node, localIdx) in group.items"
            :key="node.stage"
            class="phase-node-item"
          >
            <span
              v-if="localIdx > 0"
              class="node-connector"
              :class="{ active: isConnectorActive(node.stage, (groupIdx === 0 ? 0 : 5) + localIdx) }"
              aria-hidden="true"
            />
            <button
              type="button"
              class="node-card"
              :class="[
                `tone-${node.tone}`,
                {
                  selected: selectedStage === node.stage,
                  reference: node.isReference,
                  inapplicable: node.applicable === false,
                },
              ]"
              :data-stage="node.stage"
              :aria-pressed="selectedStage === node.stage"
              :title="node.hint || `${node.label} · ${node.stateLabel}`"
              @click="emit('select', node.stage)"
              @keydown="handleKeydown($event, node.stage)"
            >
              <span class="node-top">
                <component
                  :is="iconFor(node.tone)"
                  :size="15"
                  class="node-icon"
                  :class="{ spinning: node.tone === 'doing' }"
                  aria-hidden="true"
                />
                <span v-if="node.badge" class="node-badge">{{ node.badge }}</span>
              </span>
              <span class="node-label">{{ node.label }}</span>
              <span class="node-state">{{ node.stateLabel }}</span>
              <span v-if="selectedStage === node.stage" class="node-pointer" aria-hidden="true" />
            </button>
          </li>
        </ol>
      </div>
    </div>
  </section>
</template>

<style scoped>
.lifecycle-pipeline {
  border: 1px solid var(--yss-colors-border);
  border-radius: 12px;
  background: var(--workbench-glass-card, #fff);
  padding: 14px 16px 16px;
  min-width: 0;
}

.pipeline-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin-bottom: 12px;
}

.pipeline-header-left,
.pipeline-header-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pipeline-kicker {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}

.pipeline-mode-badge {
  font-size: 11px;
  font-weight: 500;
}

.pipeline-mode-badge.is-reference {
  border-style: dashed;
  color: var(--brand-color-text-secondary);
  background: #f8f9fc;
}

.pipeline-progress-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.pipeline-progress-bar {
  inline-size: 88px;
  block-size: 6px;
}

.pipeline-progress-pct {
  font-size: 12px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}

.pipeline-reset-btn {
  border: 0;
  background: transparent;
  padding: 2px 6px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--yss-color-primary-control);
  cursor: pointer;
}

.pipeline-reset-btn:hover {
  background: var(--yss-colors-primary-bg);
}

.pipeline-phases {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 3fr);
  gap: 12px;
  min-width: 0;
}

.pipeline-phase {
  border-radius: 10px;
  background: #f7f8fb;
  border: 1px solid #ebedf2;
  padding: 10px 10px 12px;
  min-width: 0;
}

.phase-header {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-bottom: 9px;
  padding: 0 2px;
  min-width: 0;
}

.phase-index {
  font-size: 10.5px;
  font-weight: 700;
  color: var(--yss-color-primary-control);
  background: var(--yss-colors-primary-bg);
  padding: 1px 5px;
  border-radius: 4px;
  line-height: 1.4;
  flex-shrink: 0;
}

.phase-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
  white-space: nowrap;
}

.phase-subtitle {
  font-size: 11px;
  color: var(--brand-color-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.phase-nodes {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
}

.phase-define .phase-nodes {
  grid-template-columns: repeat(5, minmax(0, 1fr));
}

.phase-deliver .phase-nodes {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.phase-node-item {
  position: relative;
  display: flex;
  min-width: 0;
}

.node-connector {
  position: absolute;
  left: -7px;
  top: 22px;
  width: 8px;
  height: 2px;
  background: #d5dae3;
  pointer-events: none;
  z-index: 0;
}

.node-connector.active {
  background: #278064;
}

.node-card {
  position: relative;
  z-index: 1;
  width: 100%;
  min-width: 0;
  min-height: 76px;
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid var(--yss-colors-border);
  background: #fff;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--workbench-motion-fast, 130ms) ease,
    background-color var(--workbench-motion-fast, 130ms) ease,
    box-shadow var(--workbench-motion-fast, 130ms) ease,
    transform var(--workbench-motion-fast, 130ms) ease;
}

.node-card:hover {
  border-color: #b7c6eb;
  background: #fbfcff;
  transform: translateY(-1px);
}

.node-card:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: 2px;
}

.node-card.reference {
  border-style: dashed;
}

.node-card.inapplicable {
  background: #f5f6f8;
  opacity: 0.78;
}

.node-card.selected {
  border-style: solid;
  border-color: var(--yss-color-primary-control);
  background: #f2f6ff;
  box-shadow: 0 0 0 2px rgb(62 106 225 / 14%);
}

.node-top {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.node-icon {
  flex-shrink: 0;
}

.node-card.tone-done .node-icon {
  color: #278064;
}

.node-card.tone-doing .node-icon {
  color: #3e6ae1;
}

.node-card.tone-blocked .node-icon {
  color: #bd3037;
}

.node-card.tone-attention .node-icon {
  color: #b5650c;
}

.node-card.tone-reference .node-icon {
  color: #3e6ae1;
}

.node-card.tone-skipped .node-icon,
.node-card.tone-pending .node-icon {
  color: #9ba2ae;
}

.node-badge {
  font-size: 10px;
  line-height: 1.25;
  padding: 1px 5px;
  border-radius: 999px;
  background: #eef1f7;
  color: #4d5562;
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}

.node-card.tone-done .node-badge {
  background: #e6f5ef;
  color: #1f6b53;
}

.node-card.tone-doing .node-badge {
  background: #e9f0ff;
  color: #2d54c0;
}

.node-card.tone-blocked .node-badge {
  background: #fdecec;
  color: #a8282f;
}

.node-card.tone-attention .node-badge {
  background: #fff3e2;
  color: #9b5a0e;
}

.node-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.node-state {
  font-size: 11px;
  line-height: 1.35;
  color: var(--brand-color-text-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.node-card.tone-done .node-state {
  color: #23745a;
}

.node-card.tone-doing .node-state {
  color: #315dcf;
}

.node-card.tone-blocked .node-state {
  color: #b42c33;
}

.node-card.tone-attention .node-state {
  color: #9b5a0e;
}

.node-pointer {
  position: absolute;
  bottom: -6px;
  left: 50%;
  width: 9px;
  height: 9px;
  background: #f2f6ff;
  border-right: 1px solid var(--yss-color-primary-control);
  border-bottom: 1px solid var(--yss-color-primary-control);
  transform: translateX(-50%) rotate(45deg);
}

.spinning {
  animation: lifecycle-spin 2.4s linear infinite;
}

@keyframes lifecycle-spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .node-card,
  .spinning {
    animation: none;
    transition: none;
  }
  .node-card:hover {
    transform: none;
  }
}

@media (width < 1120px) {
  .pipeline-phases {
    grid-template-columns: minmax(0, 1fr);
  }
  .phase-subtitle {
    display: inline;
  }
}

@media (width < 680px) {
  .phase-define .phase-nodes,
  .phase-deliver .phase-nodes {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .node-connector,
  .node-pointer {
    display: none;
  }
}
</style>

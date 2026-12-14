<script lang="ts">
import {
  createLibrary,
  defineAction,
  defineComponent as defineOpenUiComponent,
  useTriggerAction,
} from '@openuidev/vue-lang'
import { Copy } from '@lucide/vue'
import { computed, defineComponent, h, inject, ref, type InjectionKey, type PropType, type Ref } from 'vue'
import { Button } from '@/components/ui/button'
import OpenUiSceneHost from '@/components/openui/OpenUiSceneHost.vue'
import {
  TRACE_DIAGNOSIS_CATEGORY_LABELS,
  TRACE_DIAGNOSIS_OPENUI_ACTION,
  traceDiagnosisActionSchema,
  traceDiagnosisComponentSchemas,
  type AnchoredTraceFinding,
  type TraceDiagnosisCategory,
  type TraceDiagnosisFacts,
} from '@/services/workbench-trace-diagnosis'

export type TraceDiagnosisAction =
  | { kind: 'locate_step'; stepId: string }
  | { kind: 'fill_draft'; text: string }
  | { kind: 'send_fix_turn'; text: string }
  | { kind: 'copy_summary'; text: string }

export interface TraceDiagnosisHostContext {
  facts: Readonly<Ref<TraceDiagnosisFacts | undefined>>
  canFillDraft: Readonly<Ref<boolean>>
  canSendFixTurn: Readonly<Ref<boolean>>
  sendingFix: Readonly<Ref<boolean>>
}

export const traceDiagnosisHostKey: InjectionKey<TraceDiagnosisHostContext> = Symbol('bot-trace-diagnosis')

const hostAction = defineAction({
  name: TRACE_DIAGNOSIS_OPENUI_ACTION,
  description: 'Locate trace step on waterfall or fill/send fix instruction.',
  params: traceDiagnosisActionSchema as unknown as Parameters<typeof defineAction>[0]['params'],
})

function useDiagnosisDispatch() {
  const trigger = useTriggerAction()
  return (value: TraceDiagnosisAction) => {
    void trigger('', undefined, {
      steps: [{ type: 'custom_action', name: hostAction.name, params: value }],
    })
  }
}

function compactMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`
  return `${ms}ms`
}

function stateDotClass(state: string, isPolicyBlock: boolean): string {
  if (isPolicyBlock || state === 'denied') return 'bg-amber-500'
  if (state === 'failed') return 'bg-destructive'
  return 'bg-emerald-500/80'
}

const SummaryView = defineComponent({
  props: {
    category: { type: String as PropType<TraceDiagnosisCategory>, required: true },
    findings: { type: Array as PropType<AnchoredTraceFinding[]>, required: true },
  },
  setup(props) {
    const ctx = inject(traceDiagnosisHostKey)!
    const dispatch = useDiagnosisDispatch()
    const stepById = computed(() => new Map((ctx.facts.value?.steps ?? []).map(s => [s.id, s])))
    return () => h('section', { class: 'openui-card space-y-1.5 text-xs', 'data-openui-primitive': 'TraceDiagnosisSummary' }, [
      h('div', { class: 'flex items-center justify-between gap-2' }, [
        h('strong', { class: 'text-foreground font-semibold' }, TRACE_DIAGNOSIS_CATEGORY_LABELS[props.category] ?? '诊断结论'),
        h('span', { class: 'text-[11px] text-muted-foreground shrink-0' }, '模型归因'),
      ]),
      props.findings.length
        ? h('ul', { class: 'space-y-1.5' }, props.findings.map((finding, idx) =>
            h('li', { key: idx, class: 'space-y-1' }, [
              h('p', { class: 'text-foreground leading-snug' }, finding.text),
              h('div', { class: 'flex flex-wrap gap-1' }, finding.stepIds.map(stepId => {
                const step = stepById.value.get(stepId)
                const shortTitle = step ? step.title.replace(/^执行命令\s*·\s*/, '').slice(0, 22) : stepId.slice(0, 8)
                return h('button', {
                  key: stepId,
                  type: 'button',
                  class: 'inline-flex h-5 max-w-full items-center gap-1 rounded border border-border/80 bg-muted/40 px-1.5 text-[11px] text-foreground hover:bg-accent transition-colors tabular-nums',
                  title: step ? `${step.title} (${step.durationMs}ms)` : stepId,
                  onClick: () => dispatch({ kind: 'locate_step', stepId }),
                }, [
                  step ? h('span', { class: `h-1.5 w-1.5 rounded-full shrink-0 ${stateDotClass(step.state, step.isPolicyBlock)}` }) : null,
                  h('span', { class: 'truncate' }, shortTitle),
                  step ? h('span', { class: 'text-muted-foreground shrink-0' }, compactMs(step.durationMs)) : null,
                ])
              })),
            ]),
          ))
        : null,
    ])
  },
})

const CriticalPathView = defineComponent({
  props: {
    stepIds: { type: Array as PropType<string[]>, required: true },
    focusStepId: { type: String as PropType<string | null | undefined>, default: undefined },
  },
  setup(props) {
    const ctx = inject(traceDiagnosisHostKey)!
    const dispatch = useDiagnosisDispatch()
    const steps = computed(() => {
      const byId = new Map((ctx.facts.value?.steps ?? []).map(s => [s.id, s]))
      return props.stepIds.map(id => byId.get(id)).filter((s): s is NonNullable<typeof s> => !!s)
    })
    return () => h('section', { class: 'openui-card space-y-1 text-xs', 'data-openui-primitive': 'CriticalPathSteps' }, [
      h('div', { class: 'flex items-center justify-between text-[11px] text-muted-foreground' }, [
        h('strong', { class: 'text-foreground font-medium text-xs' }, '关键路径'),
        h('span', { class: 'tabular-nums' }, `${steps.value.length} 步`),
      ]),
      h('ul', { class: 'divide-y divide-border/50' }, steps.value.map(step =>
        h('li', { key: step.id }, [
          h('button', {
            type: 'button',
            class: `w-full py-1 px-1 flex items-center gap-1.5 text-left rounded hover:bg-accent/60 transition-colors ${step.id === props.focusStepId ? 'bg-accent font-medium' : ''}`,
            title: `${step.title} · ${step.state} · ${step.durationMs}ms`,
            onClick: () => dispatch({ kind: 'locate_step', stepId: step.id }),
          }, [
            h('span', { class: `h-1.5 w-1.5 rounded-full shrink-0 ${stateDotClass(step.state, step.isPolicyBlock)}` }),
            h('span', { class: 'min-w-0 flex-1 truncate text-foreground' }, step.title),
            h('span', { class: 'shrink-0 text-[11px] text-muted-foreground tabular-nums' }, compactMs(step.durationMs)),
          ]),
        ]),
      )),
    ])
  },
})

const FailureClusterView = defineComponent({
  props: {
    groupBy: { type: String as PropType<'kind' | 'error' | null | undefined>, default: undefined },
    highlightStepIds: { type: Array as PropType<string[] | null | undefined>, default: undefined },
  },
  setup(props) {
    const ctx = inject(traceDiagnosisHostKey)!
    const dispatch = useDiagnosisDispatch()
    const anomalies = computed(() => {
      const all = ctx.facts.value?.steps ?? []
      return all.filter(s => s.state === 'failed' || s.isPolicyBlock)
    })
    return () => {
      const highlights = new Set(props.highlightStepIds ?? [])
      return h('section', { class: 'openui-card space-y-1 text-xs', 'data-openui-primitive': 'ToolFailureCluster' }, [
        h('strong', { class: 'text-foreground font-medium' }, '异常与拦截'),
        !anomalies.value.length
          ? h('p', { class: 'text-[11px] text-muted-foreground' }, '未观测到工具失败或策略拦截。')
          : h('ul', { class: 'divide-y divide-border/50' }, anomalies.value.slice(0, 12).map(step =>
              h('li', { key: step.id }, [
                h('button', {
                  type: 'button',
                  class: `w-full py-1.5 px-1 text-left rounded hover:bg-accent/60 transition-colors space-y-0.5 ${highlights.has(step.id) ? 'bg-accent font-medium' : ''}`,
                  onClick: () => dispatch({ kind: 'locate_step', stepId: step.id }),
                }, [
                  h('div', { class: 'flex items-center gap-1.5' }, [
                    h('span', {
                      class: step.isPolicyBlock
                        ? 'shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[10px] font-medium text-amber-800 dark:text-amber-300'
                        : 'shrink-0 rounded bg-destructive/15 px-1 py-0.5 text-[10px] font-medium text-destructive',
                    }, step.isPolicyBlock ? '拦截' : '失败'),
                    h('span', { class: 'min-w-0 flex-1 truncate font-medium text-foreground' }, step.title),
                    h('span', { class: 'shrink-0 text-[11px] text-muted-foreground tabular-nums' }, compactMs(step.durationMs)),
                  ]),
                  step.errorSummary ? h('p', { class: 'truncate text-[11px] text-muted-foreground' }, step.errorSummary) : null,
                ]),
              ]),
            )),
      ])
    }
  },
})

const ContextImpactView = defineComponent({
  props: {
    showCompaction: { type: Boolean as PropType<boolean | null | undefined>, default: undefined },
    showReadOnlyTools: { type: Boolean as PropType<boolean | null | undefined>, default: undefined },
  },
  setup() {
    const ctx = inject(traceDiagnosisHostKey)!
    return () => {
      const facts = ctx.facts.value
      if (!facts) return null
      const ratioText = facts.contextUsageRatio != null ? `${Math.round(facts.contextUsageRatio * 100)}%` : '未上报'
      return h('section', { class: 'text-[11px] text-muted-foreground tabular-nums flex flex-wrap items-center gap-x-2 gap-y-0.5', 'data-openui-primitive': 'ContextImpactCard' }, [
        h('span', { class: 'text-foreground font-medium' }, `宿主 ${facts.host}`),
        h('span', `上下文 ${ratioText}`),
        h('span', { class: facts.hostCompacted ? 'text-amber-700 font-medium' : '' }, `压缩 ${facts.hostCompacted ? '已触发' : '未触发'}`),
      ])
    }
  },
})

const ActionSuggestionsView = defineComponent({
  props: {
    items: { type: Array as PropType<string[]>, required: true },
  },
  setup(props) {
    const ctx = inject(traceDiagnosisHostKey)!
    const dispatch = useDiagnosisDispatch()
    const confirmingIndex = ref<number | null>(null)
    return () => {
      if (!props.items.length || ctx.facts.value?.restrictedProjectAccess) return null
      return h('section', { class: 'openui-card space-y-1.5 text-xs', 'data-openui-primitive': 'TraceActionSuggestions' }, [
        h('strong', { class: 'text-foreground font-medium' }, '修复建议'),
        h('ul', { class: 'space-y-1.5' }, props.items.slice(0, 2).map((text, idx) =>
          h('li', { key: idx, class: 'rounded border border-border/70 bg-muted/20 px-2 py-1.5 space-y-1.5' }, [
            h('p', { class: 'text-foreground leading-snug' }, text),
            h('div', { class: 'flex flex-wrap items-center gap-1.5' }, [
              ctx.canFillDraft.value
                ? h(Button, {
                    size: 'xs',
                    variant: 'outline',
                    type: 'button',
                    class: 'font-normal',
                    onClick: () => dispatch({ kind: 'fill_draft', text }),
                  }, () => '填入草稿')
                : null,
              ctx.canSendFixTurn.value
                ? h(Button, {
                    size: 'xs',
                    variant: confirmingIndex.value === idx ? 'destructive' : 'secondary',
                    type: 'button',
                    class: 'font-normal',
                    disabled: ctx.sendingFix.value,
                    onClick: () => {
                      if (confirmingIndex.value !== idx) {
                        confirmingIndex.value = idx
                        return
                      }
                      confirmingIndex.value = null
                      dispatch({ kind: 'send_fix_turn', text })
                    },
                  }, () => confirmingIndex.value === idx ? '确认发送' : '发起修复')
                : null,
              confirmingIndex.value === idx
                ? h(Button, {
                    size: 'xs',
                    variant: 'ghost',
                    type: 'button',
                    onClick: () => { confirmingIndex.value = null },
                  }, () => '取消')
                : null,
              h(Button, {
                size: 'icon-xs',
                variant: 'ghost',
                type: 'button',
                class: 'ml-auto text-muted-foreground hover:text-foreground',
                title: '复制建议',
                'aria-label': '复制建议',
                onClick: () => dispatch({ kind: 'copy_summary', text }),
              }, () => h(Copy, { size: 12 })),
            ]),
          ]),
        )),
      ])
    }
  },
})

const library = createLibrary({
  root: 'TraceDiagnosisBoard',
  actions: [hostAction],
  components: [
    defineOpenUiComponent({
      name: 'TraceDiagnosisBoard',
      description: 'Ordered trace diagnosis primitives',
      props: traceDiagnosisComponentSchemas.TraceDiagnosisBoard as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => h('div', { class: 'grid grid-cols-1 gap-(--openui-gap)' }, (props.props as { children: unknown[] }).children.map((child, idx) =>
        h('div', { key: idx }, [props.renderNode(child)]),
      )),
    }),
    defineOpenUiComponent({
      name: 'TraceDiagnosisSummary',
      description: 'Anchored root-cause summary',
      props: traceDiagnosisComponentSchemas.TraceDiagnosisSummary as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { category: TraceDiagnosisCategory; findings: AnchoredTraceFinding[] }
        return h(SummaryView, { category: p.category, findings: p.findings })
      },
    }),
    defineOpenUiComponent({
      name: 'CriticalPathSteps',
      description: 'Key slow or failing steps',
      props: traceDiagnosisComponentSchemas.CriticalPathSteps as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { stepIds: string[]; focusStepId?: string | null }
        return h(CriticalPathView, { stepIds: p.stepIds, focusStepId: p.focusStepId })
      },
    }),
    defineOpenUiComponent({
      name: 'ToolFailureCluster',
      description: 'Clustered tool errors and policy blocks',
      props: traceDiagnosisComponentSchemas.ToolFailureCluster as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { groupBy?: 'kind' | 'error' | null; highlightStepIds?: string[] | null }
        return h(FailureClusterView, { groupBy: p.groupBy, highlightStepIds: p.highlightStepIds })
      },
    }),
    defineOpenUiComponent({
      name: 'ContextImpactCard',
      description: 'Context watermark and compaction card',
      props: traceDiagnosisComponentSchemas.ContextImpactCard as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { showCompaction?: boolean | null; showReadOnlyTools?: boolean | null }
        return h(ContextImpactView, { showCompaction: p.showCompaction, showReadOnlyTools: p.showReadOnlyTools })
      },
    }),
    defineOpenUiComponent({
      name: 'TraceActionSuggestions',
      description: 'Sanitized follow-up fix suggestions',
      props: traceDiagnosisComponentSchemas.TraceActionSuggestions as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => h(ActionSuggestionsView, { items: (props.props as { items: string[] }).items }),
    }),
  ],
})
</script>

<script setup lang="ts">
defineProps<{
  program: string
  streaming: boolean
}>()
const emit = defineEmits<{ failure: []; action: [value: TraceDiagnosisAction] }>()
</script>

<template>
  <OpenUiSceneHost
    :library="library"
    :program="program"
    :streaming="streaming"
    :action-name="TRACE_DIAGNOSIS_OPENUI_ACTION"
    @failure="emit('failure')"
    @action="params => emit('action', params as unknown as TraceDiagnosisAction)"
  />
</template>

<script lang="ts">
import {
  createLibrary,
  defineAction,
  defineComponent as defineOpenUiComponent,
  useTriggerAction,
} from '@openuidev/vue-lang'
import { computed, defineComponent, h, inject, type InjectionKey, type PropType, type Ref } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import OpenUiSceneHost from '@/components/openui/OpenUiSceneHost.vue'
import {
  PORTFOLIO_OPENUI_ACTION,
  PORTFOLIO_REASON_LABELS,
  portfolioOpenUiActionSchema,
  portfolioOpenUiComponentSchemas,
  type PortfolioFacts,
  type PortfolioFilterMode,
  type PortfolioReasonCode,
} from '@/services/workbench-portfolio-analysis'

export type PortfolioViewAction =
  | { kind: 'open_spec'; specId: string; source: 'local' | 'team' }
  | { kind: 'open_spec_clauses'; specId: string; source: 'local' | 'team'; clauseId?: string }
  | { kind: 'open_spec_analysis'; specId: string; source: 'local' | 'team' }
  | { kind: 'filter_project'; projectId: string }
  | { kind: 'suggestion'; text: string }
  | { kind: 'open_fixed_clauses' }

export interface PortfolioHostContext {
  facts: Readonly<Ref<PortfolioFacts | undefined>>
  allowSuggestions: Readonly<Ref<boolean>>
}

export const portfolioHostKey: InjectionKey<PortfolioHostContext> = Symbol('spec-portfolio-openui')

const hostAction = defineAction({
  name: PORTFOLIO_OPENUI_ACTION,
  description: 'Present a verified cross-Spec navigation or filter action.',
  params: portfolioOpenUiActionSchema as unknown as Parameters<typeof defineAction>[0]['params'],
})

function usePortfolioDispatch() {
  const trigger = useTriggerAction()
  return (value: PortfolioViewAction) => {
    void trigger('', undefined, {
      steps: [{ type: 'custom_action', name: hostAction.name, params: value }],
    })
  }
}

const SummaryView = defineComponent({
  props: {
    reason: { type: String as PropType<PortfolioReasonCode>, required: true },
    projectIds: { type: Array as PropType<string[] | null | undefined>, default: undefined },
    specIds: { type: Array as PropType<string[] | null | undefined>, default: undefined },
  },
  setup(props) {
    const ctx = inject(portfolioHostKey)!
    const dispatch = usePortfolioDispatch()
    return () => {
      const facts = ctx.facts.value
      if (!facts) return null
      const focusedProjects = (props.projectIds ?? [])
        .map(id => facts.projects.find(p => p.id === id))
        .filter((p): p is NonNullable<typeof p> => !!p)
      return h('section', { class: 'rounded-md border border-border bg-card px-3 py-2.5 space-y-1.5 text-xs', 'data-openui-primitive': 'PortfolioSummaryCallout' }, [
        h('div', { class: 'flex flex-wrap items-center justify-between gap-2' }, [
          h('strong', { class: 'font-semibold text-foreground' }, PORTFOLIO_REASON_LABELS[props.reason] ?? '跨 Spec 态势要点'),
          h('div', { class: 'flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums' }, [
            facts.truncated
              ? h('span', `聚焦前 ${facts.analyzedSpecsCount} / ${facts.totalVisibleSpecs} 份`)
              : h('span', `共 ${facts.totalVisibleSpecs} 份 Spec`),
            facts.offlineTeamPendingCount > 0
              ? h('span', { class: 'text-amber-700' }, `离线待核对 ${facts.offlineTeamPendingCount}`)
              : null,
          ]),
        ]),
        focusedProjects.length
          ? h('div', { class: 'flex flex-wrap items-center gap-1' }, focusedProjects.map(p =>
              h(Button, {
                key: p.id,
                size: 'sm',
                variant: 'outline',
                type: 'button',
                class: 'h-6 px-2 text-[11px]',
                onClick: () => dispatch({ kind: 'filter_project', projectId: p.id }),
              }, () => `${p.name}（阻塞 ${p.blockedSpecCount}/${p.specCount}）`),
            ))
          : null,
        facts.truncated
          ? h('button', {
              type: 'button',
              class: 'text-[11px] text-primary hover:underline',
              onClick: () => dispatch({ kind: 'open_fixed_clauses' }),
            }, '打开固定统计视图查看全部 Spec')
          : null,
      ])
    }
  },
})

const SpecRiskTableView = defineComponent({
  props: {
    projectId: { type: String as PropType<string | null | undefined>, default: undefined },
    filterMode: { type: String as PropType<PortfolioFilterMode | null | undefined>, default: undefined },
    highlightSpecIds: { type: Array as PropType<string[] | null | undefined>, default: undefined },
  },
  setup(props) {
    const ctx = inject(portfolioHostKey)!
    const dispatch = usePortfolioDispatch()
    const rows = computed(() => {
      const all = ctx.facts.value?.specs ?? []
      return all.filter(s => {
        if (props.projectId && s.projectId !== props.projectId) return false
        if (props.filterMode === 'blocked') return s.acBlocked > 0
        if (props.filterMode === 'drifted') return s.driftedCount > 0
        if (props.filterMode === 'oq_impacted') return s.oqOpenCount > 0
        return true
      })
    })
    return () => {
      const highlights = new Set(props.highlightSpecIds ?? [])
      return h('section', { class: 'rounded-md border border-border bg-card px-3 py-2.5 space-y-1.5', 'data-openui-primitive': 'SpecRiskTable' }, [
        h('div', { class: 'flex items-center justify-between gap-2 text-xs' }, [
          h('strong', { class: 'font-semibold' }, '风险 Spec 清单'),
          h('span', { class: 'text-[11px] text-muted-foreground tabular-nums' }, `${rows.value.length} 份`),
        ]),
        !rows.value.length
          ? h('p', { class: 'text-xs text-muted-foreground' }, '当前筛选条件下没有符合风险条件的 Spec。')
          : h('div', { class: 'overflow-x-auto' }, [
              h('table', { class: 'w-full text-xs border-collapse' }, [
                h('thead', [
                  h('tr', { class: 'border-b border-border text-left text-[11px] text-muted-foreground' }, [
                    h('th', { class: 'py-1.5 pr-3 font-medium' }, 'Spec'),
                    h('th', { class: 'py-1.5 pr-3 font-medium' }, '工程'),
                    h('th', { class: 'py-1.5 pr-3 font-medium' }, 'AC'),
                    h('th', { class: 'py-1.5 pr-3 font-medium' }, 'FR / OQ / 漂移'),
                    h('th', { class: 'py-1.5 font-medium text-right' }, '操作'),
                  ]),
                ]),
                h('tbody', rows.value.map(spec =>
                  h('tr', {
                    key: `${spec.source}:${spec.id}`,
                    class: highlights.has(spec.id) ? 'border-b border-border/50 bg-accent/40' : 'border-b border-border/50 last:border-0',
                  }, [
                    h('td', { class: 'py-1.5 pr-3 font-medium' }, [
                      h('span', spec.title),
                      spec.offlinePending ? h('span', { class: 'ml-1 text-[11px] text-amber-700' }, '[离线]') : null,
                    ]),
                    h('td', { class: 'py-1.5 pr-3 text-muted-foreground' }, spec.projectName),
                    h('td', { class: 'py-1.5 pr-3 tabular-nums' }, `${spec.acPassed}/${spec.acTotal} · 待处理 ${spec.acBlocked}`),
                    h('td', { class: 'py-1.5 pr-3 tabular-nums' }, `孤立 ${spec.uncoveredFrCount} · OQ ${spec.oqOpenCount} · 漂移 ${spec.driftedCount}`),
                    h('td', { class: 'py-1.5 text-right whitespace-nowrap space-x-1' }, [
                      h(Button, {
                        size: 'sm',
                        variant: 'outline',
                        type: 'button',
                        class: 'h-6 px-2 text-[11px]',
                        onClick: () => dispatch({ kind: 'open_spec_analysis', specId: spec.id, source: spec.source }),
                      }, () => '研判'),
                      h(Button, {
                        size: 'sm',
                        variant: 'ghost',
                        type: 'button',
                        class: 'h-6 px-2 text-[11px]',
                        onClick: () => dispatch({ kind: 'open_spec_clauses', specId: spec.id, source: spec.source }),
                      }, () => '条款'),
                    ]),
                  ]),
                )),
              ]),
            ]),
      ])
    }
  },
})

const GlobalFrGapView = defineComponent({
  props: {
    projectId: { type: String as PropType<string | null | undefined>, default: undefined },
    onlyUncovered: { type: Boolean as PropType<boolean | null | undefined>, default: undefined },
    onlyDrifted: { type: Boolean as PropType<boolean | null | undefined>, default: undefined },
    onlyOqBlocked: { type: Boolean as PropType<boolean | null | undefined>, default: undefined },
  },
  setup(props) {
    const ctx = inject(portfolioHostKey)!
    const dispatch = usePortfolioDispatch()
    const gaps = computed(() => {
      const all = ctx.facts.value?.frGaps ?? []
      return all.filter(item => {
        if (props.projectId && item.projectId !== props.projectId) return false
        if (props.onlyUncovered && !item.uncovered) return false
        if (props.onlyDrifted && !item.drifted) return false
        if (props.onlyOqBlocked && !item.oqIds.length) return false
        return true
      }).slice(0, 30)
    })
    return () => h('section', { class: 'rounded-md border border-border bg-card px-3 py-2.5 space-y-1.5 text-xs', 'data-openui-primitive': 'GlobalFrGapList' }, [
      h('div', { class: 'flex items-center justify-between gap-2' }, [
        h('strong', { class: 'font-semibold' }, '规则缺口与漂移'),
        h('span', { class: 'text-[11px] text-muted-foreground tabular-nums' }, `${gaps.value.length} 条`),
      ]),
      !gaps.value.length
        ? h('p', { class: 'text-xs text-muted-foreground' }, '无匹配的 FR 缺口或条文漂移。')
        : h('ul', { class: 'divide-y divide-border/50' }, gaps.value.map(item =>
            h('li', { key: `${item.specId}:${item.frId}`, class: 'py-1.5 flex items-center justify-between gap-2' }, [
              h('div', { class: 'min-w-0 flex-1 flex flex-wrap items-center gap-1.5' }, [
                h('code', { class: 'font-semibold shrink-0' }, item.frId),
                h('span', { class: 'truncate font-medium' }, item.frTitle),
                item.uncovered ? h(Badge, { variant: 'destructive', class: 'h-4 px-1 text-[10px]' }, () => '无覆盖') : null,
                item.drifted ? h(Badge, { variant: 'outline', class: 'h-4 px-1 text-[10px]' }, () => '漂移') : null,
                item.oqIds.length ? h(Badge, { variant: 'secondary', class: 'h-4 px-1 text-[10px]' }, () => item.oqIds.join('、')) : null,
                h('span', { class: 'text-[11px] text-muted-foreground truncate' }, `· ${item.specTitle}`),
              ]),
              h(Button, {
                size: 'sm',
                variant: 'ghost',
                type: 'button',
                class: 'h-6 px-2 text-[11px] shrink-0',
                onClick: () => dispatch({ kind: 'open_spec_clauses', specId: item.specId, source: item.source, clauseId: item.frId }),
              }, () => '定位'),
            ]),
          )),
    ])
  },
})

const ProjectBottlenecksView = defineComponent({
  props: {
    projectIds: { type: Array as PropType<string[] | null | undefined>, default: undefined },
  },
  setup(props) {
    const ctx = inject(portfolioHostKey)!
    const dispatch = usePortfolioDispatch()
    const projects = computed(() => {
      const all = ctx.facts.value?.projects ?? []
      if (!props.projectIds?.length) return all
      const wanted = new Set(props.projectIds)
      return all.filter(p => wanted.has(p.id))
    })
    return () => h('section', { class: 'rounded-md border border-border bg-card px-3 py-2.5 space-y-1.5 text-xs', 'data-openui-primitive': 'ProjectBottleneckCards' }, [
      h('strong', { class: 'font-semibold' }, '工程分布'),
      h('div', { class: 'grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3' }, projects.value.map(p =>
        h('div', { key: p.id, class: 'rounded border border-border/70 px-2.5 py-1.5 text-xs space-y-0.5' }, [
          h('div', { class: 'flex items-center justify-between gap-2' }, [
            h('strong', { class: 'truncate font-medium' }, p.name),
            h(Button, {
              size: 'sm',
              variant: 'ghost',
              type: 'button',
              class: 'h-5 px-1.5 text-[11px]',
              onClick: () => dispatch({ kind: 'filter_project', projectId: p.id }),
            }, () => '聚焦'),
          ]),
          h('p', { class: 'text-[11px] text-muted-foreground tabular-nums' }, `Spec ${p.specCount} · 阻塞 ${p.blockedSpecCount} · 孤立 ${p.uncoveredFrCount} · OQ ${p.oqBlockedCount} · 漂移 ${p.driftedSpecCount}${p.offlineSpecCount ? ` · 离线 ${p.offlineSpecCount}` : ''}`),
        ]),
      )),
    ])
  },
})

const FollowUpView = defineComponent({
  props: {
    items: { type: Array as PropType<string[]>, required: true },
  },
  setup(props) {
    const ctx = inject(portfolioHostKey)!
    const dispatch = usePortfolioDispatch()
    return () => {
      if (!ctx.allowSuggestions.value || !props.items.length) return null
      return h('section', { class: 'flex flex-wrap items-center gap-1.5 text-xs', 'data-openui-primitive': 'FollowUpSuggestions' }, [
        h('span', { class: 'text-[11px] text-muted-foreground' }, '追问建议：'),
        ...props.items.slice(0, 3).map((text, idx) =>
          h(Button, {
            key: idx + ':' + text,
            size: 'sm',
            variant: 'outline',
            type: 'button',
            class: 'h-6 px-2 text-[11px]',
            onClick: () => dispatch({ kind: 'suggestion', text }),
          }, () => text),
        ),
      ])
    }
  },
})

const library = createLibrary({
  root: 'PortfolioBoard',
  actions: [hostAction],
  components: [
    defineOpenUiComponent({
      name: 'PortfolioBoard',
      description: 'Ordered cross-Spec situational Q&A blocks',
      props: portfolioOpenUiComponentSchemas.PortfolioBoard as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => h('div', { class: 'space-y-2' }, (props.props as { children: unknown[] }).children.map((child, idx) =>
        h('div', { key: idx }, [props.renderNode(child)]),
      )),
    }),
    defineOpenUiComponent({
      name: 'PortfolioSummaryCallout',
      description: 'Deterministic cross-Spec summary',
      props: portfolioOpenUiComponentSchemas.PortfolioSummaryCallout as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { reason: PortfolioReasonCode; projectIds?: string[] | null; specIds?: string[] | null }
        return h(SummaryView, { reason: p.reason, projectIds: p.projectIds, specIds: p.specIds })
      },
    }),
    defineOpenUiComponent({
      name: 'SpecRiskTable',
      description: 'Filtered risk table of visible Specs',
      props: portfolioOpenUiComponentSchemas.SpecRiskTable as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { projectId?: string | null; filterMode?: PortfolioFilterMode | null; highlightSpecIds?: string[] | null }
        return h(SpecRiskTableView, { projectId: p.projectId, filterMode: p.filterMode, highlightSpecIds: p.highlightSpecIds })
      },
    }),
    defineOpenUiComponent({
      name: 'GlobalFrGapList',
      description: 'Cross-Spec FR coverage & drift gap list',
      props: portfolioOpenUiComponentSchemas.GlobalFrGapList as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { projectId?: string | null; onlyUncovered?: boolean | null; onlyDrifted?: boolean | null; onlyOqBlocked?: boolean | null }
        return h(GlobalFrGapView, { projectId: p.projectId, onlyUncovered: p.onlyUncovered, onlyDrifted: p.onlyDrifted, onlyOqBlocked: p.onlyOqBlocked })
      },
    }),
    defineOpenUiComponent({
      name: 'ProjectBottleneckCards',
      description: 'Per-project bottleneck cards',
      props: portfolioOpenUiComponentSchemas.ProjectBottleneckCards as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { projectIds?: string[] | null }
        return h(ProjectBottlenecksView, { projectIds: p.projectIds })
      },
    }),
    defineOpenUiComponent({
      name: 'FollowUpSuggestions',
      description: 'Short follow-up questions',
      props: portfolioOpenUiComponentSchemas.FollowUpSuggestions as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => h(FollowUpView, { items: (props.props as { items: string[] }).items }),
    }),
  ],
})
</script>

<script setup lang="ts">
defineProps<{
  program: string
  streaming: boolean
}>()
const emit = defineEmits<{ failure: []; action: [value: PortfolioViewAction] }>()
</script>

<template>
  <OpenUiSceneHost
    :library="library"
    :program="program"
    :streaming="streaming"
    :action-name="PORTFOLIO_OPENUI_ACTION"
    @failure="emit('failure')"
    @action="params => emit('action', params as unknown as PortfolioViewAction)"
  />
</template>

<script lang="ts">
import {
  createLibrary,
  defineAction,
  defineComponent as defineOpenUiComponent,
  useTriggerAction,
} from '@openuidev/vue-lang'
import { computed, defineComponent, h, inject, type PropType } from 'vue'
import { Button } from '@/components/ui/button'
import OpenUiSceneHost from '@/components/openui/OpenUiSceneHost.vue'
import {
  PILOT_OPENUI_ACTION,
  PILOT_REASON_LABELS,
  pilotOpenUiActionSchema,
  pilotOpenUiComponentSchemas,
  type PilotReasonCode,
  type PilotSection,
} from '@/services/workbench-progress-pilot'
import ProgressPilotBlock from './ProgressPilotBlock.vue'
import { pilotView, type PilotSectionPreset, type PilotViewAction } from './progress-pilot-view'

const hostAction = defineAction({
  name: PILOT_OPENUI_ACTION,
  description: 'Present a verified workbench action to the host.',
  params: pilotOpenUiActionSchema as unknown as Parameters<typeof defineAction>[0]['params'],
})

function useHostDispatch() {
  const trigger = useTriggerAction()
  return (value: PilotViewAction) => {
    void trigger('', undefined, {
      steps: [{ type: 'custom_action', name: hostAction.name, params: value }],
    })
  }
}

const SectionBlock = defineComponent({
  props: {
    section: { type: String as PropType<PilotSection>, required: true },
    preset: { type: Object as PropType<PilotSectionPreset>, default: undefined },
  },
  setup(props) {
    const dispatch = useHostDispatch()
    return () => h(ProgressPilotBlock, { section: props.section, preset: props.preset, dispatch })
  },
})

const SummaryBlock = defineComponent({
  props: {
    reason: { type: String as PropType<PilotReasonCode>, required: true },
    project: { type: String as PropType<string | null | undefined>, default: undefined },
    acIds: { type: Array as PropType<string[] | null | undefined>, default: undefined },
    compareIndex: { type: Number as PropType<number | null | undefined>, default: undefined },
    frIds: { type: Array as PropType<string[] | null | undefined>, default: undefined },
  },
  setup(props) {
    const context = inject(pilotView)!
    const dispatch = useHostDispatch()
    const projectLabel = computed(() =>
      props.project ? context.facts.value?.projects.find(item => item.id === props.project)?.label : undefined,
    )
    const validAcIds = computed(() => {
      const visible = new Set(
        context.facts.value?.items.filter(item => item.state !== 'restricted').map(item => item.id) ?? [],
      )
      return (props.acIds ?? []).filter(id => visible.has(id))
    })
    const validFrIds = computed(() => {
      const frs = context.facts.value?.clauses?.hasSourceDocument ? context.facts.value.clauses.frs : []
      const byId = new Map(frs.map(item => [item.id, item]))
      return (props.frIds ?? []).map(id => byId.get(id)).filter((item): item is NonNullable<typeof item> => !!item)
    })
    const compareLabel = computed(() => {
      if (props.compareIndex === undefined || props.compareIndex === null) return undefined
      const side = context.facts.value?.comparisons[props.compareIndex]
      return side ? (side.basis.candidate[0] || side.basis.round) : undefined
    })
    return () => {
      const facts = context.facts.value
      if (!facts) return null
      const summaryText = PILOT_REASON_LABELS[props.reason] ?? '当前研判要点如下'
      const metaParts = [
        projectLabel.value ? '聚焦工程：' + projectLabel.value : '',
        facts.basis?.adopted ? '采用版 ' + facts.basis.adopted : '',
        facts.basis?.candidate.length ? '候选 ' + facts.basis.candidate.join('、') : '',
        compareLabel.value ? '对照 ' + compareLabel.value : '',
      ].filter(Boolean)
      return h('section', { class: 'pilot-block pilot-summary-callout', 'data-pilot-primitive': 'SummaryCallout' }, [
        h('div', { class: 'pilot-summary-head' }, [
          h('h3', { tabindex: -1 }, '研判要点'),
          h('p', { class: 'pilot-summary-text' }, summaryText),
        ]),
        metaParts.length ? h('p', { class: 'muted' }, metaParts.join(' · ')) : null,
        validAcIds.value.length || validFrIds.value.length
          ? h('div', { class: 'pilot-actions', role: 'group', 'aria-label': '重点条款快捷定位' }, [
              ...validFrIds.value.map(fr =>
                h(Button, {
                  key: 'fr:' + fr.id,
                  size: 'sm',
                  variant: 'outline',
                  type: 'button',
                  class: 'h-6 px-2 text-[11px]',
                  onClick: () => dispatch({ kind: 'locate_clause', id: fr.id, sectionHeading: fr.sectionHeading }),
                }, () => '定位 ' + fr.id),
              ),
              ...validAcIds.value.map(id =>
                h(Button, {
                  key: 'ac:' + id,
                  size: 'sm',
                  variant: 'outline',
                  type: 'button',
                  class: 'h-6 px-2 text-[11px]',
                  onClick: () => dispatch({ kind: 'focus_ac', id }),
                }, () => '定位 ' + id),
              ),
            ])
          : null,
      ])
    }
  },
})

const SuggestionsBlock = defineComponent({
  props: {
    items: { type: Array as PropType<string[]>, required: true },
  },
  setup(props) {
    const context = inject(pilotView)!
    const dispatch = useHostDispatch()
    return () => {
      if (!context.allowSuggestions.value || !props.items.length) return null
      return h('section', { class: 'pilot-block pilot-suggestions flex flex-wrap items-center gap-1.5 text-xs', 'data-pilot-primitive': 'FollowUpSuggestions', 'aria-label': '下一步追问建议' }, [
        h('span', { class: 'text-[11px] text-muted-foreground' }, '追问建议：'),
        ...props.items.slice(0, 3).map((text, index) =>
          h(Button, {
            key: index + ':' + text,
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
  root: 'Board',
  actions: [hostAction],
  components: [
    defineOpenUiComponent({
      name: 'Board',
      description: 'Ordered progress analysis primitives',
      props: pilotOpenUiComponentSchemas.Board as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => h('div', { class: 'pilot-blocks' }, (props.props as { children: unknown[] }).children.map((child, index) => {
        const node = child && typeof child === 'object' ? child as { statementId?: string; typeName?: string } : undefined
        const key = node?.statementId ?? node?.typeName ?? String(index)
        return h('div', { key, class: 'pilot-block-slot' }, [props.renderNode(child)])
      })),
    }),
    defineOpenUiComponent({
      name: 'SummaryCallout',
      description: 'Deterministic top summary',
      props: pilotOpenUiComponentSchemas.SummaryCallout as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { reason: PilotReasonCode; project?: string | null; acIds?: string[] | null; compareIndex?: number | null; frIds?: string[] | null }
        return h(SummaryBlock, {
          reason: p.reason,
          project: p.project,
          acIds: p.acIds,
          compareIndex: p.compareIndex,
          frIds: p.frIds,
        })
      },
    }),
    defineOpenUiComponent({
      name: 'ClauseCoveragePanel',
      description: 'FR coverage, pending OQ impact, and clause drift panel',
      props: pilotOpenUiComponentSchemas.ClauseCoveragePanel as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { frIds?: string[] | null; onlyUncovered?: boolean | null; onlyDrifted?: boolean | null; onlyOqBlocked?: boolean | null }
        return h(SectionBlock, {
          section: 'clauses',
          preset: {
            frIds: p.frIds ?? undefined,
            onlyUncovered: p.onlyUncovered ?? undefined,
            onlyDrifted: p.onlyDrifted ?? undefined,
            onlyOqBlocked: p.onlyOqBlocked ?? undefined,
          },
        })
      },
    }),
    defineOpenUiComponent({
      name: 'AcEvidenceMatrix',
      description: 'Parameterized AC evidence matrix',
      props: pilotOpenUiComponentSchemas.AcEvidenceMatrix as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { project?: string | null; onlyBlocked?: boolean | null; highlightAcIds?: string[] | null; expandAcIds?: string[] | null; frId?: string | null }
        return h(SectionBlock, {
          section: 'matrix',
          preset: {
            project: p.project ?? undefined,
            onlyBlocked: p.onlyBlocked ?? undefined,
            highlightAcIds: p.highlightAcIds ?? undefined,
            expandAcIds: p.expandAcIds ?? undefined,
            frId: p.frId ?? undefined,
          },
        })
      },
    }),
    defineOpenUiComponent({
      name: 'RoundDiffPanel',
      description: 'Focused round and candidate comparison',
      props: pilotOpenUiComponentSchemas.RoundDiffPanel as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { compareIndex?: number | null; onlyDiff?: boolean | null }
        return h(SectionBlock, {
          section: 'comparison',
          preset: {
            compareIndex: p.compareIndex ?? undefined,
            onlyDiff: p.onlyDiff ?? undefined,
          },
        })
      },
    }),
    defineOpenUiComponent({
      name: 'EngineeringHandoff',
      description: 'Engineering gap and Bot handoff entries',
      props: pilotOpenUiComponentSchemas.EngineeringHandoff as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => {
        const p = props.props as { project?: string | null; projects?: string[] | null; focusLinkId?: string | null }
        return h(SectionBlock, {
          section: 'engineering',
          preset: {
            project: p.project ?? undefined,
            projects: p.projects ?? undefined,
            focusLinkId: p.focusLinkId ?? undefined,
          },
        })
      },
    }),
    defineOpenUiComponent({
      name: 'FollowUpSuggestions',
      description: 'Short follow-up suggestions',
      props: pilotOpenUiComponentSchemas.FollowUpSuggestions as unknown as Parameters<typeof defineOpenUiComponent>[0]['props'],
      component: props => h(SuggestionsBlock, { items: (props.props as { items: string[] }).items }),
    }),
  ],
})
</script>

<script setup lang="ts">
/**
 * Renders canonical server-merged OpenUI Lang directly (no duplicate client-side mergeStatements).
 * Business primitives receive parsed OpenUI props directly so streaming previews honor presets immediately.
 */
defineProps<{
  program: string
  streaming: boolean
}>()
const emit = defineEmits<{ failure: []; action: [value: PilotViewAction] }>()
</script>

<template>
  <OpenUiSceneHost
    :library="library"
    :program="program"
    :streaming="streaming"
    :action-name="PILOT_OPENUI_ACTION"
    @failure="emit('failure')"
    @action="params => emit('action', params as unknown as PilotViewAction)"
  />
</template>

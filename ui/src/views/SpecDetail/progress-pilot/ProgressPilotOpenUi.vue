<script lang="ts">
import {
  createLibrary,
  defineAction,
  defineComponent as defineOpenUiComponent,
  mergeStatements,
  Renderer,
  useTriggerAction,
} from '@openuidev/vue-lang'
import { computed, defineComponent, h, inject, type PropType } from 'vue'
import { z } from 'zod/v4'
import { Button } from '@/components/ui/button'
import {
  PILOT_OPENUI_ACTION,
  PILOT_REASON_CODES,
  PILOT_REASON_LABELS,
  type PilotReasonCode,
  type PilotSection,
} from '@/services/workbench-progress-pilot'
import ProgressPilotBlock from './ProgressPilotBlock.vue'
import { pilotView, type PilotViewAction } from './progress-pilot-view'

const reasonSchema = z.enum(PILOT_REASON_CODES)

const hostAction = defineAction({
  name: PILOT_OPENUI_ACTION,
  description: 'Present a verified workbench action to the host.',
  params: z.object({
    kind: z.enum(['open', 'project', 'evidence', 'focus_ac', 'compare', 'toggle_diff', 'suggestion']),
    id: z.string().max(128).optional(),
    index: z.number().int().optional(),
    value: z.boolean().optional(),
    text: z.string().max(80).optional(),
  }),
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
  props: { section: { type: String as PropType<PilotSection>, required: true } },
  setup(props) {
    const dispatch = useHostDispatch()
    return () => h(ProgressPilotBlock, { section: props.section, dispatch })
  },
})

const SummaryBlock = defineComponent({
  props: {
    reason: { type: String as PropType<PilotReasonCode>, required: true },
    project: { type: String as PropType<string | null | undefined>, default: undefined },
    acIds: { type: Array as PropType<string[] | null | undefined>, default: undefined },
    compareIndex: { type: Number as PropType<number | null | undefined>, default: undefined },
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
        validAcIds.value.length
          ? h('div', { class: 'pilot-actions', role: 'group', 'aria-label': '重点验收项快捷定位' }, validAcIds.value.map(id =>
              h(Button, {
                key: id,
                size: 'sm',
                variant: 'outline',
                type: 'button',
                onClick: () => dispatch({ kind: 'focus_ac', id }),
              }, () => '定位 ' + id),
            ))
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
      return h('section', { class: 'pilot-block pilot-suggestions', 'data-pilot-primitive': 'FollowUpSuggestions', 'aria-label': '下一步追问建议' }, [
        h('h3', { tabindex: -1 }, '下一步追问建议'),
        h('p', { class: 'muted' }, '点击建议仅填入问题输入框，由你核对后手动提交。'),
        h('div', { class: 'pilot-actions' }, props.items.slice(0, 3).map((text, index) =>
          h(Button, {
            key: index + ':' + text,
            size: 'sm',
            variant: 'outline',
            type: 'button',
            onClick: () => dispatch({ kind: 'suggestion', text }),
          }, () => text),
        )),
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
      props: z.object({ children: z.array(z.unknown()) }),
      component: props => h('div', { class: 'pilot-blocks' }, props.props.children.map((child, index) => {
        const node = child && typeof child === 'object' ? child as { statementId?: string; typeName?: string } : undefined
        const key = node?.statementId ?? node?.typeName ?? String(index)
        return h('div', { key, class: 'pilot-block-slot' }, [props.renderNode(child)])
      })),
    }),
    defineOpenUiComponent({
      name: 'SummaryCallout',
      description: 'Deterministic top summary',
      props: z.object({
        reason: reasonSchema,
        project: z.string().nullable().optional(),
        acIds: z.array(z.string()).nullable().optional(),
        compareIndex: z.number().int().nullable().optional(),
      }),
      component: props => h(SummaryBlock, {
        reason: props.props.reason,
        project: props.props.project,
        acIds: props.props.acIds,
        compareIndex: props.props.compareIndex,
      }),
    }),
    defineOpenUiComponent({
      name: 'AcEvidenceMatrix',
      description: 'Parameterized AC evidence matrix',
      props: z.object({
        project: z.string().nullable().optional(),
        onlyBlocked: z.boolean().nullable().optional(),
        highlightAcIds: z.array(z.string()).nullable().optional(),
        expandAcIds: z.array(z.string()).nullable().optional(),
      }),
      component: () => h(SectionBlock, { section: 'matrix' }),
    }),
    defineOpenUiComponent({
      name: 'RoundDiffPanel',
      description: 'Focused round and candidate comparison',
      props: z.object({
        compareIndex: z.number().int().nullable().optional(),
        onlyDiff: z.boolean().nullable().optional(),
      }),
      component: () => h(SectionBlock, { section: 'comparison' }),
    }),
    defineOpenUiComponent({
      name: 'EngineeringHandoff',
      description: 'Engineering gap and Bot handoff entries',
      props: z.object({
        project: z.string().nullable().optional(),
        projects: z.array(z.string()).nullable().optional(),
        focusLinkId: z.string().nullable().optional(),
      }),
      component: () => h(SectionBlock, { section: 'engineering' }),
    }),
    defineOpenUiComponent({
      name: 'FollowUpSuggestions',
      description: 'Short follow-up suggestions',
      props: z.object({ items: z.array(z.string()) }),
      component: props => h(SuggestionsBlock, { items: props.props.items }),
    }),
  ],
})
</script>

<script setup lang="ts">
import { shallowRef, watch } from 'vue'

const props = defineProps<{
  program: string
  streaming: boolean
  basisKey: string
  canMerge?: boolean
}>()
const emit = defineEmits<{ failure: []; action: [value: PilotViewAction] }>()
const activeProgram = shallowRef('')
let previousBasis = ''
let accepted = ''

watch(() => [props.program, props.streaming, props.basisKey, props.canMerge] as const, ([nextProgram, streaming, basisKey, canMerge]) => {
  if (basisKey !== previousBasis) accepted = ''
  previousBasis = basisKey
  if (!nextProgram.trim()) {
    activeProgram.value = ''
    return
  }
  try {
    if (streaming) {
      activeProgram.value = nextProgram
    } else {
      accepted = canMerge && accepted ? mergeStatements(accepted, nextProgram) : nextProgram
      activeProgram.value = accepted
    }
  } catch {
    emit('failure')
  }
}, { immediate: true })

function handleAction(event: { type: string; params: Record<string, unknown> }) {
  if (event.type === hostAction.name) emit('action', event.params as PilotViewAction)
}
</script>

<template>
  <Renderer
    :library="library"
    :response="activeProgram"
    :is-streaming="streaming"
    @error="errors => { if (errors.some(error => error.severity !== 'warning')) emit('failure') }"
    @action="handleAction"
  />
</template>

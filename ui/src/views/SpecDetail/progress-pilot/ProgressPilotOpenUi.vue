<script lang="ts">
import { createLibrary, defineAction, defineComponent as defineOpenUiComponent, mergeStatements, Renderer, useTriggerAction } from '@openuidev/vue-lang'
import { defineComponent, h, type PropType } from 'vue'
import { z } from 'zod/v4'
import type { PilotSection } from '@/services/workbench-progress-pilot'
import ProgressPilotBlock from './ProgressPilotBlock.vue'
import type { PilotViewAction } from './progress-pilot-view'

const names = { matrix: 'Matrix', comparison: 'Comparison', engineering: 'Engineering' }
const hostAction = defineAction({
  name: 'SpecProgressAction', description: 'Present a verified workbench action to the host.',
  params: z.object({ kind: z.enum(['open', 'project', 'evidence']), id: z.string().max(128) })
})
const ActionBlock = defineComponent({
  props: { section: { type: String as PropType<PilotSection>, required: true } },
  setup(props) {
    const action = useTriggerAction()
    return () => h(ProgressPilotBlock, {
      section: props.section,
      dispatch: (value: PilotViewAction) => void action('', undefined, {
        steps: [{ type: 'custom_action', name: hostAction.name, params: value }]
      })
    })
  }
})
const library = createLibrary({
  root: 'Board', actions: [hostAction],
  components: [
    defineOpenUiComponent({
      name: 'Board', description: 'Progress sections', props: z.object({ children: z.array(z.unknown()) }),
      component: props => h('div', { class: 'pilot-blocks' }, props.props.children.map(child => props.renderNode(child)))
    }),
    ...Object.entries(names).map(([section, name]) => defineOpenUiComponent({
      name, description: section, props: z.object({}), component: () => h(ActionBlock, { section: section as PilotSection })
    }))
  ]
})
</script>

<script setup lang="ts">
import { shallowRef, watch } from 'vue'

const props = defineProps<{ sections: PilotSection[]; streaming: boolean; basisKey: string }>()
const emit = defineEmits<{ failure: []; action: [value: PilotViewAction] }>()
const program = shallowRef('')
let previousBasis = ''
let accepted = ''
watch(() => [props.sections, props.streaming, props.basisKey] as const, ([sections, streaming, basisKey]) => {
  if (basisKey !== previousBasis) accepted = ''
  previousBasis = basisKey
  const received = 'root = Board([' + sections.join(', ') + '])\n' +
    sections.map(section => section + ' = ' + names[section] + '()').join('\n')
  try {
    // A complete patch is applied together. A partial response cannot remove the last readable view.
    if (!streaming) accepted = accepted ? mergeStatements(accepted, received) : received
    program.value = streaming ? received : accepted
  } catch { emit('failure') }
}, { immediate: true })
</script>

<template>
  <Renderer :library="library" :response="program" :is-streaming="streaming"
    @error="errors => { if (errors.some(error => error.severity !== 'warning')) emit('failure') }"
    @action="event => { if (event.type === hostAction.name) emit('action', event.params) }" />
</template>

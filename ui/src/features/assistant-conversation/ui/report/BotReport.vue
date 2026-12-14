<script setup lang="ts">
import { createLibrary, defineComponent as component } from '@openuidev/vue-lang'
import { parseBotReport, reportBlocks, reportComponentName, reportContainers } from '@yss/protocol/openui/bot-report'
import { computed, h, ref } from 'vue'
import { z } from 'zod'
import OpenUiSceneHost from '@/components/openui/OpenUiSceneHost.vue'
import ReportBlockView from './ReportBlockView.vue'
import ReportTabs from './ReportTabs.vue'

const props = defineProps<{ source: string; canDiscuss: boolean }>()
const emit = defineEmits<{ discuss: [payload: { label: string; text: string }] }>()
const result = computed(() => parseBotReport(props.source))
const failed = ref(false)
const index = z.number().int().nonnegative()

// Only the locally generated program reaches the renderer. Values, permissions
// and interaction state stay in Vue, independent of model-chosen identifiers.
const library = createLibrary({
  root: 'Report',
  components: [
    ...reportContainers.map(name => component({
      name, description: '报告布局与分组',
      props: z.object({ index, children: z.array(z.unknown()) }),
      component: p => {
        const node = result.value.plan?.nodes[p.props.index]
        if (!node || !('children' in node) || node.kind !== name) return null
        const children = p.props.children as unknown[]
        if (name === 'Tabs' || name === 'Segmented') {
          return h(ReportTabs, { labels: node.labels, segmented: name === 'Segmented' },
            Object.fromEntries(children.map((child, i) => [i, () => p.renderNode(child)])))
        }
        return h(name === 'Section' ? 'section' : 'div', { class: 'report-stack' }, [
          name === 'Section' ? h('h2', node.labels[0]) : null,
          ...children.map(child => p.renderNode(child)),
        ])
      },
    })),
    ...Object.keys(reportBlocks).map(name => component({
      name: reportComponentName(name), description: '工作台报告内容', props: z.object({ index }),
      component: p => {
        const block = result.value.plan?.nodes[p.props.index]
        if (!block || !('data' in block) || block.kind !== name) return null
        return h(ReportBlockView, {
          block, canDiscuss: props.canDiscuss, onDiscuss: payload => emit('discuss', payload),
        })
      },
    })),
  ],
})
</script>

<template>
  <div class="bot-report" role="region" aria-label="交互式报告" tabindex="0">
    <OpenUiSceneHost
      v-if="result.plan && !failed"
      :library="library" :program="result.plan.program"
      :streaming="false" action-name="none" @failure="failed = true"
    />
    <p v-else role="alert">{{ result.error || '报告暂时无法呈现，请切到源码查看完整内容。' }}</p>
  </div>
</template>

<style src="./report.css"></style>

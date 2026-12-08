<script setup lang="ts">
import { shallowRef, watch, onBeforeUnmount } from 'vue'
import { getValue, isComponentNode, MessageProcessor, NodeResolver, ResolvedBinding, STRICT_VALIDATION } from '@a2ui/web_core'
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1'
import { AgentToRendererMessageSchema, type AgentToRendererMessage } from '@a2ui/web_core/v1_0'
import type { PilotSection } from '@/services/workbench-progress-pilot'
import ProgressPilotBlock from './ProgressPilotBlock.vue'
import { pilotSections } from './progress-pilot-view'

const props = defineProps<{ sections: PilotSection[] }>()
const emit = defineEmits<{ failure: [] }>()
const rendered = shallowRef<PilotSection[]>([])
const surfaceId = 'spec_progress'
const catalogId = 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
const processor = new MessageProcessor([basicCatalog], undefined, { version: '1.0', validationConfig: STRICT_VALIDATION })
let resolver: NodeResolver | undefined
function send(message: AgentToRendererMessage) {
  if (processor.processMessagesWithErrors(AgentToRendererMessageSchema.parse(message)).length) throw new Error('A2UI 结构无法核对')
}
watch(() => props.sections, sections => {
  try {
    // A2UI component updates are additive. Removing sections requires replacing the surface.
    if (resolver && rendered.value.some(section => !sections.includes(section))) {
      resolver.dispose()
      resolver = undefined
      send({ version: '1.0', deleteSurface: { surfaceId } })
    }
    if (!resolver) {
      send({ version: '1.0', createSurface: { surfaceId, catalogId } })
      const surface = processor.model.getSurface(surfaceId)
      if (!surface) throw new Error('缺少 A2UI surface')
      resolver = new NodeResolver(surface)
    }
    send({ version: '1.0', updateComponents: { surfaceId, components: [
      ...sections.map(section => ({ id: section, component: 'Text', text: section })),
      { id: 'root', component: 'Column', children: sections }
    ] } })
    const root = getValue(resolver.rootNode)
    if (!isComponentNode(root) || root.state !== 'resolved' || root.type !== 'Column') throw new Error('缺少 A2UI 根组件')
    const children = getValue(root.props).children
    if (!Array.isArray(children)) throw new Error('缺少 A2UI 子组件')
    rendered.value = children.map(child => {
      if (!isComponentNode(child) || child.state !== 'resolved' || child.type !== 'Text') throw new Error('A2UI 组件无效')
      const text = getValue(child.props).text
      const section = (text instanceof ResolvedBinding ? text.value : text) as PilotSection
      if (!pilotSections.includes(section)) throw new Error('A2UI 业务区块无法核对')
      return section
    })
  } catch { emit('failure') }
}, { immediate: true })
onBeforeUnmount(() => { resolver?.dispose(); processor.dispose() })
</script>

<template>
  <div class="pilot-blocks">
    <ProgressPilotBlock v-for="section in rendered" :key="section" :section="section" />
  </div>
</template>

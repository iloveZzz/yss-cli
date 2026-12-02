<script setup lang="ts">
import { ChevronRight, FileText, Folder, Layers3 } from '@lucide/vue'
import { reactive, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { WikiAddress } from '@/services/workbench-wiki'
import { addressKey, branchPages, type WikiTreeNode } from '../schemas/tree'
defineOptions({ name: 'WikiTree' })
const props = defineProps<{ nodes: WikiTreeNode[]; current?: WikiAddress }>()
const emit = defineEmits<{ select: [address: WikiAddress] }>()
const expanded = reactive(new Map<string, boolean>())
watch([() => props.nodes, () => props.current], ([nodes, current]) => {
  if (!current) return
  const active = addressKey(current)
  for (const node of nodes) {
    if (node.kind !== 'page' && branchPages(node).some(page => addressKey(page.address) === active)) {
      expanded.set(node.path, true)
    }
  }
}, { immediate: true })
</script>

<template>
  <ul class="wiki-tree">
    <li v-for="node in nodes" :key="node.kind === 'page' ? node.page.address.path : node.path">
      <Collapsible v-if="node.kind !== 'page'" :open="expanded.get(node.path) ?? node.kind === 'topic'"
        @update:open="expanded.set(node.path, $event)">
        <CollapsibleTrigger as-child>
          <Button variant="ghost" class="wiki-tree-folder">
            <component :is="node.kind === 'topic' ? Layers3 : Folder" :size="16" aria-hidden="true" /><span>{{ node.name }}</span>
            <ChevronRight class="wiki-branch-chevron" :size="14" aria-hidden="true" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent><WikiTree :nodes="node.children" :current="current" @select="emit('select', $event)" /></CollapsibleContent>
      </Collapsible>
      <Button v-else variant="ghost" class="wiki-tree-page"
        :aria-current="current && addressKey(current) === addressKey(node.page.address) ? 'page' : undefined"
        @click="emit('select', node.page.address)">
        <FileText :size="15" aria-hidden="true" /><span>{{ node.page.title }}</span>
        <small>{{ node.page.address.path.split('/').at(-1) }}</small>
      </Button>
    </li>
  </ul>
</template>

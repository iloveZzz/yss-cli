<script setup lang="ts">
import { ChevronRight, FileText, Folder } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { WikiAddress } from '@/services/workbench-wiki'
import type { WikiTreeNode } from '../schemas/tree'
defineOptions({ name: 'WikiTree' })
defineProps<{ nodes: WikiTreeNode[]; current?: WikiAddress }>()
const emit = defineEmits<{ select: [address: WikiAddress] }>()
</script>

<template>
  <ul class="wiki-tree">
    <li v-for="node in nodes" :key="node.kind === 'page' ? node.page.address.path : node.path">
      <Collapsible v-if="node.kind === 'folder'" :default-open="!!current?.path.startsWith(node.path)">
        <CollapsibleTrigger as-child>
          <Button variant="ghost" class="wiki-tree-folder">
            <Folder :size="16" aria-hidden="true" /><span>{{ node.name }}</span>
            <ChevronRight class="wiki-branch-chevron" :size="14" aria-hidden="true" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent><WikiTree :nodes="node.children" :current="current" @select="emit('select', $event)" /></CollapsibleContent>
      </Collapsible>
      <Button v-else variant="ghost" class="wiki-tree-page"
        :aria-current="current?.repo === node.page.address.repo && current?.path === node.page.address.path ? 'page' : undefined"
        @click="emit('select', node.page.address)">
        <FileText :size="15" aria-hidden="true" /><span>{{ node.page.title }}</span>
        <small>{{ node.page.address.path.split('/').at(-1) }}</small>
      </Button>
    </li>
  </ul>
</template>

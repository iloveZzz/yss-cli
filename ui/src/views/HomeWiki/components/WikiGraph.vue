<script setup lang="ts">
import { computed, ref } from 'vue'
import type { WikiAddress } from '@/services/workbench-wiki'
import { isWebLink } from '@/domains/markdown'
import { addressKey } from '../schemas/tree'
import { traceCitations, type WikiGraph } from '../schemas/graph'
import GraphExplorer from './GraphExplorer.vue'
import type { Model } from './graph-model'

const props = defineProps<{
  graph: WikiGraph
  focus?: WikiAddress
  complete: boolean
  storage: string
  projectTitle: string
}>()
const emit = defineEmits<{
  read: [address: WikiAddress, anchor?: string]
  follow: [address: WikiAddress, href: string]
}>()
const explorer = ref<InstanceType<typeof GraphExplorer>>()
defineExpose({ enterFromReader: () => explorer.value?.enterFromReader(props.focus ? addressKey(props.focus) : '') })
const model = computed<Model>(() => {
  const graph = props.graph
  function follow(id: string, source: boolean) {
    const edge = graph.edges.get(id)
    if (edge?.kind !== 'citation') return
    if (source) emit('read', edge.source.page.address, graph.sourceChapter(edge)?.id)
    else if (isWebLink(edge.link.href)) window.open(edge.link.href, '_blank', 'noopener,noreferrer')
    else emit('follow', edge.source.page.address, edge.link.href)
  }
  return {
    docs: [...graph.nodes.values()].map((n) => ({
      id: n.id,
      title: n.title,
      anchor: n.kind === 'directory' && !!n.branch.anchor,
      kind: n.kind === 'material' ? n.material : n.kind,
      path:
        n.kind === 'material'
          ? n.location
          : n.kind === 'directory'
            ? n.branch.path
            : [n.page.address.repo || props.projectTitle, n.page.address.path].filter(Boolean).join(' / '),
    })),
    links: [...graph.edges.values()].map((e) => ({
      id: e.id,
      a: e.source.id,
      b: e.target.id,
      tree: e.kind === 'hierarchy',
    })),
    trace: (a, b) => traceCitations(graph, a, b).map((s) => ({ id: s.edge.id, from: s.from, to: s.to })),
    describe(id) {
      const e = graph.edges.get(id)
      return e?.kind === 'citation'
        ? { chapter: graph.sourceChapter(e)?.title ?? e.source.title, label: e.link.label, href: e.link.href }
        : { chapter: '', label: '', href: '' }
    },
    open(id) {
      const n = graph.nodes.get(id)
      if (n?.kind === 'page' || n?.kind === 'home') emit('read', n.page.address)
      else if (n?.kind === 'directory' && n.branch.anchor && graph.home)
        emit('read', graph.home.page.address, n.branch.anchor)
    },
    follow,
  }
})
</script>
<template>
  <GraphExplorer
    ref="explorer"
    :model="model"
    :focus="focus ? addressKey(focus) : ''"
    :storage="'yss:wiki:graph:1:' + storage"
    :complete="complete"
  />
</template>

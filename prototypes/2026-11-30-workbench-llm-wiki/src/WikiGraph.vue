<script setup lang="ts">
import { computed } from 'vue'
import GraphExplorer from './GraphExplorer.vue'
import { graphNodeById, graphNodes, graphEdges, traceCitations } from './wiki-graph'
import { repositoryName } from './documents'
import type { Model } from './graph-model'
const props = defineProps<{
  focusId: string
  webBound: boolean
  readHref: (page: string, section?: string) => string
}>()
const model = computed<Model>(() => ({
  docs: graphNodes.map((n) => ({
    id: n.id,
    title: n.title,
    anchor: n.level === 'topic',
    path: n.document ? repositoryName(n.document.repository) + ' / ' + n.document.path : n.title,
    kind:
      n.level === 'source'
        ? n.document?.repository === 'web' && !props.webBound
          ? 'binding'
          : n.document?.repository
            ? 'bound'
            : 'local'
        : n.level === 'topic'
          ? 'directory'
          : n.level,
  })),
  links: graphEdges.map((e) => ({ id: e.id, a: e.source.id, b: e.target.id, tree: e.kind === 'hierarchy' })),
  trace: (a, b) => traceCitations(a, b)?.map((s) => ({ id: s.edge.id, from: s.from.id, to: s.to.id })) ?? [],
  describe(id) {
    const e = graphEdges.find((e) => e.id === id)!
    return { chapter: e.sourceSection ?? '', label: e.label, href: e.target.document?.path ?? '' }
  },
  open(id) {
    const n = graphNodeById.get(id)!
    location.href = props.readHref(n.page, n.section)
  },
  follow(id, source) {
    const e = graphEdges.find((e) => e.id === id)!
    location.href = source
      ? props.readHref(e.source.page, e.sourceSection)
      : props.readHref(e.target.page, e.targetSection)
  },
}))
</script>
<template><GraphExplorer :model="model" :focus="focusId" storage="prototype:wiki" complete /></template>

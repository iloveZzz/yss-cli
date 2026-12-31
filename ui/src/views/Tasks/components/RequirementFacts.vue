<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { BoardSnapshot } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import type { Row } from '../schemas/acceptance'
import { adoptionFor, deliveryFacts, designHints } from '../schemas/requirement-facts'

const props = defineProps<{ reader: Reader; board: BoardSnapshot; rows: Row[]; fr: string; blocked: boolean }>()
defineEmits<{ open: [id: string]; source: [id: string, clause: string, fact: string] }>()
const adoption = computed(() => props.blocked ? '对应关系待核实' : adoptionFor(props.reader, props.fr, props.rows))
const facts = computed(() => deliveryFacts(props.rows, props.board, props.reader, props.fr))
const hints = computed(() => props.blocked ? [] : designHints(props.rows))
</script>
<template>
  <Collapsible class="requirement-facts">
    <CollapsibleTrigger class="fact-summary"><ChevronRight aria-hidden="true" />依据与关联工作{{ facts.tasks.length ? ' · ' + facts.tasks.length + ' 项任务' : '' }}{{ reader.adoption?.kind === 'partial' ? ' · 部分采用' : '' }}</CollapsibleTrigger>
    <CollapsibleContent>
    <p>{{ [adoption, facts.work, facts.signoff, !facts.targets.length && facts.endpoint].filter(Boolean).join(' · ') }}</p>
    <p v-if="reader.adoption?.kind === 'partial' && reader.adoption.omitted">原采用范围另有 {{ reader.adoption.omitted }} 条不在当前稿中，请核对原决定。</p>
    <p v-if="facts.targets.length">{{ facts.endpoint }}</p>
    <p v-else>验收按本版全部条件统计。交付、合入或指定环境是否达标，需核实对应版本的原件。</p>
    <div v-if="facts.tasks.length || facts.earlier.length" class="links">
      <button v-for="t in facts.tasks" :key="t.id" type="button" @click="$emit('open', t.id)">
        #{{ t.number }} {{ t.title }} · {{ t.blocked ? '待核实' : t.result ?? t.stage }}
      </button>
      <button v-for="t in facts.earlier" :key="t.id" type="button" @click="$emit('open', t.id)">
        原版 #{{ t.number }} · 范围一致，仅供对照
      </button>
    </div>
    <button v-for="e in facts.evidence" :key="e.id" type="button"
      @click="$emit('source',reader.specId,e.clauses.find(id => rows.some(r => r.c.id === id)) ?? fr,e.id)">
      核对交付记录 · {{ e.target || e.environment || e.title || e.source }}
    </button>
    <div v-if="reader.projectId && facts.sources.length" class="links">
      <div v-for="e in facts.sources" :key="e.id">
        <RouterLink :to="{ name:'project-wiki', params:{projectId:reader.projectId}, query:{path:e.target} }">
          知识库依据 · {{ e.title }}
        </RouterLink>
        <p>{{ e.limits }}</p>
      </div>
    </div>
    <p v-for="hint in hints" :key="hint">撰写建议 · {{ hint }}</p>
    </CollapsibleContent>
  </Collapsible>
</template>
<style scoped>
.requirement-facts { font-size:12px; color:var(--acb-muted); overflow-wrap:anywhere; }
.fact-summary { display:flex; align-items:flex-start; gap:4px; color:inherit; cursor:pointer; padding:4px 0; min-height:28px; }
.fact-summary svg { flex:none; margin-top:1px; }
.fact-summary[data-state=open] svg { transform:rotate(90deg); }
p, .links { margin:6px 0; }
.links { display:flex; flex-wrap:wrap; gap:4px 12px; }
a, button { color:var(--acb-accent); text-align:left; }
a:hover, button:hover { text-decoration:underline; }
</style>

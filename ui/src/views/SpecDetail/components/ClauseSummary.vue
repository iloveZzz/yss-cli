<script setup lang="ts">
import { computed, shallowRef, watch, nextTick } from 'vue'
import { ArrowRight, FileSearch } from '@lucide/vue'
import type { Evidence, Reader, SourceMention } from '@/services/spec-reader'
import { scenarioSummary } from '../schemas/mentions'
import { groupOf, shortVersion } from '../schemas/playbook'
import EvidenceSheet from './EvidenceSheet.vue'

const props = defineProps<{ doc: Reader; clause: string; team: boolean; active: boolean }>()
const emit = defineEmits<{ all: []; locate: [row: SourceMention] }>()
const summary = computed(() => scenarioSummary(props.doc, props.clause))
const original = shallowRef<Evidence>()
let trigger: HTMLElement | undefined
function inspect(item: Evidence) {
  const row = props.doc.mentions?.find(m => m.id === item.id)
  if (row) return emit('locate', row)
  trigger = document.activeElement as HTMLElement
  original.value = item
}
function close() {
  original.value = undefined
  nextTick(() => trigger?.isConnected && trigger.focus({ preventScroll: true }))
}
watch([() => props.doc, () => props.clause, () => props.active], () => { original.value = undefined })
</script>

<template>
  <section class="reader-section clause-summary" tabindex="-1" aria-label="相关查证">
    <header>
      <h3><FileSearch />相关查证</h3>
      <button class="reader-link" @click="emit('all')">查看全部查证 <ArrowRight :size="14" /></button>
    </header>
    <p v-if="summary.different" class="warning">存在不同结果，请分别核对场景、版本和限制。</p>
    <button v-for="{ item, title, label } in summary.items" :key="item.id" class="scenario" @click="inspect(item)">
      <span class="summary-text">
        <span class="scope">{{ item.kind === '原文线索' ? '原文线索' : groupOf(item) === '原型样例' ? '直接记录' : '实测记录' }} · {{ label }}{{ item.kind === '原文线索' ? '' : ' · ' + shortVersion(item.version) }}</span>
        <b>{{ title }}</b>
        <span v-if="item.kind !== '原文线索' && item.action && item.action !== title" class="operation">{{ item.action }}</span>
        <span class="observation">{{ item.observation.startsWith(title + '。') ? item.observation.slice(title.length + 1) || item.observation : item.observation }}</span>
        <small v-if="item.limits && item.kind !== '原文线索'">{{ item.limits }}</small>
      </span>
      <span class="reader-link">{{ item.kind === '原文线索' ? '查看原句' : '核对记录' }}</span>
    </button>
    <p v-if="!summary.real">当前可查范围内未找到同时注明受测版本和操作的真实环境实测。</p>
    <p v-if="doc.mentionCoverage === 'partial'">本次只查到部分材料，请核对来源提示。</p>
    <p v-else-if="!doc.mentions">当前读取服务未提供原文线索。</p>
    <EvidenceSheet v-if="original && active" :item="original" :spec-id="doc.specId" :team="team" @close="close" />
  </section>
</template>

<style scoped>
header,.scenario { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap }
header h3 { margin:0 }
.scenario { width:100%; border-bottom:1px solid var(--line); text-align:left; padding:10px 6px; border-radius:5px; cursor:pointer }
.scenario:hover { background:var(--rail) }
.summary-text { min-width:0; flex:1 1 210px; font-size:13px; overflow-wrap:anywhere }
.scope { display:inline-block; color:var(--accent-ink); background:var(--tint); font-size:12px; padding:1px 5px; border-radius:4px; margin-right:8px }
.operation { display:block; margin-top:4px; color:var(--workbench-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.observation { margin-top:4px; line-height:1.65; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden }
.reader-link { display:inline-flex; gap:4px; align-items:center; font-size:13px }
p,small { font-size:12px; margin-top:8px; color:var(--workbench-secondary) }
.warning { color:var(--workbench-danger) }
</style>

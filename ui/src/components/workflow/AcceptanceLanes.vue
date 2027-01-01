<script lang="ts">
export interface AcceptanceCard {
  id: string
  title: string
  stage: string
  refs: number
  count: number
  summary?: string
  verdict?: string
  attention?: boolean
  selected?: boolean
  selectable?: boolean
}
</script>
<script setup lang="ts">
import { computed } from 'vue'
import { Archive, ChevronRight, CircleDashed, CircleDot, FileQuestion, FolderTree, History, Layers3 } from '@lucide/vue'
import { vFlowChange } from './flowChange'

const props = defineProps<{ cards: AcceptanceCard[]; stages: string[] }>()
defineEmits<{ open: [id: string]; work: [id: string] }>()
const icons = [CircleDot, CircleDashed, History, Archive, FileQuestion]
const lanes = computed(() => props.stages.map((stage, index) => ({
  stage, index, icon: icons[index] ?? FileQuestion,
  items: props.cards.filter(item => item.stage === stage),
})).filter(lane => lane.items.length))
const signature = computed(() => JSON.stringify(props.cards.map(row => [row.id, row.stage])))
</script>
<template>
  <div v-flow-change="signature" class="acceptance-lanes scopeboard" :data-count="lanes.length"
    :style="{ '--count': lanes.length }" aria-label="按本版关联工作分组">
    <section v-for="lane in lanes" :key="lane.stage" :data-group="lane.index" :aria-label="lane.stage">
      <h2><component :is="lane.icon" aria-hidden="true" />{{ lane.stage }}<span>{{ lane.items.length }}</span></h2>
      <article v-for="row in lane.items" :key="row.id" :data-flow-id="row.id" :data-flow-stage="row.stage"
        :class="{ picked: row.selected }">
        <div class="ac-meta">
          <slot name="pick" :row="row" />
          <span>{{ row.id }}</span>
          <span v-if="row.refs" class="ac-refs"><Layers3 aria-hidden="true" />{{ row.refs }} 项需求</span>
          <slot name="actions" :row="row" />
        </div>
        <button type="button" class="acopen" data-flow-action="open" @click="$emit('open', row.id)">
          <strong>{{ row.title }}</strong>
          <span v-if="row.summary" :class="{ attention: row.attention }">{{ row.summary }}</span>
        </button>
        <div v-if="row.count || row.verdict" class="ac-result">
          <button v-if="row.count" data-flow-action="work" type="button" :aria-label="row.id+' · '+row.count+' 项关联工作'"
            @click="$emit('work', row.id)"><FolderTree aria-hidden="true" />{{ row.count }} 项关联工作<ChevronRight aria-hidden="true" /></button>
          <span v-if="row.verdict">{{ row.verdict }}</span>
        </div>
      </article>
    </section>
  </div>
</template>
<style scoped>
.acceptance-lanes {
  --ink:var(--acb-ink, var(--ap-ink, inherit));
  --dimmed:var(--acb-muted, var(--dim));
  --line-color:var(--acb-line, var(--line));
  --paper:var(--acb-paper, var(--ap-bg));
  --flow-highlight:var(--acb-accent, var(--ap-link));
  --shade:color-mix(in srgb, var(--acb-tint, var(--ap-tint)) 68%,var(--paper));
  display:grid;grid-template-columns:repeat(var(--count),minmax(0,1fr));gap:12px;align-items:start;
  width:100%;font-variant-numeric:tabular-nums;line-height:1.5;min-height:0;overflow:visible;
}
.acceptance-lanes section {
  display:grid;gap:8px;background:var(--shade);border-radius:12px;min-width:0;
  grid-template-columns:minmax(0,1fr);padding:0 9px 9px;
}
.acceptance-lanes h2 {
  position:sticky;top:0;background:var(--shade);z-index:3;display:flex;gap:7px;align-items:center;
  padding:11px 5px 4px;margin:0;grid-column:1/-1;border-radius:12px 12px 0 0;font-size:14px;line-height:1.4;font-weight:600;
}
.acceptance-lanes h2 span { font-size:12px;font-weight:500;color:var(--dimmed); }
.acceptance-lanes svg { flex-shrink:0;width:15px;height:15px; }
.acceptance-lanes h2 svg { width:17px;height:17px;color:var(--dimmed); }
section[data-group="0"] h2 svg { color:var(--flow-highlight); }
section[data-group="4"] h2 svg,.attention { color:var(--workbench-warning, light-dark(#9c4c09, #ffc684)); }
.acceptance-lanes article {
  position:relative;display:flex;flex-direction:column;border:1px solid var(--line-color);border-radius:9px;
  background:var(--paper);padding:9px 12px 10px;color:var(--dimmed);min-width:0;
  overflow-wrap:anywhere;outline:2px solid transparent;outline-offset:-2px;scroll-margin-block:56px 100px;
}
.acceptance-lanes article:is(:focus-within, .picked) { border-color:var(--flow-highlight); }
.acceptance-lanes article.picked { background:color-mix(in srgb,var(--flow-highlight) 5%,var(--paper)); }
.ac-meta,.ac-refs,.ac-result,.ac-result button { display:flex;align-items:center;gap:6px; }
.ac-meta,.ac-result { font-size:12px;flex-wrap:wrap; }
.ac-meta { min-height:24px;gap:3px 7px; }
.ac-meta > span:first-of-type { margin-right:auto; }
.ac-refs { gap:3px; }
.acceptance-lanes button { cursor:pointer;text-align:start;font:inherit;background:none;border:0;white-space:normal; }
.acceptance-lanes button:focus-visible { outline:2px solid var(--flow-highlight);outline-offset:1px;border-radius:4px; }
.acceptance-lanes button.acopen { display:grid;gap:5px;padding:6px 0 3px;min-height:36px;font-size:12px;flex:1;align-content:start; }
.acceptance-lanes strong { color:var(--ink);font-size:14px;font-weight:600;text-wrap:pretty; }
.ac-result { margin-top:3px;justify-content:space-between; }
.ac-result button { color:var(--flow-highlight);min-height:26px;padding:0;gap:4px; }
@media (hover:hover) {
  .acceptance-lanes article:hover { border-color:color-mix(in srgb,var(--flow-highlight) 60%,var(--line-color)); }
  .acopen:hover strong { color:var(--flow-highlight); }
  .ac-result button:hover { text-decoration:underline; }
}
@media (prefers-reduced-motion:no-preference) {
  :root:not([data-reduced]) .acceptance-lanes article { transition:border-color 120ms,background-color 150ms; }
}
@container (width < 1150px) {
  .acceptance-lanes[data-count="5"] { grid-template-columns:repeat(3,minmax(0,1fr)); }
}
@container (width < 940px) {
  .acceptance-lanes:is([data-count="5"],[data-count="4"],[data-count="3"]) { grid-template-columns:repeat(2,minmax(0,1fr)); }
}
@container (width < 610px) {
  .acceptance-lanes[data-count] { grid-template-columns:1fr; }
}
.acceptance-lanes[data-count="1"] section { grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr)); }
@media (width < 720px), (pointer:coarse) {
  .acceptance-lanes button.acopen, .ac-result button { min-height:44px; }
}
</style>

<script setup lang="ts">
import { ref } from 'vue'
import { Archive, CircleDot, CircleMinus, Info, Trophy, Workflow, Waypoints } from '@lucide/vue'
import type { transitions } from '../schemas/clauses'

defineProps<{ flow: NonNullable<ReturnType<typeof transitions>> }>()
const selected = ref(2)
function icon(node: string) {
  if (/归档|存档/.test(node)) return Archive
  if (/丢单|失效|作废/.test(node)) return CircleMinus
  if (/^成单$|^成功$/.test(node)) return Trophy
  return node.startsWith('待') ? CircleDot : Waypoints
}
const tones = ['1', '2', '', '4']
</script>

<template>
  <section class="transitions">
    <h3><Workflow />状态关系 <small>点选状态查看条件</small></h3>
    <div class="map">
      <div class="nodes" role="group" aria-label="状态关系">
        <button v-for="(node, index) in flow.nodes" :key="node" type="button"
          :aria-pressed="selected === index" @click="selected = index">
          <span class="reader-icon" :data-tone="tones[index]"><component :is="icon(node)" /></span>
          {{ node }}
        </button>
        <div class="arrow first">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 0 H12 Q20 0 20 12 V88 Q20 100 12 100 H0 M20 50 H100" />
          </svg>
          <span>{{ flow.labels[0] }}</span>
        </div>
        <div class="arrow last"><span>{{ flow.labels[1] }}</span></div>
      </div>
      <div class="explanation" aria-live="polite">
        <Info :size="16" /><b>{{ flow.nodes[selected] }}</b>
        <span>{{ flow.quotes[selected] }}。{{ selected !== 3 ? flow.precondition + '。' : '' }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.transitions { margin-top:24px; container:flow / inline-size }
.transitions small { margin-left:auto; font-size:11px; color:var(--workbench-secondary); font-weight:normal }
.map { border:1px solid var(--soft-edge); background:var(--rail); border-radius:12px; overflow:hidden }
.nodes {
  padding:26px 5%; display:grid; grid-template-columns:1.1fr 1fr 1.1fr 1fr 1.1fr;
  grid-template-rows:repeat(2, minmax(48px, auto)); row-gap:18px; align-items:center;
  background:radial-gradient(circle, var(--line) .7px, transparent .9px) 0 0 / 15px 15px;
}
.nodes button {
  min-height:48px; padding:6px; display:flex; align-items:center; justify-content:center; gap:9px; font-weight:550;
  background:var(--workbench-surface); border:1px solid var(--line); border-radius:10px; box-shadow:0 2px 5px #18417d0b;
}
.nodes .reader-icon { height:27px; width:27px; border-radius:50% }
.nodes button:hover,.nodes button[aria-pressed=true] {
  color:var(--accent-ink); background:var(--tint); border-color:var(--soft-edge); box-shadow:0 0 0 3px var(--tint);
}
.nodes button:nth-child(2) { grid-area:2 / 1 }
.nodes button:nth-child(3) { grid-area:1 / 3 / 3 }
.nodes button:nth-child(4) { grid-area:1 / 5 / 3 }
.arrow { height:calc(50% + 9px); position:relative; color:color-mix(in srgb,var(--workbench-action) 32%,var(--line)) }
.arrow span { position:absolute; bottom:calc(50% + 6px); left:0; width:100%; text-align:center; font-size:12px; color:var(--workbench-secondary) }
.first { grid-area:1 / 2 / 3 }
.first span { padding-left:20% }
.first svg { position:absolute; inset:0; width:100%; height:100%; fill:none; stroke:currentColor }
.first path { vector-effect:non-scaling-stroke }
.last { grid-area:1 / 4 / 3 }
.last::before { content:''; position:absolute; top:50%; width:100%; border-top:1px solid }
.arrow::after { content:''; position:absolute; top:50%; right:0; transform:translateY(-50%); border:5px solid transparent; border-left:7px solid; border-right:0 }
.explanation { display:flex; gap:9px; align-items:center; padding:13px 20px; border-top:1px solid var(--line); background:var(--tint); font-size:12px; color:var(--workbench-secondary) }
.explanation :is(b,svg) { flex:none; color:var(--accent-ink) }
.explanation b { padding-right:10px; border-right:1px solid var(--soft-edge) }
@container flow (max-width:640px) {
  .nodes { grid-template-columns:1fr 1fr; grid-template-rows:auto; gap:10px; padding:16px }
  .nodes button:nth-child(2) { grid-area:1 / 2 }
  .nodes button:nth-child(3) { grid-area:3 / 1 / 4 / 3 }
  .nodes button:nth-child(4) { grid-area:5 / 1 / 6 / 3 }
  .first { grid-area:2 / 1 / 3 / 3 }
  .last { grid-area:4 / 1 / 5 / 3 }
  .arrow { height:auto }
  .arrow svg,.arrow::after,.last::before { display:none }
  .arrow span { display:block; padding:0; position:static }
  .arrow span::before { content:'↓ '; }
  .explanation { align-items:flex-start; padding:12px }
}
@media (forced-colors:active) { .nodes button[aria-pressed=true] { border:2px solid Highlight } }
</style>

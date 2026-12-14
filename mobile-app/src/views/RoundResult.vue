<script setup lang="ts">
import FollowControl from './FollowControl.vue'
import EvidenceActions from './EvidenceActions.vue'
import ResultBody from './ResultBody.vue'
import { changes } from '@/stores/line-diff'
import { computed, ref, watch } from 'vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { row, rows, str, type Row } from '@/stores/mobile-data'
import Control from '@/ui/Control.vue'

const props = defineProps<{ job: string; excerpt: string; supported: boolean }>()
const hub = useMobileHubStore(),
  body = ref(''),
  busy = ref(false),
  error = ref(''),
  next = ref<number | null>(0)
const previews = ref<Row[]>([])
const report = ref<Row>({}),
  limited = ref(false)
const options=ref<Row[]>([]), revision=ref('')
let version: unknown
async function load() {
  if (busy.value || next.value === null) return
  busy.value = true
  error.value = ''
  try {
    const result = await hub.readResult(props.job, next.value)
    if (!next.value) {
      version = result.version
      revision.value=str(result.version)
      options.value=[]
      previews.value = rows(result.previews)
      report.value = row(result.evidence)
      body.value = ''
    } else if (version !== result.version) {
      next.value = 0
      throw new Error('原轮已更新，请重新加载正文。')
    }
    options.value.push(...rows(result.options))
    body.value += typeof result.text === 'string' ? result.text : ''
    limited.value = !!result.limited
    next.value = typeof result.next === 'number' ? result.next : null
  } catch (e) {
    error.value = e instanceof Error ? e.message : '读取失败，请重试。'
  } finally {
    busy.value = false
  }
}
// The detail can mount before the restored tunnel advertises its capabilities.
watch(() => props.supported && hub.available(hub.cockpit.hostId) &&
  hub.selected?.jobId === props.job && hub.selected.resultVersion !== undefined,
  ready => { if (ready && next.value === 0) void load() }, {immediate:true})
const files = computed(() =>
  rows(report.value.files).map((f) => ({
    path: f.path,
    confirmed: f.confirmed,
    truncated: f.truncated,
    restricted: f.restricted,
    hunks: !f.restricted && !f.truncated ? changes(f) : undefined,
  })),
)
// Only text and bounded numeric series. Never run an assistant's HTML or script.
const charts = computed(() => {
  const found: Array<{ title: string; points: { label: string; value: number }[]; max: number }> = []
  const source = body.value || props.excerpt
  for (const match of source.matchAll(/\x60{3}chart\s*([\s\S]*?)\x60{3}/g)) {
    try {
      const chart = JSON.parse(match[1])
      const labels = chart.labels ?? chart.xAxis?.data ?? chart.data?.labels ?? []
      for (const series of (chart.series ?? chart.data?.datasets ?? [chart]).slice(0, 8)) {
        const points: { label: string; value: number }[] = []
        for (const [i, data] of (series.data ?? series.values ?? []).slice(0, 128).entries()) {
          const value = typeof data === 'number' ? data : data?.value
          if (Number.isFinite(value))
            points.push({ value, label: str(data?.label, str(data?.name, String(labels[i] ?? i + 1))) })
        }
        if (points.length)
          found.push({
            title: str(series.name, str(chart.title, '数据')),
            points,
            max: Math.max(1, ...points.map((p) => Math.abs(p.value))),
          })
      }
    } catch {
      /* Original text remains readable. */
    }
  }
  return found
})
</script>
<template>
  <FollowControl v-if="!hub.matterId" :job="job" :presented="!!revision && revision===hub.selected?.resultVersion"/>
  <ResultBody :content="body || excerpt || '未提供正文'" />
  <EvidenceActions v-if="options.length" :options="options" :job="job" :version="revision"/>
  <figure v-for="(chart, i) in charts" :key="i">
    <figcaption>{{ chart.title }} · 左负右正，中心为 0</figcaption>
    <div v-for="(p, k) in chart.points" :key="k" class="row">
      <span>{{ p.label }}</span><span class="axis grow" aria-hidden="true">
        <i
          :class="{ negative: p.value < 0 }"
          :style="{ width: (50 * Math.abs(p.value)) / chart.max + '%' }"
        ></i> </span
      ><b>{{ p.value }}</b>
    </div>
  </figure>
  <section v-for="(preview, i) in previews" :key="'preview' + i" class="stack">
    <div class="sheet" role="img" :aria-label="str(preview.title) + ' 静态摘要'">
      <b>{{ preview.title }}</b>
      <template v-if="rows(preview.thumbnail).length">
        <span v-for="(part, n) in rows(preview.thumbnail)" :key="n" :class="'mini-' + part.kind">{{
          part.text
        }}</span>
      </template>
      <p v-else>{{ str(preview.text).slice(0, 160) }}</p>
    </div>
    <small>静态摘要预览 · {{ preview.version ? '版本 ' + preview.version : '暂不可用' }}</small>
    <strong>{{ preview.title }}</strong>
    <p>{{ preview.summary }}</p>
    <p class="text">{{ preview.text }}</p>
  </section>
  <p v-if="error" role="alert">{{ error }}</p>
  <Control v-if="supported && next !== null" variant="outline" :disabled="busy" @click="load">{{
    busy ? '正在读取…' : next ? '继续读取' : '查看完整正文和执行证据'
  }}</Control>
  <small v-if="!supported || limited || (next === null && !body)"
    >主机仅提供部分内容，请在桌面核对原轮。</small
  >
  <template v-if="next !== 0">
    <b>{{ report.captured ? '已核实 ' + report.changeCount + ' 处变更' : '变更证据未收齐' }}</b>
    <p v-for="(f, i) in rows(report.writeFailures)" :key="i">{{ f.path }} · {{ f.reason }}</p>
    <details v-for="(f, i) in files" :key="i">
      <summary>{{ f.path }} · {{ f.confirmed ? '已写入' : '待核实' }}</summary>
      <small v-if="f.truncated || f.restricted">内容受限，请回桌面查看。</small>
      <small v-else-if="!f.hunks">文件较大，请在桌面核对差异。</small>
      <small v-else-if="!f.hunks.length">无行级内容变化</small>
      <pre
        v-for="(hunk, k) in f.hunks"
        :key="k"
        class="diff"
      ><span v-for="(line,j) in hunk" :key="j" :class="line.kind">{{ String(line.before).padStart(5) }} {{ String(line.after).padStart(5) }} {{ line.text }}</span></pre>
    </details>
    <p v-for="(d, i) in rows(report.delivery)" :key="'d' + i">{{ d.label }} · {{ d.detail }}</p>
  </template>
</template>
<style scoped>
figure {
  overflow-x: auto;
}
figure .row {
  min-width: 18rem;
}
.axis {
  position: relative;
  height: 1rem;
  min-width: 9rem;
  background: linear-gradient(to right, transparent 49.6%, currentColor 49.6% 50.4%, transparent 50.4%);
}
.axis i {
  position: absolute;
  left: 50%;
  height: 70%;
  top: 15%;
  background: #0d8c72;
}
.axis .negative {
  background: #cf5652;
  right: 50%;
  left: auto;
}
.sheet span {
  display: block;
  margin: 0.16rem 0;
  font-size: 0.72rem;
}
.sheet :is(.mini-h1, .mini-h2, .mini-h3) {
  font-weight: 700;
  font-size: 0.86rem;
}
.sheet .mini-button {
  display: inline-block;
  background: var(--subtle);
  padding: 3px 8px;
  border: 1px solid;
  border-radius: 6px;
}
.sheet {
  border: 1px solid currentColor;
  border-radius: 10px;
  padding: 12px;
  max-height: 8rem;
  overflow: hidden;
  font-size: 0.82rem;
}
pre.diff {
  white-space: pre;
  width: 100%;
  word-break: normal;
  overflow-wrap: normal;
}
.diff span {
  display: block;
  min-width: 100%;
  width: max-content;
}

.text,
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}
details,
figure {
  min-width: 0;
  max-width: 100%;
  margin: 0;
}
summary {
  padding-block: 12px;
  overflow-wrap: anywhere;
}
pre {
  font-size: 13px;
  padding: 6px;
  max-height: 36vh;
  overflow: auto;
}
.removed {
  background: #e450501c;
}
.added {
  background: #1ca8791c;
}
</style>

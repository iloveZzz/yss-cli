<script setup lang="ts">
import { computed, ref } from 'vue'
import { BookOpen, ChartPie, Files, Info, MessageCircleQuestion, RefreshCw, ShieldAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  AC_STATUS_BUCKETS,
  AC_BUCKET_META,
  type AcStatusBucket,
  type GlobalClausesResponse,
} from '@/services/workbench-clauses'
import { tones } from './clauseStatus'
const props = defineProps<{
  summary: GlobalClausesResponse['summary']
  scope: string
  bucket: AcStatusBucket | ''
  active: string
  hideRefresh: boolean
  loading: boolean
  updated: string
}>()
defineEmits<{
  metric: [key: 'all' | 'pendingOq' | 'uncovered']
  select: [bucket: AcStatusBucket | '']
  refresh: []
}>()
const metrics = computed(
  () =>
    [
      ['all', BookOpen, '规则总数', props.summary.frTotal, 'var(--workbench-action)'],
      ['uncovered', ShieldAlert, '无 AC 覆盖', props.summary.uncoveredFrCount, 'var(--workbench-danger)'],
      ['pendingOq', MessageCircleQuestion, '受待确认事项影响', props.summary.pendingOqFrCount, 'var(--workbench-warning)'],
    ] as const,
)
const hover = ref<AcStatusBucket | ''>('')
const slices = computed(() => {
  let offset = 0
  return AC_STATUS_BUCKETS.map((key) => {
    const count = props.summary.bucketCounts[key]
    const size = (count * 100) / (props.summary.acTotal || 1)
    const style = {
      '--tone': tones[key][0],
      strokeDasharray: [size - Math.min(size * 0.1, 0.42), 100].join(' '),
      strokeDashoffset: -offset,
    }
    offset += size
    return { key, count, style, ...AC_BUCKET_META[key] }
  })
})
</script>
<template>
  <section class="overview panel">
    <div class="left">
      <h2>
        <Files />规则概览<small>{{ summary.visibleSpecCount }} 篇 Spec</small>
        <Popover
          ><PopoverTrigger as-child
            ><Button variant="ghost" size="icon-xs" aria-label="统计范围"><Info /></Button
          ></PopoverTrigger>
          <PopoverContent>{{ scope }} 未覆盖与受待确认事项影响的规则可能重叠。</PopoverContent></Popover
        >
      </h2>
      <div class="metrics">
        <Button
          v-for="[key, icon, name, n, color] in metrics"
          :key="key"
          variant="ghost"
          :style="{ '--tone': n || key === 'all' ? color : 'var(--workbench-secondary)' }"
          :aria-pressed="active === key"
          :class="{ on: active === key }"
          @click="$emit('metric', key)"
          ><component :is="icon" /><b>{{ n }}</b
          >{{ name }}</Button
        >
      </div>
    </div>
    <div class="right">
      <h2>
        <ChartPie />验收状态分布<span class="grow" /><small>{{ updated }} 更新</small
        ><Button v-if="!hideRefresh" variant="ghost" class="refresh" :disabled="loading" @click="$emit('refresh')"
          ><RefreshCw />刷新</Button
        >
      </h2>
      <div class="distribution">
        <div class="donut" @mouseleave="hover = ''">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle v-if="!summary.acTotal" cx="60" cy="60" r="50" fill="none" stroke="#e6ebf4" />
            <circle
              v-for="s in slices"
              v-show="s.count"
              class="slice"
              data-press-target
              :key="s.key"
              cx="60"
              cy="60"
              r="50"
              pathLength="100"
              fill="none"
              :style="s.style"
              :class="{ dim: (hover || bucket) && (hover || bucket) !== s.key }"
              @mouseenter="hover = s.key"
              @click="$emit('select', s.key)"
            >
              <title>{{ s.label }} {{ s.count }}</title>
            </circle>
          </svg>
          <Button variant="ghost" @mouseenter="hover = ''" @click="$emit('select', '')"
            ><b>{{ hover ? summary.bucketCounts[hover] : summary.acTotal }}</b
            >{{ hover ? AC_BUCKET_META[hover].shortLabel : '验收总数' }}</Button
          >
        </div>
        <div class="legend">
          <Button
            v-for="s in slices"
            :key="s.key"
            variant="ghost"
            :style="{ '--tone': tones[s.key][0] }"
            :title="s.label"
            :aria-pressed="bucket === s.key"
            :class="{ on: bucket === s.key, zero: !s.count && bucket !== s.key }"
            @mouseenter="hover = s.key"
            @mouseleave="hover = ''"
            @click="$emit('select', s.key)"
            ><i />{{ s.shortLabel }}<b>{{ s.count }}</b></Button
          >
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.grow {
  flex: 1;
}
svg {
  width: 16px;
  height: 16px;
  flex: none;
}
.panel {
  border-radius: 13px;
  background: #fffffff5;
  border: 1px solid #dbe3ee;
  box-shadow: 0 2px 5px #19294304;
}
.overview {
  display: grid;
  grid-template-columns: 32% 1fr;
  padding: 16px 0 18px;
}
.left,
.right {
  padding: 0 24px;
}
.left {
  border-right: 1px solid var(--line);
}
h2 {
  color: var(--ink);
  height: 26px;
}
h2 > svg {
  color: var(--blue);
  width: 18px;
  height: 18px;
}
small,
.refresh,
.info,
footer {
  font-size: 12px;
  color: var(--mut);
  font-weight: 400;
}
h2 small {
  margin-left: 5px;
}
.info {
  width: 14px;
  cursor: help;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  margin-top: 10px;
}
.metrics button,
.donut button {
  display: flex;
  flex-direction: column;
  height: 110px;
  gap: 5px;
  font-size: 12px;
  font-weight: 450;
  color: #54637c;
  padding: 0;
}
.metrics button svg {
  width: 21px;
  height: 21px;
  color: var(--tone);
  margin-bottom: 4px;
}
.metrics b,
.donut b {
  font-size: 28px;
  line-height: 1.15;
  letter-spacing: -0.8px;
  color: var(--ink);
}
.metrics button:not(:first-child) b {
  color: var(--tone);
}
.distribution {
  display: flex;
  align-items: center;
  gap: clamp(24px, 3vw, 60px);
  margin: 4px 0 0 10px;
}
.donut {
  width: 118px;
  height: 118px;
  position: relative;
  flex: none;
}
.donut svg {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}
.donut circle {
  stroke-width: 14;
}
.donut .slice {
  stroke: var(--tone);
  cursor: pointer;
  transition: opacity 0.15s, stroke var(--workbench-press-release) ease-out;
}
.donut .slice:hover {
  stroke: color-mix(in srgb, var(--tone) 85%, var(--workbench-title));
}
.donut .slice:is([data-touch-pressed], :active:not(:where([data-touch-input] *))) {
  stroke: color-mix(in srgb, var(--tone) 55%, var(--workbench-title));
  transition-duration: 0s;
  @media (forced-colors: active) {
    stroke: Highlight;
  }
}
.dim {
  opacity: 0.26;
}
.donut button {
  position: absolute;
  inset: 17%;
  height: 66%;
  width: 66%;
  border-radius: 50%;
  gap: 1px;
}
.donut b {
  font-size: 24px;
}
.legend {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  flex: 1;
  gap: 3px clamp(10px, 2vw, 40px);
}
.legend button {
  justify-content: start;
  width: 100%;
  gap: 9px;
  height: 33px;
  color: #43526c;
  font-size: 13px;
  font-weight: 450;
  padding: 0 9px;
}
.legend b {
  margin-left: auto;
  font-size: 14px;
  color: var(--ink);
}
i {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--tone);
}
.legend button,
.metrics button {
  --press-fill: color-mix(in srgb, var(--tone) 22%, var(--workbench-surface));
}
.on,
.legend button:is(:hover, :focus-visible),
.metrics button:is(:hover, :focus-visible),
.reason {
  background: color-mix(in srgb, var(--tone) 9%, var(--workbench-surface));
}
.on {
  box-shadow: inset 0 0 0 1px var(--tone);
}
.zero {
  opacity: 0.55;
}
@container clauses (max-width: 1090px) {
  .left,
  .right {
    padding: 0 12px;
  }
  .distribution {
    gap: 12px;
    margin-left: 0;
  }
  .legend {
    column-gap: 2px;
  }
  .legend button {
    font-size: 12px;
    gap: 5px;
  }
  .metrics button {
    font-size: 11px;
  }
}
@container clauses (max-width: 900px) {
  .overview {
    grid-template-columns: 1fr;
  }
  .left {
    border: 0;
    border-bottom: 1px solid var(--line);
    padding-bottom: 9px;
    margin-bottom: 10px;
  }
  .metrics button {
    height: 70px;
    gap: 2px;
  }
  .metrics b {
    font-size: 22px;
  }
  .metrics button svg {
    height: 16px;
  }
}
@container clauses (max-width: 610px) {
  .legend {
    grid-template-columns: repeat(2, 1fr);
    width: 100%;
  }
  .distribution {
    flex-direction: column;
  }
  .donut {
    width: 102px;
    height: 102px;
  }
}
h2 {
  display: flex;
  gap: 9px;
  align-items: center;
}
.overview {
  flex: none;
}
.metrics button :deep(svg) {
  width: 21px !important;
  height: 21px !important;
  color: var(--tone);
}
.donut button {
  min-height: 0;
}
</style>

<script setup lang="ts">
import VisDonut from '@unovis/vue/components/donut'
import VisSingleContainer from '@unovis/vue/containers/single-container'
import type { ReportBlock } from '@yss/protocol/openui/bot-report'
import { computed } from 'vue'

type Chart = Extract<ReportBlock, { kind: 'DonutChart' }>['data']
const props = defineProps<{ chart: Chart }>()
const total = computed(() => props.chart.data.reduce((sum, point) => sum + point.value, 0))
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const value = (point: Chart['data'][number]) => point.value
const palette = ['action', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'secondary', 'success', 'danger']
const color = (_point: Chart['data'][number], i: number) => 'var(--workbench-' + palette[i] + ')'
</script>

<template>
  <figure class="openui-card">
    <figcaption>{{ chart.title }}</figcaption>
    <div class="report-donut">
      <div aria-hidden="true">
        <VisSingleContainer :data="chart.data" :height="140" :width="140" :duration="0">
          <VisDonut :value="value" :color="color" :arc-width="20" :duration="0" />
        </VisSingleContainer>
      </div>
      <ul>
        <li v-for="(point, i) in chart.data" :key="i">
          <span :style="{ backgroundColor: color(point, i) }" />
          <span>{{ point.label }}</span>
          <strong>{{ point.value }}{{ chart.unit }}</strong>
          <span>{{ percent.format(point.value / total) }}</span>
        </li>
      </ul>
    </div>
  </figure>
</template>

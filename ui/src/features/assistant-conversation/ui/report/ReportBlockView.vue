<script setup lang="ts">
import { MessageSquarePlus } from '@lucide/vue'
import type { ReportBlock } from '@yss/protocol/openui/bot-report'
import { defineAsyncComponent } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import AssistantChart from '../AssistantChart.vue'
import AssistantCodeBlock from '../AssistantCodeBlock.vue'
import ReportGrid from './ReportGrid.vue'
import ReportTable from './ReportTable.vue'

const ReportDonut = defineAsyncComponent(() => import('./ReportDonut.vue'))
defineProps<{ block: ReportBlock; canDiscuss: boolean }>()
const emit = defineEmits<{ discuss: [payload: { label: string; text: string }] }>()
</script>

<template>
  <header v-if="block.kind === 'Summary'" class="report-brief" :data-tone="block.data.tone">
    <h2>{{ block.data.title }}</h2>
    <p>{{ block.data.text }}</p>
  </header>
  <aside v-else-if="block.kind === 'Callout'" class="report-note" :data-tone="block.data.tone || 'info'">
    <strong>{{ block.data.title }}</strong>
    <p>{{ block.data.text }}</p>
  </aside>
  <ReportGrid v-else-if="block.kind === 'MetricGrid'" v-slot="{ item }" metrics :items="block.data">
    <div class="openui-card report-metric" :data-tone="item.tone">
      <span>{{ item.label }}</span>
      <strong>{{ item.value }}</strong>
      <small v-if="item.detail">{{ item.detail }}</small>
    </div>
  </ReportGrid>
  <ReportGrid v-else-if="block.kind === 'Grid'" v-slot="{ item: card }" :items="block.data">
    <article class="openui-card report-module">
      <header>
        <h3>{{ card.title }}</h3>
        <Badge v-if="card.badge" :data-tone="card.tone || 'info'">{{ card.badge }}</Badge>
      </header>
      <div v-if="card.meta || card.progress != null" class="report-meta">
        <span>{{ card.meta }}</span><span v-if="card.progress != null">{{ card.progress }}%</span>
      </div>
      <Progress v-if="card.progress != null" :model-value="card.progress" :aria-label="card.title" />
      <p v-if="card.text">{{ card.text }}</p>
      <ul v-if="card.items?.length">
        <li v-for="(item, j) in card.items" :key="j">{{ item }}</li>
      </ul>
    </article>
  </ReportGrid>
  <ReportTable v-else-if="block.kind === 'DataTable' || block.kind === 'ComparisonTable'" :data="block.data" />
  <AssistantChart
    v-else-if="block.kind === 'BarChart' || block.kind === 'LineChart'"
    :code="JSON.stringify({ type: block.kind === 'BarChart' ? 'bar' : 'line', ...block.data })"
  />
  <ReportDonut v-else-if="block.kind === 'DonutChart'" :chart="block.data" />
  <AssistantCodeBlock v-else-if="block.kind === 'Mermaid'" language="mermaid" diagram :code="block.data" />
  <ol v-else-if="block.kind === 'Steps' || block.kind === 'Timeline'" class="openui-card report-steps">
    <li v-for="(step, i) in block.data" :key="i" :data-tone="step.tone || 'info'">
      <span aria-hidden="true">{{ block.kind === 'Steps' ? i + 1 : '•' }}</span>
      <div><strong>{{ step.title }}</strong><p>{{ step.text }}</p></div>
    </li>
  </ol>
  <div v-else-if="block.kind === 'Accordion'" class="openui-card report-details">
    <details v-for="(item, i) in block.data" :key="i" :data-tone="item.tone">
      <summary>{{ item.title }}</summary>
      <p>{{ item.text }}</p>
    </details>
  </div>
  <div v-else-if="block.kind === 'Action'" class="report-action">
    <Button
      type="button" variant="outline" :disabled="!canDiscuss"
      :title="canDiscuss ? '将讨论内容填入草稿' : '当前版本只读'"
      @click="emit('discuss', block.data)"
    >
      <MessageSquarePlus aria-hidden="true" />{{ block.data.label }}
    </Button>
    <span>{{ canDiscuss ? '填入草稿后可编辑' : '当前版本只读' }}</span>
  </div>
</template>

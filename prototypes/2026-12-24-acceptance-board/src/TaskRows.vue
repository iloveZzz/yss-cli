<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  Circle,
  UserRoundPlus,
  FileCheck2,
  CornerDownRight,
  CircleCheck,
  CircleDot,
  Clock3,
  ChevronDown,
  ChevronRight,
  Undo2,
  MessagesSquare,
  TriangleAlert,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { lead, phase, phases } from './team'
import { status, tone, owners, type Task } from './model'
const props = defineProps<{ items: Task[]; mine: boolean }>()
defineEmits<{ open: [t: Task]; handle: [t: Task] }>()
const folded = ref<number[]>([])
const groups = computed(() =>
  (props.mine ? ['待我处理', '已处理'] : ['在办', '已结束']).map((label, i) => ({
    label,
    rows: props.items.filter((t) => Number(props.mine ? !!t.handled : phase(t) === 4) === i),
  })),
)
function toggle(i: number) {
  folded.value = folded.value.includes(i) ? folded.value.filter((x) => x !== i) : [...folded.value, i]
}
</script>
<template>
  <div class="rows">
    <section v-for="(g, i) in groups" :key="g.label">
      <Button variant="ghost" class="grouphead" @click="toggle(i)" :aria-expanded="!folded.includes(i)"
        ><component :is="folded.includes(i) ? ChevronRight : ChevronDown" />{{ g.label }}
        <span>{{ g.rows.length }}</span></Button
      >
      <template v-if="!folded.includes(i)">
        <div class="row" v-for="t in g.rows" :key="t.id">
          <MessagesSquare v-if="mine && t.bot" />
          <Checkbox
            v-if="mine && !t.bot"
            :model-value="!!t.handled"
            :aria-label="(t.handled ? '恢复待办' : '处理待办') + t.id"
            @update:model-value="$emit('handle', t)"
          />
          <Button class="entry" variant="ghost" @click="$emit('open', t)">
            <component
              v-if="!mine"
              :is="
                tone(t) === 'treeblocked' ? TriangleAlert : [Circle, CircleDot, Clock3, CircleCheck][t.stage]
              "
              :class="tone(t)"
            />
            <img
              v-if="t.owner !== '未配置'"
              :src="owners[t.owner] || owners['审查 Bot']"
              :alt="t.owner"
            /><UserRoundPlus v-else class="vacant22" /><span class="muted">#{{ t.id }}</span>
            <span class="rowtitle"
              >{{ mine ? t.todo : t.title
              }}<small
                >{{ lead(t) }}{{ t.bot ? ' · ' + t.owner : '' }} ·
                {{ t.bot?.scope === '旧版' ? '旧版 · ' : '' }}{{ t.primary || '工程维护' }}
                <template v-if="t.parent"
                  ><span class="parent22"><CornerDownRight />#{{ t.parent }}</span></template
                ></small
              ></span
            >
            <span class="rowid muted" :title="t.ids.join(' / ')"
              ><template v-if="t.ids.length"
                ><FileCheck2 />{{ t.ids.length === 1 ? t.ids[0] : t.ids.length + ' 条验收' }}</template
              ><template v-else>{{ t.bot?.scope }}</template></span
            >
            <span
              class="rowstatus flag"
              :data-issue="tone(t) === 'treeblocked'"
              :class="'f' + phase(t)"
              :title="phases[phase(t)]"
              >{{ status(t) }}</span
            >
            <time>{{ t.when }}</time>
          </Button>
          <Button v-if="mine && !t.bot && t.handled" variant="ghost" class="small" @click="$emit('handle', t)"
            ><Undo2 />恢复</Button
          >
        </div>
        <p v-if="!g.rows.length" class="empty">暂无{{ g.label }}的{{ mine ? '待办' : '任务' }}</p>
      </template>
    </section>
  </div>
</template>

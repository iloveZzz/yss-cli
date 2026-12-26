<script setup lang="ts">
import { computed } from 'vue'
import {
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Settings2,
  MessageCircleQuestion,
  FileSearch,
  TriangleAlert,
  CircleCheck, CircleStop,
  Search,
  UserRoundPlus,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { category, verb } from './progress'
import { owners, type Task } from './model'
import type { Action } from './team'
const props = defineProps<{ items: (Action & {group?:number})[]; byAction:boolean; filtered: boolean }>()
defineEmits<{ open: [id: number]; handle: [t: Task]; clear: [] }>()
const expanded = defineModel<boolean>('expanded', { required: true })
const labels=['需要我处理','我正在做','我正在等待','已结束']
const groups = computed(() => props.byAction?
  labels.map((label,index)=>({label,index,done:index===3, rows:props.items.filter(a=>a.group===index)})).filter(g=>g.rows.length):
  [false, true]
    .map((done) => ({ label:done?'已处理':'待我处理', index:done?3:0,done, rows: props.items.filter((a) => a.done === done) }))
    .filter((g) => g.rows.length),
)
const icons: Record<string, typeof Settings2> = {
  配置与派发: Settings2,
  决策与答复: MessageCircleQuestion,
  审阅: FileSearch,
  业务验收: ClipboardCheck,
  执行异常: TriangleAlert,
}
</script>
<template>
  <div class="todos">
    <div class="blank" v-if="!items.length">
      <component :is="filtered ? Search : CircleCheck" />
      <h3>{{ filtered ? '未找到匹配待办' : byAction?'暂无工作':'暂无待办' }}</h3>
      <Button v-if="filtered" variant="outline" @click="$emit('clear')">清除筛选</Button>
    </div>
    <section v-for="g in groups" :key="g.index">
      <Button
        v-if="g.done && !filtered"
        variant="ghost"
        class="inbox-fold"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
        ><component :is="expanded ? ChevronDown : ChevronRight" />{{g.label}}
        <small>{{ g.rows.length }}</small></Button
      >
      <h3 v-else>
        {{ g.label }} <small>{{ g.rows.length }}</small>
      </h3>
      <template v-if="!g.done || expanded || filtered">
        <div class="todoitem" v-for="a in g.rows" :key="a.task.id + a.kind" :class="{ past: g.done }">
          <span
            class="todo-icon"
            :data-category="category(a)"
            :class="{ urgent: category(a) === '执行异常' && !g.done }"
            v-if="a.task.bot || g.index!==0"
            ><component :is="g.done ? a.kind === '成功' ? CircleCheck : CircleStop : g.index===1 ? ClipboardCheck : g.index===2 ? Search : icons[category(a)]"
          /></span>
          <Checkbox
            v-else
            :aria-label="(g.done ? '恢复待办' : '处理待办') + a.task.id"
            :model-value="g.done"
            @update:model-value="$emit('handle', a.task)"
          />
          <Button variant="ghost" @click="$emit('open', a.task.id)">
            <span class="todo-label"
              >{{ a.label }}<small>#{{ a.task.id }} · {{ a.task.title }}</small></span
            ><span class="grow" />
            <span class="who22" v-if="a.task.bot"
              ><img
                v-if="a.task.owner !== '未配置'"
                :src="owners[a.task.owner] || owners['审查 Bot']"
                alt=""
              /><UserRoundPlus v-else class="vacant22" />{{ a.task.owner }}</span
            ><span class="todo-kind">{{g.index===0?category(a):a.kind}}</span
            ><span class="todo-go">{{ g.index===1?'继续处理':g.index===2?'查看进展':g.index===3?'查看记录':a.task.bot?verb(a):'查看任务' }}<ChevronRight /></span>
          </Button>
        </div>
      </template>
    </section>
  </div>
</template>

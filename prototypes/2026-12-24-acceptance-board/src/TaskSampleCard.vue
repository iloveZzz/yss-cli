<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, CornerDownRight, FileCheck2, History, Inbox, UserRound, UserRoundPlus } from '@lucide/vue'
import { owners, source, type Task } from './model'
import type { Pilot } from './pilot'
import { clearedFor, runsFor } from './trail'
import { lead, progress } from './team'
import TaskProcess from './TaskProcess.vue'
import WorkState from './WorkState.vue'

const props = defineProps<{
  task: Task
  pilot: Pilot
  stage: string
  needs: { label:string }[]
  cross: boolean
}>()
const emit = defineEmits<{ open: []; clause:[id:string]; record:[run:string] }>()
const record = computed(() => {
  if (props.pilot.member !== 'engineer' || clearedFor(props.pilot, props.task)) return
  return runsFor(props.task, props.pilot).findLast(run => run.who === props.task.owner)
})
const person = computed(() => lead(props.task))
</script>

<template>
  <article class="work-card" :data-flow-id="task.id" :data-flow-stage="stage">
    <div class="card-line">
      <small>#{{ task.id }}</small>
      <WorkState :task="task" />
      <time>{{ task.when }}</time>
    </div>
    <button data-slot="task-action" type="button" class="work-name" :data-work="task.id" data-flow-action="open"
      :title="task.title" @click="emit('open')"><span>{{ task.title }}</span></button>
    <small v-if="cross" class="card-source">{{ source(task) }} · {{ task.primary || '工程维护' }}</small>
    <button data-slot="task-action" v-if="needs.length" type="button" class="next-request" :title="needs[0].label" data-flow-action="request" @click="emit('open')">
      <Inbox /><span>{{ needs[0].label }}<template v-if="needs.length>1"> · 共 {{ needs.length }} 项</template></span><ChevronRight/>
    </button>
    <p v-else :class="{ blocked:!!task.blocked }" :title="task.blocked || progress(task)">{{ task.blocked || progress(task) }}</p>
    <div class="card-line references">
      <small v-if="task.parent" :title="'上级 #'+task.parent"><CornerDownRight />#{{ task.parent }}</small>
      <small v-else-if="task.primary && !cross" :title="task.primary">{{ task.primary }}</small>
      <button data-slot="task-action" v-if="task.ids.length" type="button" class="scope-link" data-flow-action="scope" :title="task.ids.join('、')"
        @click="task.ids.length===1 ? emit('clause',task.ids[0]) : emit('open')">
        <FileCheck2 />{{ task.ids.length===1 ? task.ids[0] : task.ids.length+' 条验收' }}
      </button>
      <small v-else-if="task.primary">{{ task.bot?.scope }}</small>
      <TaskProcess :task="task" :p="pilot" @record="emit('record', $event)">
        <template #trigger="{ show }">
          <button data-slot="task-action" type="button" class="scope-link" data-flow-action="process" aria-haspopup="dialog"
            :aria-label="'查看执行过程 · 任务 #'+task.id" @click="show"><History />过程</button>
        </template>
      </TaskProcess>
    </div>
    <footer class="card-line">
      <small><UserRound />{{ person }}负责</small>
      <button data-slot="task-action" v-if="record" type="button" class="actor-link" data-flow-action="record" @click="emit('record',record.ref)">
        <img v-if="owners[task.owner]" :src="owners[task.owner]" alt="" />
        {{ task.owner }}<ChevronRight />
      </button>
      <small v-else-if="task.bot || task.owner==='未配置'">
        <img v-if="task.owner!=='未配置' && owners[task.owner]" :src="owners[task.owner]" alt="" />
        <UserRoundPlus v-else />{{ task.owner }}
      </small>
      <small v-if="task.todo && !task.handled && !needs.length">待我处理</small>
    </footer>
  </article>
</template>

<style scoped src="../../../ui/src/components/workflow/task-card.css"></style>
<style scoped>
.work-card img { width:22px; height:22px; object-fit:contain; flex:none; }
.work-card .d21-state { font-size:12px; }
.work-card .card-line:first-child { justify-content:flex-start; }
.references:empty { display:none; }
</style>

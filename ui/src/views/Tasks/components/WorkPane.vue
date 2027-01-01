<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, Clock3, Layers, UserRound } from '@lucide/vue'
import type { Attempt, BoardSnapshot, BoardRound, Work } from '@/services/acceptance-board'
import { executor, person } from '../schemas/board'
import { localTime } from '@/features/acceptance-board'
import { eventActor, eventText } from '../schemas/replay'

const props = defineProps<{
  board: BoardSnapshot
  task: Work
  expanded: boolean
  source?: Attempt
  verification?: BoardRound['verification']
  busy: boolean
}>()
defineEmits<{ record: [task: Work, job: string]; clause: [id: string]; clauses: [] }>()
const scope = computed(() => props.task.scope)
const singleClause = computed(() => scope.value?.clauses.length === 1 ? scope.value.clauses[0] : undefined)
const edition = computed(() => props.board.specs.find(s => s.id === scope.value?.spec))
const log = computed(() => props.task.log.slice(-3).reverse().map(entry => {
  const { action, state } = eventText(entry, props.task, props.board)
  return { at: entry.at, action, state, actor: eventActor(entry, props.board) }
}))
</script>

<template>
  <div class="work-pane" :class="{ expanded }">
    <section v-if="expanded" class="side" aria-label="任务来源与分工">
      <h3><UserRound />分工</h3>
      <dl>
        <dt>负责人</dt><dd>{{ person(task.owner) }}</dd>
        <dt>发起人</dt><dd>{{ person(task.creator) }}</dd>
        <dt>执行</dt><dd>{{ executor(task, board) }}</dd>
      </dl>
      <template v-if="scope">
        <h3><Layers />关联规格</h3>
        <p>{{ edition?.title || '原规格' }}</p>
        <small>任务版本 {{ scope.version.slice(0, 12) }}</small>
        <div v-if="scope.clauses.length" class="clauses">
          <button v-if="singleClause" :data-return-id="'side-clause:' + singleClause" :disabled="busy || !edition"
            @click="$emit('clause', singleClause)">{{ singleClause }}<ArrowUpRight /></button>
          <button v-else :disabled="busy" @click="$emit('clauses')">查看 {{ scope.clauses.length }} 条验收<ArrowUpRight /></button>
        </div>
      </template>
      <template v-if="source">
        <h3><Clock3 />来源轮次</h3>
        <button class="attempt" :disabled="busy" @click="$emit('record', task, source.job)">
          第 {{ task.attempts.indexOf(source) + 1 }} 次 · {{ source.actor }}<ArrowUpRight />
        </button>
      </template>
      <template v-else-if="verification">
        <h3><Clock3 />{{ verification.structured ? '本机规则核对' : verification.stage }}</h3>
        <button class="attempt" data-return-id="source-clause" :disabled="busy"
          @click="$emit('clause', verification.clause)">{{ verification.clause }}<ArrowUpRight /></button>
      </template>
    </section>
    <div v-if="source && !expanded" class="from-run">
      <span>来自 {{ source.actor }} · 第 {{ task.attempts.indexOf(source) + 1 }} 次执行</span>
      <div class="source-actions">
        <button class="accent" :disabled="busy" @click="$emit('record', task, source.job)">定位原轮次<ArrowUpRight /></button>
        <button v-if="singleClause" class="accent" data-return-id="source-clause" :disabled="busy || !edition"
          @click="$emit('clause', singleClause)">查看验收条款<ArrowUpRight /></button>
        <button v-else-if="scope?.clauses.length" class="accent" :disabled="busy"
          @click="$emit('clauses')">查看 {{ scope.clauses.length }} 条验收<ArrowUpRight /></button>
      </div>
    </div>
    <div v-else-if="verification && !expanded" class="from-run">
      <span>来自{{ verification.structured ? '本机规则核对' : verification.stage }} · {{ verification.clause }}</span>
      <button class="accent" data-return-id="source-clause" :disabled="busy" @click="$emit('clause', verification.clause)">查看验收条款<ArrowUpRight /></button>
    </div>
    <!-- Keep the original editor and its scroll area mounted at every width. -->
    <slot />
    <section v-if="expanded" class="side" aria-label="近期动态">
      <h3><Clock3 />近期动态</h3>
      <ol v-if="log.length" class="recent">
        <li v-for="(entry, i) in log" :key="entry.at + ':' + i" :data-tone="entry.state">
          <strong>{{ entry.action || '工作记录' }}</strong>
          <small>{{ entry.actor }}<time :datetime="entry.at">{{ localTime(entry.at) }}</time></small>
        </li>
      </ol>
      <p v-else>暂无工作记录</p>
      <small v-if="task.log.length > log.length">仅显示最近 {{ log.length }} 条。完整记录见「执行过程」。</small>
    </section>
  </div>
</template>

<style scoped>
.work-pane { display: contents; }
.expanded {
  display: grid;
  flex: 1;
  grid-template-columns: minmax(200px, 1fr) minmax(460px, 2.15fr) minmax(230px, 1.12fr);
  min-height: 0;
}
.side {
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  padding: 0 18px 16px;
  line-height: 1.55;
  overflow-wrap: anywhere;
  background: color-mix(in srgb, var(--acb-tint) 70%, transparent);
  border-inline-end: 1px solid var(--acb-line);
}
.side:last-child { border-inline-start: 1px solid var(--acb-line); border-inline-end: 0; }
.side h3 {
  margin: 18px 0 10px;
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
  font-weight: 600;
}
.recent { margin:0; padding:0; list-style:none; }
.recent li { position:relative; padding:0 0 16px 17px; }
.recent li:not(:last-child)::before { content:''; position:absolute; left:4px; top:11px; bottom:-9px; border-inline-start:1px solid var(--acb-line); }
.recent li::after { content:''; position:absolute; top:7px; left:0; width:9px; height:9px; background:var(--acb-paper); border:2px solid var(--acb-line); border-radius:50%; }
.recent li:first-child::after { background:var(--acb-accent); border-color:var(--acb-accent); }
.recent li[data-tone=failed]::after { background:var(--workbench-danger); border-color:var(--workbench-danger); }
.recent li[data-tone=waiting]::after { background:var(--workbench-warning); border-color:var(--workbench-warning); }
.recent strong { font-size:13px; font-weight:550; }
.recent small { display:flex; flex-wrap:wrap; gap:2px 6px; color:var(--acb-muted); font-size:12px; }
.recent time { margin-inline-start:auto; font-variant-numeric:tabular-nums; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 6px 14px; }
dt { color: var(--acb-muted); }
.clauses { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }
.clauses button { background: var(--acb-paper); border: 1px solid var(--acb-line); border-radius: 6px; padding: 4px 7px; font-size: 12px; }
button:not(:disabled) { cursor: pointer; color: var(--acb-accent); }
button:not(:disabled):hover { text-decoration: underline; }
.attempt, .clauses button, .from-run button { display:flex; align-items:center; gap:4px; min-height:32px; }
.from-run { flex: none; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; padding: 4px 18px; background: var(--acb-tint); font-size: 12px; overflow-wrap: anywhere; }
.source-actions { display: flex; gap: 0 14px; flex-wrap: wrap; margin-inline-start: auto; }
</style>

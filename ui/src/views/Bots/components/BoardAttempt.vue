<script setup lang="ts">
import { computed } from 'vue'
import { Bot, ChevronDown, CircleCheck, Clock3, Eye, FileText, FileCheck2, MessageSquare, MessageSquareReply, ShieldCheck } from '@lucide/vue'
import FlowPlayback from '@/components/workflow/FlowPlayback.vue'
import { roundActivity } from '../schemas/round-activity'
import SingleSelect from '@/components/SingleSelect.vue'
import type { Attempt, Work } from '@/services/acceptance-board'
import { receipt, localTime } from '@/features/acceptance-board'
import type { BotFileOutcome } from '@yss/protocol/contracts/bot-turn-outcome'
import { jobStatusLabels } from '@/services/workbench-platform'
import BoardCheckReceipt from './BoardCheckReceipt.vue'
import BoardUsage from './BoardUsage.vue'
import BoardSkillReceipt from './BoardSkillReceipt.vue'

const props = defineProps<{ attempt: Attempt; attempts: Attempt[]; task: Work; files?: BotFileOutcome; excerpt?: string }>()
defineEmits<{ select: [job: string] }>()
const status = (key: string) => jobStatusLabels[key] ?? ({
  verifiedExit: '已核实退出', stopped: '已停止', stopping: '停止中', starting: '启动中',
} as Record<string, string>)[key] ?? key
const permission = computed(() => {
  switch (props.attempt.permission) {
    case 'readOnly': return '只读'
    case 'requestEdit': return props.attempt.candidate ? '仅授权隔离修改' : '写入前询问'
    case 'fullAccess': return '完全访问'
    default: return props.attempt.permission || '权限未知'
  }
})
const tone = computed(() => {
  const state = props.attempt.status
  if (['completed', 'succeeded'].includes(state)) return 'good'
  if (['failed', 'interrupted', 'recoveryRequired'].includes(state)) return 'error'
  if (['waitingInput', 'waitingApproval'].includes(state)) return 'wait'
  return 'neutral'
})
function eventTime(value: string) {
  const at = new Date(value)
  return at.toDateString() === new Date(props.attempt.at).toDateString()
    ? at.toLocaleTimeString('zh-CN', { hour12: false }) : localTime(value)
}
const started = computed(() => localTime(props.attempt.at))
const answers = computed(() => props.task.decisions.filter(d => d.job === props.attempt.job && d.answer && !d.invalid && !d.review))
const changes = computed(() => {
  const f = props.files
  if (!f) return []
  return [
    ['结果待核实', f.uncertain], ['写入失败', f.failed], ['待写入', f.pending],
    ['已写入', f.written], ['已恢复', f.restored], ['内容相同', f.identical],
  ] as const
})
const summary = computed(() => props.excerpt?.split('\n').find(line => line.trim())?.replaceAll('**', '').slice(0, 150))
const proofs = computed(() => props.task.proofs.filter(p => p.job === props.attempt.job))
const replay = computed(() => {
  const { task, attempt } = props
  const index = props.attempts.findIndex(row => row.job === attempt.job)
  if (index < 0 || !attempt.job || attempt.cleared || task.hidden || task.unsynced) return []
  return roundActivity({
    attempt, ordinal:index + 1, observations:proofs.value,
    decisions:task.decisions.filter(d => d.job === attempt.job && !d.review),
  })
})
</script>

<template>
  <section class="attempt" aria-label="本轮执行">
    <SingleSelect
      v-if="attempts.length > 1"
      aria-label="切换执行轮次"
      :model-value="attempt.job"
      :options="attempts.map((a, i) => ({ value: a.job, label: '第 ' + (i + 1) + ' 轮 · ' + a.actor + ' · ' + status(a.status) + ' · ' + localTime(a.at) }))"
      @update:model-value="$emit('select', $event)"
    />
    <div class="identity">
      <span class="avatar"><Bot :size="21" /></span>
      <div class="actor">
        <strong>{{ attempt.actor }}</strong>
        <small>{{ attempts.at(-1)?.job === attempt.job ? '最近一次执行' : '历史执行' }}</small>
      </div>
      <span class="state" :data-tone="tone">
        <CircleCheck v-if="tone === 'good'" :size="14" /><i v-else />本轮{{ status(attempt.status) }}
      </span>
    </div>
    <div class="meta">
      <span><Clock3 :size="14" /><time :datetime="attempt.at" :title="attempt.at">{{ started }}</time></span>
      <span v-if="attempt.repairClause">本地研发 · {{ attempt.repairClause }}</span>
      <span><ShieldCheck :size="14" />{{ permission }}</span>
    </div>
    <FlowPlayback v-if="replay.length > 1" :key="attempt.job" :events="replay" title="本轮执行记录" />
    <section v-if="attempt.candidate" class="results candidate-history">
      <h3>执行过程 <small>隔离候选 · 返修 {{ attempt.candidate.rounds }} 轮</small></h3>
      <ol class="events">
        <li v-for="(check, index) in attempt.candidate.checks" :key="check.digest + '/' + index">
          <BoardCheckReceipt :key="check.evidence" :check="check" :label="index ? '第 ' + index + ' 轮返修' : '初次检查'"
            :time="eventTime(check.at)" />
        </li>
        <li v-for="review in attempt.candidate.reviewers" :key="review.id" class="event">
          <span class="marker"><Eye :size="15" /></span>
          <div><strong>只读复核</strong><small>{{ review.name }} · 已核对 v{{ review.version }}，意见见原委派</small></div>
        </li>
        <li v-if="attempt.candidate.written" class="event">
          <span class="marker done"><FileCheck2 :size="15" /></span>
          <div><strong>已写回</strong><small>已留存回执{{ task.stage === '已结束' ? '' : '，请核对最终复测结果' }}</small></div>
          <time v-if="attempt.candidate.writtenAt" :datetime="attempt.candidate.writtenAt" :title="localTime(attempt.candidate.writtenAt)">
            {{ eventTime(attempt.candidate.writtenAt) }}
          </time>
        </li>
      </ol>
      <p v-if="!attempt.candidate.written && !attempt.candidate.checks.length">{{ tone === 'neutral' || tone === 'wait' ? '尚无检查记录' : '未获取检查结果，请核实本轮执行情况。' }}</p>
      <p v-else-if="!attempt.candidate.written && task.stage !== '已结束' && attempts.at(-1)?.job === attempt.job && (tone === 'good' || tone === 'error')">
        {{ attempt.candidate.passed ? '写回前请核对独立审查意见。' : '请核实执行与检查记录。' }}
      </p>
    </section>
    <div v-for="d in answers" :key="d.id + '/' + d.revision" class="answer">
      <MessageSquareReply :size="17" />
      <div>
        <strong>{{ d.question }}</strong>
        <p>{{ d.answer }}</p>
        <small>{{ d.to }} 答复 · {{ receipt(d) }}</small>
      </div>
    </div>
    <div v-if="changes.some(([, paths]) => paths?.length) || files?.unassignedFailures" class="results">
      <h3>本轮文件变更</h3>
      <template v-for="[label, paths] in changes" :key="label">
        <p v-if="paths?.length">{{ label }} · {{ paths.join('、') }}</p>
      </template>
      <p v-if="files?.unassignedFailures">另有 {{ files.unassignedFailures }} 项失败未定位文件</p>
    </div>
    <div v-if="proofs.length" class="results">
      <h3>本轮成果</h3>
      <p v-for="p in proofs" :key="p.id"><strong>{{ p.scenario }}</strong> · {{ p.observation }}</p>
    </div>
    <div v-if="!attempt.candidate && summary && !proofs.length && !answers.length && !files?.written?.length" class="results">
      <h3>助手答复摘录</h3>
      <p>{{ summary }}</p>
    </div>
    <div :key="attempt.job" class="record-folds">
      <details class="fold" :open="!attempt.candidate">
        <summary><FileText :size="16" />交付要求<small>{{ attempt.delegation ? '原委派' : '原话题' }}</small><ChevronDown :size="15" /></summary>
        <p>{{ task.product }}</p>
        <details class="original">
          <summary>交办原文 <ChevronDown :size="14" /></summary>
          <small>执行编号 · {{ attempt.job }}</small>
          <small v-if="attempt.delegation">委派编号 · {{ attempt.delegation }}</small>
          <p class="prompt">{{ task.title }}</p>
        </details>
      </details>
      <details v-if="attempt.candidate && summary && !proofs.length && !answers.length && !files?.written?.length" class="fold">
        <summary><MessageSquare :size="16" />当时的助手答复<small>历史摘录</small><ChevronDown :size="15" /></summary>
        <small>后续检查和写回请以上方记录为准。</small>
        <p>{{ summary }}</p>
      </details>
      <BoardUsage v-if="!task.remoteOrigin && attempt.conversation" :task="task" />
    </div>
    <BoardSkillReceipt
      v-if="!task.remoteOrigin && attempt.conversation"
      :key="[attempt.job, attempt.status, attempt.conversation, attempt.bot].join('/')"
      :attempt="attempt"
    />
    <div v-else class="other-skills">
      <p v-for="s in attempt.skills" :key="s">{{ s }}</p>
      <span>仅展示获准的工作摘要，原轮次不可查。</span>
    </div>
  </section>
</template>

<style scoped>
.attempt {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  --secondary: var(--brand-color-text-secondary);
  --line: var(--yss-colors-border);
  --accent-text: var(--yss-color-primary-control-active);
}
.identity, .actor, .state, .meta, .meta span, summary, .answer { display: flex; align-items: center; gap: 6px; }
.attempt :deep([data-slot='select-trigger']) { width: 100%; max-width: 100%; }
.identity { gap: 10px; }
.avatar { display: grid; place-items: center; width: 36px; height: 36px; flex: none; border-radius: 10px; background: var(--yss-colors-primary-bg); color: var(--accent-text); }
.actor { min-width: 0; flex-wrap: wrap; gap: 2px 9px; }
.actor strong { font-size: 16px; }
.original small { display: block; }
small { color: var(--secondary); font-size: 12px; }
.state { flex: none; margin-left: auto; color: var(--secondary); background: var(--brand-color-fill-secondary); border-radius: 20px; padding: 3px 9px; font-weight: 550; font-size: 12px; gap: 4px; }
.state[data-tone='good'] { color: var(--workbench-success); background: var(--workbench-success-bg); }
.state[data-tone='error'] { color: var(--workbench-danger); background: var(--workbench-danger-bg); }
.state[data-tone='wait'] { color: var(--workbench-warning); background: var(--workbench-warning-bg); }
.state i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.meta { flex-wrap: wrap; gap: 5px 20px; color: var(--secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.results, .other-skills { border-top: 1px solid var(--line); padding-top: 14px; }
.candidate-history h3 { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; font-size: 14px; }
.candidate-history h3 small { font-weight: 400; }
.events { list-style: none; margin: 10px 0 0; padding: 0; }
.events li { position: relative; padding-bottom: 12px; }
.events li:last-child { padding-bottom: 0; }
.events li:not(:last-child)::before { content: ''; position: absolute; top: 29px; bottom: 0; left: 13px; border-left: 1px solid var(--line); }
.event { display: flex; align-items: flex-start; gap: 10px; padding-top: 3px; }
.event>div { min-width: 0; }
.event small { display: block; line-height: 1.6; }
.event time { color: var(--secondary); font-size: 12px; font-variant-numeric: tabular-nums; margin-left: auto; flex: none; }
.marker { flex: none; display: grid; place-items: center; width: 27px; height: 27px; border-radius: 50%; background: var(--brand-color-fill-secondary); color: var(--secondary); }
.marker.done { background: var(--workbench-success-bg); color: var(--workbench-success); }
.record-folds { margin-bottom: -12px; }
.fold { border-top: 1px solid var(--line); }
.fold>summary { min-height: 42px; gap: 8px; font-weight: 550; }
.fold>summary small { font-weight: 400; }
.fold>summary svg:last-child { margin-left: auto; }
.fold>summary svg { color: var(--secondary); }
.fold p, .answer p { line-height: 1.65; white-space: pre-wrap; }
.fold[open] { padding-bottom: 10px; }
summary { cursor: pointer; }
summary::-webkit-details-marker { display: none; }
details[open] > summary > svg:last-child { transform: rotate(180deg); }
.original summary { color: var(--accent-text); min-height: 28px; width: fit-content; font-size: 12px; margin-top: 3px; }
.prompt { font-size: 12px; color: var(--secondary); border-left: 2px solid var(--line); padding-left: 10px; margin: 4px 0; }
.answer { align-items: start; gap: 9px; padding: 11px 13px; border-radius: 9px; background: color-mix(in srgb, var(--accent-text) 6%, var(--brand-color-bg-container)); }
.answer svg { margin-top: 2px; flex: none; color: var(--accent-text); }
.answer p { margin-block: 3px; font-size: 14px; }
.other-skills { color: var(--secondary); font-size: 12px; }
@media (width < 720px), (pointer: coarse) {
  summary, .attempt :deep([data-slot='select-trigger']) { min-height: 44px; }
  .fold>summary, .original summary { min-height: 44px; }
  .meta { gap: 4px 12px; }
  .actor { align-items: start; flex-direction: column; }
}
</style>

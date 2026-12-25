<script setup lang="ts">
import { computed } from 'vue'
import { Bot, ChevronDown, CircleCheck, Clock3, MessageSquareReply, ShieldCheck } from '@lucide/vue'
import SingleSelect from '@/components/SingleSelect.vue'
import type { Attempt, Work } from '@/services/acceptance-board'
import { receipt, localTime } from '@/features/acceptance-board'
import type { BotFileOutcome } from '@yss/protocol/contracts/bot-turn-outcome'
import { jobStatusLabels } from '@/services/workbench-platform'
import BoardSkillReceipt from './BoardSkillReceipt.vue'

const props = defineProps<{ attempt: Attempt; attempts: Attempt[]; task: Work; files?: BotFileOutcome; excerpt?: string }>()
defineEmits<{ select: [job: string] }>()
const status = (key: string) => jobStatusLabels[key] ?? ({
  verifiedExit: '已核实退出', stopped: '已停止', stopping: '停止中', starting: '启动中',
} as Record<string, string>)[key] ?? key
const permission = computed(() => {
  switch (props.attempt.permission) {
    case 'readOnly': return '只读'
    case 'requestEdit': return '写入前询问'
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
      <span><ShieldCheck :size="14" />{{ permission }}</span>
    </div>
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
    <div v-if="summary && !proofs.length && !answers.length && !files?.written?.length" class="results">
      <h3>助手答复摘录</h3>
      <p>{{ summary }}</p>
    </div>
    <div class="brief">
      <div class="brief-title">
        <h3>交付要求</h3>
        <span v-if="attempt.delegation">原委派</span>
        <span v-else>原话题</span>
      </div>
      <p>{{ task.product }}</p>
      <details>
        <summary>交办原文 <ChevronDown :size="14" /></summary>
        <small>执行编号 · {{ attempt.job }}</small>
        <small v-if="attempt.delegation">委派编号 · {{ attempt.delegation }}</small>
        <p class="prompt">{{ task.title }}</p>
      </details>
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
  --secondary: var(--brand-color-text-secondary);
  --line: var(--yss-colors-border);
  --accent-text: var(--yss-color-primary-control-active);
}
.identity, .actor, .state, .meta, .meta span, .brief-title, summary, .answer { display: flex; align-items: center; gap: 6px; }
.attempt :deep([data-slot='select-trigger']) { width: 100%; max-width: 100%; }
.identity { gap: 10px; }
.avatar { display: grid; place-items: center; width: 36px; height: 36px; flex: none; border-radius: 10px; background: var(--yss-colors-primary-bg); color: var(--accent-text); }
.actor { min-width: 0; flex-wrap: wrap; gap: 2px 9px; }
.actor strong { font-size: 16px; }
.brief small { display: block; }
.actor small, .brief-title span, small { color: var(--secondary); font-size: 12px; }
.state { flex: none; margin-left: auto; color: var(--secondary); background: var(--brand-color-fill-secondary); border-radius: 20px; padding: 3px 9px; font-weight: 550; font-size: 12px; gap: 4px; }
.state[data-tone='good'] { color: var(--workbench-success); background: var(--workbench-success-bg); }
.state[data-tone='error'] { color: var(--workbench-danger); background: var(--workbench-danger-bg); }
.state[data-tone='wait'] { color: var(--workbench-warning); background: var(--workbench-warning-bg); }
.state i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.meta { flex-wrap: wrap; gap: 5px 20px; color: var(--secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
.brief, .results, .other-skills { border-top: 1px solid var(--line); padding-top: 12px; }
.brief-title { gap: 9px; margin-bottom: 4px; }
.brief-title h3 { flex: none; }
.brief p, .answer p { line-height: 1.65; white-space: pre-wrap; }
summary { color: var(--accent-text); cursor: pointer; min-height: 26px; width: fit-content; font-size: 12px; margin-top: 3px; }
summary::-webkit-details-marker { display: none; }
details[open] svg { transform: rotate(180deg); }
.prompt { font-size: 12px; color: var(--secondary); border-left: 2px solid var(--line); padding-left: 10px; margin: 4px 0; }
.answer { align-items: start; gap: 9px; padding: 11px 13px; border-radius: 9px; background: color-mix(in srgb, var(--accent-text) 6%, var(--brand-color-bg-container)); }
.answer svg { margin-top: 2px; flex: none; color: var(--accent-text); }
.answer p { margin-block: 3px; font-size: 14px; }
.other-skills { color: var(--secondary); font-size: 12px; }
@media (width < 720px), (pointer: coarse) {
  summary, .attempt :deep([data-slot='select-trigger']) { min-height: 44px; }
  .meta { gap: 4px 12px; }
  .actor { align-items: start; flex-direction: column; }
}
</style>

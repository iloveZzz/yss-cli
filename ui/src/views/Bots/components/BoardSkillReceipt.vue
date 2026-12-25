<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Blocks, Check, ChevronDown, FilePenLine, FileText, GitCompare, ListChecks, MessageCircleQuestion, ShieldCheck, Timer } from '@lucide/vue'
import type { Attempt } from '@/services/acceptance-board'
import { getBotTrace, type BotTrace, type BotTraceStep } from '@/services/workbench-bots'

const props = defineProps<{ attempt: Attempt }>()
const opened = ref(false)
const unavailable = ref(false)
const trace = shallowRef<BotTrace>()

// Keep the original trace local to the open record. Never copy tool targets into the shared board.
watch(opened, async (show, _, onCleanup) => {
  trace.value = undefined
  unavailable.value = false
  if (!show) return
  const { conversation, job, bot } = props.attempt
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  try {
    const result = await getBotTrace(conversation, job, controller.signal)
    if (controller.signal.aborted) return
    if (result.viewerAccess?.restricted || result.job.id !== job ||
        result.job.bot.conversationId !== conversation || result.job.bot.assistantId !== bot) {
      unavailable.value = true
      return
    }
    trace.value = result
  } catch {
    if (!controller.signal.aborted) unavailable.value = true
  }
})

const receipts = computed(() => {
  const t = trace.value
  const evidence = t?.job.bot.effectiveSettings?.skillEvidence
  if (!t || !evidence?.sources?.length) return []
  const steps = new Map(t.steps.map(step => [step.id, step]))
  const calls = (t.readOnlyToolCalls ?? []).filter(call => call.tool === 'read_skill' && !call.masked && !call.restricted)
  return evidence.sources.flatMap(source => {
    const selected = evidence.references?.includes(source.id)
    const reads = calls.filter(c => c.target === source.id || c.target?.startsWith(source.id + '/'))
    if (!selected && !reads.length) return []
    const loaded = reads.filter(c => {
      const step = c.stepId && steps.get(c.stepId)
      return step && step.operation === 'read_skill' && step.outcome === 'completed' && !c.denied && c.hitCount > 0
    })
    return [{
      ...source,
      body: loaded.some(c => c.target === source.id),
      references: [...new Set(loaded.filter(c => c.target !== source.id).map(c => c.target?.slice(source.id.length + 1)))],
      denied: reads.filter(c => c.denied).length,
    }]
  })
})
const actions = computed(() => trace.value?.steps.filter(s =>
  (s.kind === 'tool' && s.operation !== 'read_skill') || s.kind === 'wait') ?? [])
const skills = computed(() => {
  const remaining = new Set(receipts.value)
  const rows = props.attempt.skills.map(text => {
    const match = /^(已选用|已发现) · (.+) · ([^·]*)$/.exec(text)
    const [, state, name, version] = match ?? []
    const receipt = [...remaining].find(item => item.name === name && item.version?.slice(0, 12) === version)
    if (receipt) remaining.delete(receipt)
    return { text, state, name, version, receipt }
  })
  // Older board summaries may omit skills that are still present in the original trace.
  for (const receipt of remaining) {
    rows.push({ text: receipt.id, state: '原轮次', name: receipt.name, version: receipt.version?.slice(0, 12) ?? '', receipt })
  }
  return rows
})
function icon(step: BotTraceStep) {
  if (step.masked) return ListChecks
  if (step.kind === 'wait') {
    if (step.waitType === 'writeApproval' || step.waitResolution === 'approved') return ShieldCheck
    if (step.waitResolution === 'answered') return MessageCircleQuestion
    return Timer
  }
  switch (step.operation) {
    case 'edit': case 'write': return FilePenLine
    case 'read': return FileText
    case 'ask_bot_question': case 'ask_structured_input': return MessageCircleQuestion
    case 'ocr_git_diff': case 'git_diff': return GitCompare
    default: return ListChecks
  }
}
function label(step: BotTraceStep) {
  if (step.masked) return '受限操作'
  if (step.operation !== 'ocr_git_diff' && step.operation !== 'git_diff') return step.title
  return step.title.replace(/^(?:ocr_)?git_diff(?= · |$)/, '查看文件差异').replace(/ · mode=workspace$/, ' · 工作区')
}
function tone(step: BotTraceStep) {
  if (step.waitResolution === 'timedOut' || step.waitResolution === 'invalidated') return 'error'
  if (step.outcome === 'failed' || step.outcome === 'denied' || step.waitResolution === 'denied' || step.exitCode) return 'error'
  if (step.waitResolution === 'approved' || step.waitResolution === 'answered') return 'confirmed'
  if (step.outcome === 'completed') return 'done'
  return 'pending'
}
// Only collapse uninterrupted, successful reads. A failure or wait stays at its original position.
const groups = computed(() => {
  const rows: { step: BotTraceStep; reads: BotTraceStep[] }[] = []
  for (const step of actions.value) {
    const read = step.kind === 'tool' && step.operation === 'read' && !step.masked && tone(step) === 'done'
    const prior = rows.at(-1)
    if (read && prior?.reads.length) prior.reads.push(step)
    else rows.push({ step, reads: read ? [step] : [] })
  }
  return rows
})
const issues = computed(() => actions.value.filter(step => tone(step) === 'error').length)
function outcome(step: BotTraceStep) {
  if (step.waitResolution === 'approved') return '已批准'
  if (step.waitResolution === 'answered') return '已答复'
  if (step.waitResolution === 'denied') return '已拒绝'
  if (step.waitResolution === 'pending') return '等待中'
  if (step.waitResolution === 'timedOut') return '已超时'
  if (step.waitResolution === 'invalidated') return '已失效'
  if (step.exitCode != null) return '退出码 ' + step.exitCode
  if (!step.outcome) return '暂无结果'
  return { completed: '完成', denied: '已拒绝', stopped: '已停止', failed: '失败', unknown: '未知' }[step.outcome]
}
</script>

<template>
  <section class="skill-receipt">
    <details @toggle="opened = ($event.target as HTMLDetailsElement).open">
      <summary>
        <ListChecks :size="16" />执行详情
        <span v-if="trace" class="total">{{ actions.length }} 项</span>
        <span class="toggle">{{ opened ? '收起' : '展开' }}<ChevronDown :size="14" /></span>
      </summary>
      <template v-if="skills.length">
        <h3><Blocks :size="15" />技能记录</h3>
        <div v-for="(skill, i) in skills" :key="skill.text + i" class="skill">
          <div v-if="skill.name" class="skill-line">
            <strong>{{ skill.name }}</strong>
            <code v-if="skill.version">{{ skill.version }}</code>
            <span>{{ skill.state }}</span>
          </div>
          <p v-else>{{ skill.text }}</p>
          <template v-if="skill.receipt">
            <p v-if="skill.receipt.body" class="read"><Check :size="13" />已读取正文</p>
            <p v-else>正文读取未核实</p>
            <p v-if="skill.receipt.denied" class="denied">读取被拒 {{ skill.receipt.denied }} 次</p>
            <p v-for="file in skill.receipt.references" :key="file" class="read">
              <Check :size="13" /><span>已读取 {{ file }}</span>
            </p>
          </template>
        </div>
      </template>
      <p v-if="unavailable" role="status">原轮次不可查，执行情况未知。关闭后可重试。</p>
      <p v-else-if="!trace" role="status">正在核对原轮次…</p>
      <template v-else>
        <p v-if="trace.partial">原始记录不完整，仅展示可核对的部分。</p>
        <p v-if="skills.length && !receipts.length">没有可核实的技能读取回执。</p>
        <h3 v-if="actions.length">操作回执 <span v-if="issues" class="denied">{{ issues }} 项异常</span></h3>
        <ol v-if="actions.length" aria-label="本轮操作时间线">
          <li v-for="{ step, reads } in groups" :key="step.id" :data-tone="tone(step)">
            <span class="node"><component :is="icon(step)" :size="13" /></span>
            <details v-if="reads.length > 1" class="read-group">
              <summary>读取工程文件 · {{ reads.length }} 次 <ChevronDown :size="13" /></summary>
              <p v-for="item in reads" :key="item.id">{{ label(item) }}</p>
            </details>
            <span v-else class="label">{{ label(step) }}</span>
            <span class="outcome"><Check v-if="tone(step) === 'done'" :size="12" />{{ outcome(step) }}</span>
          </li>
        </ol>
        <p v-else>没有可查的工具操作或等待记录。</p>
        <p class="note">{{ skills.length ? '仅展示本轮操作，读取技能不代表验证通过。' : '仅展示本轮操作，执行结束不代表验收通过。' }}</p>
      </template>
    </details>
  </section>
</template>

<style scoped>
.skill-receipt { font-size: 12px; line-height: 1.55; border-top: 1px solid var(--line); }
h3, summary, .skill-line, .toggle, .read, .outcome { display: flex; align-items: center; gap: 6px; }
h3, summary { font-size: 13px; font-weight: 600; }
.skill { margin-top: 8px; color: var(--secondary); }
.skill-line { flex-wrap: wrap; gap: 3px 8px; }
.skill-line strong { font-size: 13px; color: var(--brand-color-text); font-weight: 550; }
.skill-line code { font-size: 11px; }
.skill-line > span { margin-left: auto; font-weight: 500; }
.read { margin-top: 3px; }
.read svg { color: var(--workbench-success); flex: none; }
h3 { margin-block: 8px; }
summary { min-height: 40px; cursor: pointer; }
summary::-webkit-details-marker { display: none; }
.toggle, .total { font-weight: 450; font-size: 12px; color: var(--secondary); }
.toggle { margin-left: auto; gap: 3px; color: var(--accent-text); }
details[open] .toggle svg { transform: rotate(180deg); }
.read-group { padding-bottom: 8px; }
.read-group summary { min-height: 23px; font-size: 12px; font-weight: 500; }
.read-group[open] svg { transform: rotate(180deg); }
.read-group p { color: var(--secondary); margin-top: 4px; }
li {
  display: grid;
  grid-template-columns: 23px minmax(0, 1fr) auto;
  align-items: start;
  gap: 9px;
  min-height: 34px;
  position: relative;
}
li:not(:last-child)::before { content: ''; position: absolute; left: 11px; top: 24px; bottom: 1px; border-left: 1px solid var(--line); }
.node { display: grid; place-items: center; width: 23px; height: 23px; border-radius: 50%; background: var(--brand-color-fill-secondary); color: var(--secondary); }
.label, .outcome { padding-block: 2px 10px; }
.outcome { gap: 3px; color: var(--secondary); }
[data-tone='done'] .outcome svg, [data-tone='confirmed'] .outcome { color: var(--workbench-success); }
[data-tone='confirmed'] .node { color: var(--workbench-success); background: var(--workbench-success-bg); }
[data-tone='error'] .outcome, .denied { color: var(--workbench-danger); }
[data-tone='error'] .node { background: var(--workbench-danger-bg); color: var(--workbench-danger); }
[data-tone='pending'] .outcome { color: var(--workbench-warning); }
.note { color: var(--secondary); margin-top: 4px; }
@media (width < 720px), (pointer: coarse) { summary, .read-group summary { min-height: 44px; } }
</style>

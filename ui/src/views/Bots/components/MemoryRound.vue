<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { Brain, FileText } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { errorMessage } from '@/services/workbench'
import { getBotTrace, type BotConversationView, type BotTrace } from '@/services/workbench-bots'
import { modes, type Entry } from '../schemas/context'

const props = defineProps<{ view: BotConversationView; entries: Entry[]; applicable: Entry[]; blocked: boolean }>()
const emit = defineEmits<{ show: [key: string]; ignore: [entry: Entry]; denied: [] }>()
const route = useRoute()
const round = shallowRef('')
const trace = shallowRef<BotTrace>()
const error = shallowRef('')
const refresh = shallowRef(0)
const pending = shallowRef(false)
const choices = computed(() => props.view.rounds.map((r,i) => ({ value: r.id, label: '第 ' + (i+1) + ' 轮' })).reverse())
const job = computed(() => props.view.rounds.find(r => r.id === round.value))
const injection = computed(() => trace.value?.contextInjection)
const snapshot = computed(() => trace.value?.contextStatus)
const stats = computed(() => snapshot.value?.policyVersion === 'legacy' ? undefined : snapshot.value?.stats)
const reading = computed(() => {
  const sample = snapshot.value?.lastMeasuredUsage ?? snapshot.value?.currentUsage
  if (sample) return { ...sample, ratio: sample.size ? sample.used / sample.size : null }
  return trace.value?.contextUsage
})
const comparison = computed(() => {
  const info = snapshot.value?.compression
  if (!info || !['verified', 'ineffective'].includes(info.state) || info.before == null || info.after == null) return
  return info.before.toLocaleString() + ' → ' + info.after.toLocaleString() + ' tokens'
})
const mode = computed(() => injection.value?.contextMode ?? job.value?.bot.contextMode)
const evidence = computed(() => injection.value?.memoryUsage?.items.map(hit => {
  const key = hit.source + ':' + hit.id
  const entry = props.entries.find(e => e.key === key)
  return { ...hit, key, entry, canIgnore: entry?.personal && (entry.row.revision ?? 1) === hit.revision && props.applicable.includes(entry) }
}))
watch([() => props.view.conversation.id, () => route.query.at, () => choices.value[0]?.value], ([id, at], [previousId, previousAt]) => {
  if (id === previousId && at === previousAt && job.value) return
  round.value = choices.value.find(c => c.value === at)?.value ?? choices.value[0]?.value ?? ''
}, { immediate: true })
watch([round, () => job.value?.status, refresh, () => props.view.contextSession?.invalidatedNeedsFresh], async (_,__,cleanup) => {
  trace.value = undefined
  error.value = ''
  pending.value = false
  if (!job.value || props.view.contextSession?.invalidatedNeedsFresh) return
  const req = new AbortController()
  cleanup(() => req.abort())
  pending.value = true
  try {
    const result = await getBotTrace(props.view.conversation.id, round.value, req.signal)
    if (req.signal.aborted) return
    if (result.viewerAccess?.restricted) error.value = '当前无权查看本轮明细。'
    else trace.value = result
  } catch (e) {
    if (!req.signal.aborted) { error.value = errorMessage(e); emit('denied') }
  } finally { if (!req.signal.aborted) pending.value = false }
}, { immediate: true })
</script>
<template>
  <section class="mc-panel">
    <div class="mc-line"><strong>使用明细</strong><SingleSelect v-if="choices.length" v-model="round" aria-label="选择轮次" :options="choices" /></div>
    <p v-if="view.contextSession?.invalidatedNeedsFresh" class="mc-note">此话题已封闭，请新建干净话题。原执行回执可在 Bot 里核对。</p>
    <p v-else-if="!job" class="mc-note">本话题尚无已发送记录。</p>
    <LoadingSkeleton v-else-if="pending" variant="detail" label="正在读取本轮记录" />
    <p v-else-if="error" role="alert">{{ error }} <Button variant="outline" size="sm" @click="refresh++">重试</Button></p>
    <template v-else>
      <div class="mc-line"><strong>末次占用 · {{ reading?.ratio != null ? Math.round(reading.ratio * 100) + '%' : '未采集' }}</strong>
        <span v-if="reading?.used != null">{{ reading.used.toLocaleString() }} / {{ reading.size?.toLocaleString() ?? '未采集' }} tokens</span>
      </div>
      <progress v-if="reading?.ratio != null" :value="reading.ratio" max="1" aria-label="末次占用" />
      <dl>
        <dt>当时模式</dt><dd>{{ mode ? modes[mode] : '未采集' }} · {{ job.bot.assistantName }} · {{ new Date(job.createdAt).toLocaleString() }}</dd>
        <dt v-if="reading">读数来源</dt><dd v-if="reading">{{ snapshot?.host || trace?.runtime?.host || injection?.recovery?.host || '宿主' }} · {{ typeof reading.reportedAt === 'number' ? '开始后 ' + (reading.reportedAt / 1000).toFixed(1) + ' 秒' : new Date(reading.reportedAt).toLocaleString() }}</dd>
        <dt>历史</dt><dd>{{ injection?.sessionResumed ? '原生续接 · 已有常驻内容不重复加入' : injection?.coldRebuildReason || (injection ? '新建上下文' : '未采集') }}</dd>
        <template v-if="injection?.recovery">
          <dt>恢复轮次</dt><dd>{{ injection.recovery.rounds?.join('、') || '无' }}{{ injection.recovery.unknownReceipt ? ' · 回执待核实' : '' }}</dd>
        </template>
        <dt>新增常驻</dt><dd>{{ injection?.sessionResumed ? '已续接，沿用原有内容' : '个人 ' + (injection?.residentMemoryCount ?? '未采集') + ' · 工程 ' + (injection?.residentFactCount ?? '未采集') }}</dd>
        <dt>手选历史</dt><dd>{{ injection?.historyReferenceBytes == null ? '未采集' : injection.historyReferenceBytes + ' 字节' }}</dd>
        <dt>动态选入</dt><dd>个人 {{ injection?.dynamicMemoryCount ?? '未采集' }} · 工程 {{ injection?.dynamicFactCount ?? '未采集' }} · 引用未核实</dd>
        <dt>近期简报</dt><dd>{{ injection?.recentWorkCount ?? '未采集' }}</dd>
        <dt>工具结果</dt><dd v-if="stats">已收起 {{ stats.projections }} 项，取回 {{ stats.restored }} 次，合并 {{ stats.deduplicated }} 次</dd><dd v-else>未采集</dd>
        <dt>整理结果</dt><dd>{{ comparison || (trace?.hostCompacted ? '宿主已整理' : injection?.automaticContext ? '工作台已整理' : '未采集') }}{{ comparison ? '' : ' · 缺少同口径前后读数，无法比较' }}</dd>
      </dl>
      <p v-if="injection?.ignoredMemoryIds?.length" class="mc-note">本轮忽略 {{ injection.ignoredMemoryIds.length }} 条，已跳过自动历史恢复和近期简报。</p>
      <hr /><strong>动态选入依据</strong>
      <p v-if="!evidence?.length">{{ evidence ? '本轮未选入动态条目' : '未采集' }}</p>
      <div v-for="hit in evidence" :key="hit.key" class="mc-row mc-hit">
        <component :is="hit.entry?.personal ? Brain : FileText" :size="16" />
        <span class="grow">{{ !hit.entry ? '原件已失效或受限' : hit.entry.row.revision === hit.revision ? hit.entry.label : hit.topic }}<small>{{ hit.source === 'personal' ? '个人记忆' : '工程事实' }} · {{ hit.entry ? hit.reason : '来源受限' }} · 版本 {{ hit.revision }}</small></span>
        <Button v-if="hit.entry" variant="ghost" size="sm" @click="emit('show',hit.key)">查看记忆</Button>
        <Button v-if="hit.canIgnore" size="sm" variant="outline" :disabled="blocked" @click="emit('ignore',hit.entry!)">下一轮忽略</Button>
      </div>
      <small v-if="injection?.memoryUsage?.omitted">{{ injection.memoryUsage.omitted }} 条未选入 · {{ injection.memoryUsage.omittedReasons?.join('、') }}</small>
    </template>
  </section>
</template>

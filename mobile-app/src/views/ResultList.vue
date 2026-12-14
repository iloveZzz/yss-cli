<script setup lang="ts">
import { computed } from 'vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { str, rows, row, stateText, type Row } from '@/stores/mobile-data'
import RoundResult from './RoundResult.vue'
import Control from '@/ui/Control.vue'
defineProps<{
  answer: (r: Row) => string | undefined
  agent: (id: unknown) => string
  copyTopic: (r?: unknown) => void
}>()
const hub = useMobileHubStore(),
  c = hub.cockpit,
  id = c.hostId
const h = computed(() => hub.hosts[id]),
  matter = computed(() => hub.activeMatter)
const worktrees = computed(() =>
  c.delegations
    .map((v) => row(v.task))
    .filter((t) => t.worktreeResult && (!hub.matterId || t.matterId === hub.matterId)),
)
const labels: Record<string, string> = {
  written: '已写回，待复验',
  candidate: '成果已生成，待写回',
  review: '工作树待核对',
  reclaimed: '工作树已回收',
}
</script>
<template>
  <section v-for="t in worktrees" :key="str(t.id)" class="box stack">
    <strong>{{ t.title }} · {{ labels[str(t.worktreeResult)] || '待核对' }}</strong>
    <p>第 {{ t.attemptCount }} 次执行 · {{ t.calleeAssistantNameSnapshot }}</p>
  </section>
  <section v-if="matter?.final" class="box stack">
    <strong>事项结论</strong>
    <p class="message">{{ matter.final }}</p>
  </section>
  <section
    v-for="r in c.rounds.filter(
      (r) =>
        (hub.selected?.resultVersion === undefined || hub.selected.jobId === r.id) &&
        (answer(r) || !['queued', 'running', 'waitingInput'].includes(str(r.status))) &&
        str(row(r.bot).matterId) === hub.matterId,
    )"
    :key="str(r.id)"
    class="box stack"
  >
    <small>{{ agent(row(r.bot).assistantId) }} · {{ stateText(r.status) }}</small>
    <p v-if="hub.selected?.resultVersion && hub.selected.resultVersion !== r.updatedAt">提醒对应旧版。当前显示主机最新成果，请重新核对。</p>
    <p v-if="row(r.error).message">{{ row(r.error).message }} · 已保留的内容见下方，请回桌面核对。</p>
    <p v-if="r.desktopOpenedAt">桌面已打开 · {{ r.desktopOpenedAt }}</p>
    <Control variant="ghost" @click="copyTopic(r)">复制本版成果路径</Control>
    <RoundResult
      :key="str(r.id) + str(r.updatedAt)"
      :job="str(r.id)"
      :excerpt="answer(r) || ''"
      :supported="h?.capabilities?.mobileResult === 1"
    />
  </section>
  <section v-for="(e, i) in rows(matter?.evidence)" :key="i" class="box stack">
    <b>{{
      e.stale ? '旧版证据' : e.passed === true ? '验证通过' : e.passed === false ? '未通过' : '待核对'
    }}</b>
    <small>{{ e.environment }} · {{ e.source }} · {{ e.at }}</small>
    <p>预期　{{ e.expected }}</p>
    <p>实际　{{ e.actual }}</p>
    <p v-if="e.steps">步骤　{{ e.steps }}</p>
    <p v-if="e.uncovered">未覆盖　{{ e.uncovered }}</p>
  </section>
  <section v-for="t in rows(matter?.tasks)" :key="str(t.id)" class="box stack">
    <b>{{ t.title }} · {{ stateText(t.status) }}</b>
    <p>{{ t.reason || t.summary }}</p>
  </section>
  <details v-if="matter?.changedFiles" class="box">
    <summary>变更文件</summary>
    {{ matter.changedFiles }}
  </details>
  <Control
    v-for="d in rows(matter?.deliveries)"
    :key="str(d.id)"
    variant="outline"
    @click="
      () => {
        hub.engineering = true
        hub.leaveCockpit()
        hub.activeTab = 'bots'
        hub.delivery.open(id, str(d.id))
      }
    "
    >交付 {{ d.title || d.id }} · {{ stateText(d.status) }}</Control
  >
  <p class="hint">
    {{ c.conversation?.archived ? '原话题已归档。' : '' }}交互试验、写回和正式签收请前往桌面原话题。
  </p>
  <Control variant="outline" @click="copyTopic">复制桌面话题路径</Control>
</template>

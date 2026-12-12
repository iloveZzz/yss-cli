<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { ChevronRight, WifiOff, CheckCircle2, FileDiff, AppWindow } from '@lucide/vue'
import type { Host, Task, Phase } from './model'
import InboxRow from '@mobile/InboxRow.vue'
import FeltAvatar from './FeltAvatar.vue'
const props = defineProps<{
  current: string
  other: { id: string; count: number }[]
  groups: Task[][]
  cached: Host[]
  hosts: Host[]
  captions: Record<Phase, string>
}>()
defineEmits<{ select: [id: string]; open: [task: Task, source: DOMRect] }>()
const host = (id: string) => props.hosts.find((h) => h.id === id)!
function impact(t: Task) {
  if (t.phase === 'write') return t.changes?.length ? '写入 ' + t.changes.length + ' 个文件' : '待补差异'
  if (t.phase === 'gui') return '置前 1 次'
  if (t.phase === 'running' && t.id === 'sync' && !t.receipt) return '比对重试顺序'
  if (t.phase === 'done' && t.id === 'report') return '6 批已结清'
  return props.captions[t.phase]
}
</script>
<template>
  <section v-for="(g, i) in groups" :key="i" class="inbox-section">
    <div class="section row">
      <h3>
        {{ ['待你处理', '进行中', '近期会话与结果'][i] }}
        <span>{{ cached.length && !g.length ? '待同步' : g.length }}</span>
      </h3>
      <small v-if="i === 0 && cached.length" role="status" class="offline-stamp"
        ><WifiOff />{{ cached.map((a) => a.id).join('、') }} 离线 · 08:54 缓存</small
      >
    </div>
    <div v-if="i === 0 && current && !g.length && !cached.length && other.length" class="empty scope-complete">
      <strong><CheckCircle2 />{{ current }} 的待办已处理完</strong>
      <Button variant="ghost" @click="$emit('select', other.length === 1 ? other[0].id : '')">
        查看{{ other.length === 1 ? ' ' + other[0].id + ' 的' : '全部主机的' }}
        {{ other.reduce((sum, x) => sum + x.count, 0) }} 条待办<ChevronRight />
      </Button>
    </div>
    <div v-else-if="!g.length" class="empty">
      <CheckCircle2 v-if="i === 0 && !cached.length" />
      {{ cached.length ? '暂无缓存记录，联网后更新' : i === 0 ? '当前范围没有待处理事项' : '暂无记录' }}
    </div>
    <div v-else class="group-list">
      <Button
        v-for="t in g"
        :key="t.id"
        variant="ghost"
        class="task-row"
        :data-card="t.id"
        :aria-description="captions[t.phase] + '，' + t.desc"
        @click="$emit('open', t, ($event.currentTarget as HTMLElement).getBoundingClientRect())"
      >
        <InboxRow
          :title="t.title"
          :time="t.time"
          :phase="t.phase"
          :project="t.project"
          :device="host(t.host).name"
          :fingerprint="t.host"
          :bot="t.bot"
          :server="t.host === '7B12'"
          :offline="!host(t.host).online"
        >
          <template #avatar><FeltAvatar :bot="t.bot" :host="t.host" /></template>
          <FileDiff v-if="t.phase === 'write'" /><AppWindow v-else-if="t.phase === 'gui'" />{{ impact(t) }}
        </InboxRow>
      </Button>
    </div>
  </section>
</template>

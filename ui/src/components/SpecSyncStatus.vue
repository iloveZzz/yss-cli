<script setup lang="ts">
import { computed, ref } from 'vue'
import { RefreshCw } from '@lucide/vue'
import type { Reader } from '@/services/spec-reader'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useSpecSync } from '@/hooks/useSpecSync'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { dateLabel } from '@/services/workbench'

const props = defineProps<{ reader?: Reader; stale?: boolean }>()
const { results, busy, failure, manual, refresh } = useSpecSync()
const { catalog } = useWorkbenchCatalog()
const open = ref(false)
const issue = computed(() => props.stale || !!props.reader?.notices.length ||
  results.value.some(row => row.warnings.length > 0 || props.reader && row.contentVersion !== props.reader.version))
const checked = computed(() => {
  const row = results.value[0]
  if (!row) return ''
  const at = row.deliveryReadAt && row.deliveryReadAt > row.finishedAt ? row.deliveryReadAt : row.finishedAt
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
})
const notices = computed(() => props.reader?.notices.filter(notice =>
  !results.value.some(row => row.warnings.some(warning => warning.endsWith(notice)))))
function warningLabel(message: string) {
  const prefix = props.reader?.sourcePath + ' · '
  return message.startsWith(prefix) ? message.slice(prefix.length) : message
}
const label = computed(() => {
  if (busy.value) return '正在同步规格…'
  if (props.reader) {
    if (failure.value) return '同步失败'
    if (issue.value) return '同步待核对'
    if (results.value[0]?.deliveryRemoved) return '交付记录已减少 · ' + checked.value
    return checked.value ? '已同步 · ' + checked.value : '尚未同步'
  }
  if (failure.value) return failure.value
  if (!results.value.length) return ''
  const time = dateLabel(results.value.map(row => row.finishedAt).sort().at(-1) ?? null)
  const count = results.value.filter(row => row.warnings.length).length
  if (count) return '同步待核对 · ' + count + ' 个工程'
  if (!manual.value) return '最近同步 ' + time
  const total = (key: 'added' | 'contentChanged' | 'stateChanged') => results.value.reduce((n, row) => n + row[key], 0)
  return '同步完成 · 新增 ' + total('added') + ' · 内容变化 ' + total('contentChanged') + ' · 状态变化 ' + total('stateChanged')
})
const name = (id: string) => catalog.value?.projects.find(p => p.id === id)?.name ?? '当前工程'
</script>

<template>
  <div v-if="reader" class="reader-sync">
    <button type="button" class="sync-detail" aria-label="查看规格同步详情" @click="open = true">
      <span role="status" class="sync-state" :class="{ warning: issue || failure, ready: checked && !issue && !failure && !busy }">
        {{ label }}
      </span>
      <span>需求 {{ reader.frs.length }} · 验收 {{ reader.acs.length }} · 证据 {{ reader.evidence.length }}</span>
    </button>
    <Button variant="outline" size="sm" :disabled="busy" @click="refresh()">
      <RefreshCw :class="{ 'motion-safe:animate-spin': busy }" />{{ busy ? '同步中…' : '同步最新' }}
    </Button>
  </div>
  <span v-else-if="label" class="spec-sync" role="status">
    <button type="button" :disabled="busy" :class="{ warning: issue || failure }" @click="open = true">
      {{ label }}<span v-if="!busy && (issue || failure)"> · 查看详情</span>
    </button>
  </span>
  <Dialog v-model:open="open">
    <DialogContent class="max-h-[min(420px,calc(100dvh-2rem))] grid-rows-[auto_minmax(2rem,1fr)]">
      <DialogHeader>
        <DialogTitle>规格同步详情</DialogTitle>
        <DialogDescription>保存后自动核对关联文件，每 5 分钟补查一次。手动同步只核对当前范围。</DialogDescription>
      </DialogHeader>
      <div class="sync-body">
        <p v-if="failure" role="alert">{{ failure }}</p>
        <template v-if="reader">
          <p v-if="reader.version">正文版本 <code :title="reader.version">{{ reader.version.slice(0, 12) }}</code></p>
          <p v-if="reader.issues?.length">另有 {{ reader.issues.length }} 条格式或关联提示，请在「需求与验收」核对。</p>
          <p v-if="stale" class="warning">页面读取失败，仍显示上次内容。</p>
          <p v-for="notice in notices" :key="notice" class="warning">{{ notice }}</p>
        </template>
        <section v-for="row in results" :key="row.projectId">
          <strong>{{ name(row.projectId) }} · {{ row.checked }} 份规格</strong>
          <p>最近检查 {{ dateLabel(row.finishedAt) }}</p>
          <p>最近完整同步 {{ dateLabel(row.lastSuccess ?? null) }}</p>
          <p>新增 {{ row.added }} · 正文变化 {{ row.contentChanged }} · 登记或关联材料变化 {{ row.stateChanged }}</p>
          <p v-if="row.deliveryReadAt">交付变化 {{ dateLabel(row.deliveryReadAt) }} · {{ row.deliveryChanged }} 份规格</p>
          <p v-if="row.deliveryRemoved" class="warning">此前可读的交付记录已移除或无法核实，当前只列出可查记录。</p>
          <p v-if="row.team !== 'local'">
            {{ row.team === 'online' ? '团队在线' : row.team === 'cached' ? '团队离线缓存' : '团队进度待核实' }}
            {{ row.teamReadAt && dateLabel(row.teamReadAt) }}
          </p>
          <p v-for="(warning, index) in row.warnings" :key="index" class="warning">{{ warningLabel(warning) }}</p>
        </section>
      </div>
      <Button v-if="issue || failure" :disabled="busy" @click="refresh(true)">
        {{ busy ? '同步中…' : '重试失败项' }}
      </Button>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.reader-sync { display:flex; margin-left:auto; align-items:center; gap:14px; flex:none }
.sync-detail { display:grid; justify-items:end; color:var(--workbench-secondary); font-size:12px; line-height:1.6; cursor:pointer; font-variant-numeric:tabular-nums }
.sync-detail:hover .sync-state { text-decoration:underline }
.sync-state { font-weight:550 }
.ready { color:var(--workbench-action-hover) }
.ready::before { content:''; display:inline-block; width:6px; height:6px; border-radius:50%; background:currentColor; margin-right:6px; vertical-align:2px }
@container reader (max-width:700px) {
  .reader-sync { width:100%; justify-content:space-between; gap:6px }
  .sync-detail { justify-items:start }
}
.spec-sync { display:inline-flex; min-width:0; font-size:12px; color:var(--brand-color-text-secondary); }
.spec-sync button { text-align:start; overflow-wrap:anywhere; cursor:pointer; }
.spec-sync button:hover { text-decoration:underline; }
.sync-body { overflow:auto; overscroll-behavior:contain; font-size:13px; overflow-wrap:anywhere; }
.sync-body section + section { margin-top:16px; }
.sync-body p { margin:4px 0; }
.warning { color:var(--brand-color-text-warning, #aa5700); }
</style>

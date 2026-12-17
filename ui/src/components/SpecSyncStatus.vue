<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useSpecSync } from '@/hooks/useSpecSync'
import { useWorkbenchCatalog } from '@/hooks/useWorkbenchReads'
import { dateLabel } from '@/services/workbench'

const { results, busy, failure, manual, refresh } = useSpecSync()
const { catalog } = useWorkbenchCatalog()
const open = ref(false)
const issue = computed(() => results.value.some(row => row.warnings.length > 0))
const label = computed(() => {
  if (busy.value) return '正在同步规格…'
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
  <span v-if="label" class="spec-sync" role="status">
    <button type="button" :disabled="busy" :class="{ warning: issue || failure }" @click="open = true">
      {{ label }}<span v-if="!busy && (issue || failure)"> · 查看详情</span>
    </button>
  </span>
  <Dialog v-model:open="open">
    <DialogContent>
      <DialogHeader>
        <DialogTitle>规格同步详情</DialogTitle>
        <DialogDescription>服务运行时每 5 分钟同步启用的工程。手动刷新只核对当前范围。</DialogDescription>
      </DialogHeader>
      <div class="sync-body">
        <p v-if="failure" role="alert">{{ failure }}</p>
        <section v-for="row in results" :key="row.projectId">
          <strong>{{ name(row.projectId) }} · {{ row.checked }} 份规格</strong>
          <p>最近同步 {{ dateLabel(row.finishedAt) }}</p>
          <p v-if="row.lastSuccess && row.lastSuccess !== row.finishedAt">最近完整同步 {{ dateLabel(row.lastSuccess) }}</p>
          <p>新增 {{ row.added }} · 内容变化 {{ row.contentChanged }} · 状态变化 {{ row.stateChanged }}</p>
          <p v-if="row.team !== 'local'">
            {{ row.team === 'online' ? '团队在线' : row.team === 'cached' ? '团队离线缓存' : '团队进度待核实' }}
            {{ row.teamReadAt && dateLabel(row.teamReadAt) }}
          </p>
          <p v-for="(warning, index) in row.warnings" :key="index" class="warning">{{ warning }}</p>
        </section>
      </div>
      <Button v-if="issue || failure" :disabled="busy" @click="refresh(true)">
        {{ busy ? '同步中…' : '重试失败项' }}
      </Button>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.spec-sync { display:inline-flex; min-width:0; font-size:12px; color:var(--brand-color-text-secondary); }
.spec-sync button { text-align:start; overflow-wrap:anywhere; cursor:pointer; }
.spec-sync button:hover { text-decoration:underline; }
.sync-body { max-height:55vh; overflow:auto; font-size:13px; overflow-wrap:anywhere; }
.sync-body section + section { margin-top:16px; }
.sync-body p { margin:4px 0; }
.warning { color:var(--brand-color-text-warning, #aa5700); }
</style>

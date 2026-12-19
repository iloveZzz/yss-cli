<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, shallowRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { overviewOrigin, returnToBotOverview } from '@/domains/bot'
import DisclosurePanel from '@/components/DisclosurePanel.vue'
import QueryCollapseToggle from '@/components/QueryCollapseToggle.vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { dateLabel, errorMessage } from '@/services/workbench'
import {
  getUnifiedQueue,
  runQueueCommand,
  updateQueueSettings,
  verifyQueueClosure,
  type QueueItemStatus,
  type StoredQueueItem,
  type UnifiedQueueListResult,
} from '@/services/workbench-autonomy'

const route = useRoute()
const router = useRouter()
let focusedQueue = ''
const data = shallowRef<UnifiedQueueListResult>()
const includeTerminal = shallowRef(false)
const maxConcurrent = shallowRef(2)
const collapsed = shallowRef(false)
const loading = shallowRef(false)
const busyId = shallowRef('')
const error = shallowRef('')
const notice = shallowRef('')
let abortCtrl: AbortController | undefined

const statusLabels: Record<QueueItemStatus, string> = {
  queued: '排队中',
  running: '运行中',
  paused: '重启已暂停',
  suspended: '挂起待处置',
  revoking: '撤权封闭中',
  revoking_paused: '撤权中断待核实',
  manual_handoff: '已交人工',
  completed: '已完成',
  terminated: '已终结',
}

async function load() {
  abortCtrl?.abort()
  const requested = typeof route.query.queue === 'string' ? route.query.queue : ''
  const ctrl = new AbortController()
  abortCtrl = ctrl
  loading.value = true
  error.value = ''
  try {
    const res = await getUnifiedQueue(includeTerminal.value, ctrl.signal)
    if (ctrl.signal.aborted) return
    data.value = res
    maxConcurrent.value = res.settings.maxConcurrentProjects
    if (requested && requested !== focusedQueue) {
      await nextTick()
      if (ctrl.signal.aborted) return
      const target = document.getElementById('overview-queue-' + requested) ?? document.getElementById('overview-queue-heading')
      target?.scrollIntoView({ block: 'nearest' })
      target?.focus({ preventScroll: true })
      focusedQueue = requested
    }
  } catch (cause) {
    if (!ctrl.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (abortCtrl === ctrl) loading.value = false
  }
}

async function saveConcurrency() {
  if (!data.value) return
  busyId.value = 'settings'
  error.value = ''
  notice.value = ''
  try {
    const updated = await updateQueueSettings(data.value.settings.version, maxConcurrent.value)
    notice.value = `跨工程并发上限已更新为 ${updated.maxConcurrentProjects}。`
    await load()
  } catch (cause) {
    error.value = errorMessage(cause)
    await load()
  } finally {
    busyId.value = ''
  }
}

const ackExternalMap = ref<Record<string, boolean>>({})

const groupedItems = computed(() => {
  const groups = new Map<string, StoredQueueItem[]>()
  for (const item of data.value?.items ?? []) {
    const key = item.projectCanonicalKey || item.projectId
    const list = groups.get(key)
    if (list) list.push(item)
    else groups.set(key, [item])
  }
  return Array.from(groups.entries()).map(([projectKey, items]) => ({ projectKey, items }))
})

function itemDestination(item: StoredQueueItem): string | null {
  if (item.ref.deliveryId) {
    const qs = item.ref.mandateId ? `?section=mandate&mandate=${encodeURIComponent(item.ref.mandateId)}` : ''
    return `/bots/deliveries/${encodeURIComponent(item.ref.deliveryId)}${qs}`
  }
  if (item.ref.specId) {
    return `/specs/${encodeURIComponent(item.ref.specId)}`
  }
  return null
}

async function verifyClosure(item: StoredQueueItem, forceKill = false) {
  busyId.value = item.id
  error.value = ''
  notice.value = ''
  try {
    await verifyQueueClosure(item.id, item.version, forceKill)
    notice.value = forceKill
      ? `已强制终结残留进程组并确认「${item.title}」写入通道封闭。`
      : `已核实队列项「${item.title}」关联进程封闭状态。`
    await load()
  } catch (cause) {
    error.value = errorMessage(cause)
    await load()
  } finally {
    busyId.value = ''
  }
}

async function dispatchAction(item: StoredQueueItem, action: 'resume' | 'manual_handoff' | 'cancel' | 'terminate') {
  busyId.value = item.id
  error.value = ''
  notice.value = ''
  try {
    await runQueueCommand(item.id, {
      action,
      version: item.version,
      ...(action === 'resume' && ackExternalMap.value[item.id] ? { acknowledgeExternalModification: true } : {}),
    })
    ackExternalMap.value[item.id] = false
    notice.value = `已对「${item.title}」执行 ${action}。`
    await load()
  } catch (cause) {
    error.value = errorMessage(cause)
    await load()
  } finally {
    busyId.value = ''
  }
}

watch(() => route.query.queue, requested => {
  if (requested) {
    collapsed.value = false
    includeTerminal.value = true
  }
  focusedQueue = ''
  void load()
}, { immediate: true })
onUnmounted(() => abortCtrl?.abort())
</script>

<template>
  <section class="panel mb-3 flex-none p-3 sm:p-4" aria-label="统一有界自驱队列">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0">
        <a v-if="route.query.from === overviewOrigin" :href="router.resolve('/bots').href" class="release-link"
          @click.exact.prevent="returnToBotOverview(router)">返回总览</a>
        <h2 id="overview-queue-heading" tabindex="-1" class="text-base font-semibold">统一崩溃安全队列</h2>
        <span v-if="data" class="text-xs text-muted-foreground" :class="{ invisible: !collapsed }">
          {{ data.items.length ? `${data.items.length} 项队列` : '无活跃队列项' }}
        </span>
      </div>
      <QueryCollapseToggle v-model:collapsed="collapsed" aria-controls="job-queue" label="队列" />
    </div>
    <DisclosurePanel id="job-queue" :collapsed="collapsed">
      <div class="space-y-2.5 pt-2">
        <div class="flex flex-wrap items-center gap-2">
          <p class="flex-auto text-xs text-muted-foreground">
            同工程写操作严格串行，跨工程受控并发；服务重启后按状态停稳，须核实进程封闭后显式恢复。
          </p>
          <label class="flex items-center gap-1.5 text-xs">
            <span>跨工程并发上限</span>
            <input
              v-model.number="maxConcurrent"
              type="number"
              min="1"
              :max="data?.settings.limit ?? 4"
              class="w-16 rounded border bg-background px-2 py-1 text-xs"
            />
          </label>
          <Button type="button" variant="outline" size="sm" :disabled="busyId === 'settings' || !data" @click="saveConcurrency">
            保存并发上限
          </Button>
          <label class="flex items-center gap-1.5 text-xs">
            <input v-model="includeTerminal" type="checkbox" @change="load()" /> 显示已终结
          </label>
          <Button type="button" variant="outline" size="sm" :disabled="loading" @click="load()">
            {{ loading ? '刷新中…' : '刷新队列' }}
          </Button>
        </div>
        <Alert v-if="error" variant="destructive">
          <AlertDescription class="text-current">{{ error }}</AlertDescription>
        </Alert>
        <p v-if="route.query.queue && data && !data.items.some(item => item.id === route.query.queue)" role="status" class="muted">原队列项已不可访问。</p>
        <p v-if="notice" class="text-xs text-muted-foreground" role="status">{{ notice }}</p>

        <div v-if="data && data.items.length === 0" class="rounded border p-3 text-sm text-muted-foreground">
          当前无活跃队列项。
        </div>

        <div v-else-if="data" v-scroll-edges class="workbench-scroll workbench-scroll-gutter scroll-fade-y max-h-[380px] space-y-3 overflow-y-auto pr-1">
          <div v-for="group in groupedItems" :key="group.projectKey" class="space-y-1.5">
            <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>串行工程组：<code>{{ group.projectKey }}</code></span>
              <span>{{ group.items.length }} 项</span>
            </div>
            <ul class="space-y-2">
              <li v-for="item in group.items" :id="'overview-queue-' + item.id" :key="item.id" tabindex="-1" class="flex flex-wrap items-center justify-between gap-2 rounded border p-3 text-sm">
                <div class="min-w-0 space-y-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <Badge :variant="item.status === 'revoking_paused' || item.status === 'paused' ? 'destructive' : 'secondary'">
                      {{ statusLabels[item.status] }}
                    </Badge>
                    <strong class="truncate">{{ item.title }}</strong>
                    <span class="text-xs text-muted-foreground">#{{ item.seq }} · {{ item.kind }}</span>
                    <RouterLink v-if="itemDestination(item)" :to="itemDestination(item)!" class="release-link text-xs">
                      打开原任务
                    </RouterLink>
                  </div>
                  <p class="text-xs text-muted-foreground">
                    工程键：<code>{{ item.projectCanonicalKey }}</code> · 更新于 {{ dateLabel(item.updatedAt) }}
                  </p>
                  <p v-if="item.pauseReason" class="text-xs text-destructive">{{ item.pauseReason }}</p>
                  <p v-if="item.closureEvidence" class="text-xs text-muted-foreground">
                    进程封闭核验：{{ item.closureEvidence.note }}（{{ dateLabel(item.closureEvidence.verifiedAt) }}）
                  </p>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <Button
                    v-if="(item.status === 'paused' || item.status === 'revoking_paused' || item.status === 'revoking') && !item.closureVerified"
                    type="button"
                    variant="outline"
                    size="sm"
                    :disabled="busyId === item.id"
                    @click="verifyClosure(item, false)"
                  >
                    核实进程封闭
                  </Button>
                  <Button
                    v-if="(item.status === 'paused' || item.status === 'revoking_paused' || item.status === 'revoking') && !item.closureVerified"
                    type="button"
                    variant="destructive"
                    size="sm"
                    :disabled="busyId === item.id"
                    @click="verifyClosure(item, true)"
                  >
                    强制结束残留进程
                  </Button>
                  <label
                    v-if="item.status === 'paused' && item.closureVerified"
                    class="flex items-center gap-1 text-xs text-muted-foreground mr-1"
                  >
                    <input v-model="ackExternalMap[item.id]" type="checkbox" /> 确认承接差异并恢复
                  </label>
                  <Button
                    v-if="item.status === 'paused' && item.closureVerified"
                    type="button"
                    size="sm"
                    :disabled="busyId === item.id"
                    @click="dispatchAction(item, 'resume')"
                  >
                    恢复排队
                  </Button>
                  <Button
                    v-if="item.status === 'paused' && item.closureVerified"
                    type="button"
                    variant="outline"
                    size="sm"
                    :disabled="busyId === item.id"
                    @click="dispatchAction(item, 'manual_handoff')"
                  >
                    转人工接管
                  </Button>
                  <Button
                    v-if="item.status === 'queued' || ((item.status === 'paused' || item.status === 'revoking_paused') && item.closureVerified)"
                    type="button"
                    variant="ghost"
                    size="sm"
                    :disabled="busyId === item.id"
                    @click="dispatchAction(item, item.status === 'revoking_paused' ? 'terminate' : 'cancel')"
                  >
                    {{ item.status === 'revoking_paused' ? '确认终结撤销' : '终结取消' }}
                  </Button>
                </div>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </DisclosurePanel>
  </section>
</template>

<style scoped>
@media (width < 720px), (pointer: coarse) {
  #job-queue :is(label, input[type='number'], [data-slot='button']) {
    min-block-size: var(--workbench-field-height);
  }
  #job-queue input[type='number'] { font-size: var(--workbench-field-font); }
}
</style>

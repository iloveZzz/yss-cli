<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpFromLine, Download, RotateCcw, Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/progress'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { byteLabel } from '@/lib/file-size'
import type { ExtensionAction, ExtensionItem, ExtensionOverview } from './api'
import { extensions, phaseLabels, sourceLabels } from './presentation'

const props = defineProps<{
  item: ExtensionItem
  data: ExtensionOverview
  locked: boolean
  submitting: boolean
  stalled: boolean
  compact: boolean
}>()
const emit = defineEmits<{ prepare: [item: ExtensionItem, action: ExtensionAction, offline?: boolean]; cancel: [] }>()
const component = computed(() => extensions[props.item.id])
const current = computed(() => props.data.job?.component === props.item.id ? props.data.job : undefined)
const progress = computed(() => {
  const job = current.value
  if (!job || job.phase !== 'downloading' || !job.total) return null
  return Math.min(100, Math.round(100 * job.received / job.total))
})
const installed = computed(() => props.item.source === 'managed')
const installAction = computed(() => installed.value ? 'update' : 'install')
const reuse = computed(() => !installed.value && props.item.sharedVersion)
const showInstall = computed(() => props.data.trusted &&
  (reuse.value || (props.data.online && (!installed.value || props.item.availableVersion))))
</script>

<template>
  <article class="extension-row" :aria-label="component.name">
    <div class="flex items-start gap-3">
      <span class="mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl bg-(--workbench-selection) text-(--workbench-action)">
        <component :is="component.icon" class="size-4.5" aria-hidden="true" />
      </span>
      <div class="min-w-0 flex-1 space-y-1.5">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="m-0 text-sm font-semibold text-foreground">{{ component.name }}</h3>
          <Badge variant="secondary" :class="{ 'text-destructive': item.source === 'broken' }">{{ sourceLabels[item.source] }}</Badge>
          <span v-if="item.version" class="text-xs text-muted-foreground tabular-nums">v{{ item.version }}</span>
        </div>
        <p class="m-0 text-xs leading-relaxed text-muted-foreground">{{ component.description }}</p>
        <div v-if="item.source === 'external'" class="text-xs text-muted-foreground">
          工作台直接使用现有驱动，请通过原安装渠道更新或卸载。
        </div>
        <div v-else class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
          <span v-if="item.installedBytes">占用 {{ byteLabel(item.installedBytes) }}</span>
          <span v-if="item.otherWorkspaces">另有 {{ item.otherWorkspaces }} 个工作台使用</span>
          <span v-if="reuse" class="text-(--workbench-action)">可复用本机 v{{ reuse }}，无需下载</span>
          <span v-else-if="item.availableVersion" class="text-(--workbench-action)">
            可{{ installed ? '更新至' : '安装' }} v{{ item.availableVersion }}
            <template v-if="item.downloadBytes"> · {{ byteLabel(item.downloadBytes) }}</template>
          </span>
        </div>
        <p v-if="item.issue" class="m-0 break-words text-xs text-(--workbench-warning)">{{ item.issue }}</p>
      </div>
    </div>
    <div class="row-actions">
      <Button v-if="!compact && item.id === 'cua-driver' && item.source !== 'missing'" as-child variant="outline" size="sm">
        <RouterLink to="/settings?section=cua">检查权限</RouterLink>
      </Button>
      <template v-if="item.source !== 'external'">
        <Button v-if="showInstall" size="sm" :disabled="locked" @click="emit('prepare', item, installAction)">
          <Download v-if="!reuse" />
          {{ reuse ? '使用本机版本' : installed ? '更新' : '在线安装' }}
        </Button>
        <Button :variant="showInstall || installed ? 'outline' : 'default'" size="sm" :disabled="locked || !data.trusted"
          :aria-label="'离线导入' + component.name" @click="emit('prepare', item, installAction, true)">
          <ArrowUpFromLine />离线导入
        </Button>
        <Button v-if="item.previousVersion" size="sm" variant="outline" :disabled="locked || !data.trusted"
          :title="'回滚至 v' + item.previousVersion" @click="emit('prepare', item, 'rollback')">
          <RotateCcw />回滚
        </Button>
        <Button v-if="!compact && (installed || item.source === 'broken')" variant="ghost" size="sm"
          class="text-muted-foreground hover:text-destructive" :disabled="locked" @click="emit('prepare', item, 'uninstall')">
          <Trash2 />卸载
        </Button>
      </template>
    </div>
    <div v-if="submitting || current" class="job space-y-1.5 text-xs" :role="current?.phase === 'failed' ? 'alert' : 'status'">
      <LoadingIndicator v-if="submitting" active label="正在处理…" :delay="0" />
      <template v-else-if="current">
        <div class="flex flex-wrap items-center gap-2" :class="current.phase === 'failed' ? 'text-destructive' : 'text-muted-foreground'">
          <LoadingIndicator v-if="['verifying', 'installing'].includes(current.phase)" active :delay="0" />
          <span class="break-words">{{ current.message || phaseLabels[current.phase] }}</span>
          <template v-if="current.phase === 'downloading'">
            <span class="tabular-nums">
              {{ byteLabel(current.received) }}<template v-if="progress !== null"> / {{ byteLabel(current.total) }} · {{ progress }}%</template>
            </span>
            <Button class="ml-auto" variant="outline" size="xs" :disabled="stalled" @click="emit('cancel')">取消下载</Button>
          </template>
        </div>
        <Progress v-if="progress !== null" class="h-1.5" :model-value="progress" :aria-label="component.name + '下载进度'" />
      </template>
    </div>
  </article>
</template>

<style scoped>
.extension-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  padding: 18px 16px;
  gap: 12px 20px;
  overflow-wrap: anywhere;
  text-wrap: pretty;
}
.row-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.row-actions:empty { display: none; }
.job { grid-column: 1 / -1; padding-inline-start: 3rem; }
@container extensions (max-width: 760px) {
  .extension-row { grid-template-columns: minmax(0, 1fr); padding: 14px 12px; }
  .row-actions { padding-inline-start: 3rem; }
}
@container extensions (max-width: 400px) {
  .job, .row-actions { padding-inline-start: 0; }
}
</style>

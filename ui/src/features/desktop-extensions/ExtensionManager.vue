<script setup lang="ts">
import { computed } from 'vue'
import { RefreshCw, ShieldCheck } from '@lucide/vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useDialogSnapshot } from '@/components/ui/dialog'
import { byteLabel } from '@/lib/file-size'
import type { ExtensionId } from './api'
import { canOpenExtensions } from './availability'
import ExtensionRow from './ExtensionRow.vue'
import { actionLabels, extensions } from './presentation'
import { useExtensions } from './useExtensions'

const props = defineProps<{ active: boolean; only?: ExtensionId }>()
const {
  data, loading, readAt, stalled, locked, notice, error, pending, submitting, prepare, refresh, execute,
} = useExtensions(() => props.active)
const items = computed(() => data.value?.items.filter(item => !props.only || props.only === item.id) ?? [])
const { displayed: preview, release } = useDialogSnapshot(() => pending.value)
const confirmation = computed(() => preview.value && actionLabels[preview.value.action])
const online = computed(() => data.value?.trusted && data.value.online)
defineExpose({ refreshing: loading, readAt, refresh })
</script>

<template>
  <section class="extension-manager space-y-3" aria-label="扩展组件管理">
    <div v-if="!only || online" class="flex flex-wrap items-center justify-between gap-3">
      <div v-if="!only">
        <h2 class="m-0 text-sm font-semibold">扩展组件</h2>
        <p class="m-0 mt-1 text-xs text-muted-foreground">同一 macOS 用户只需安装一次。各工作台独立管理启用状态和工程权限。</p>
      </div>
      <Button v-if="online && data?.supported" variant="outline" size="sm" :disabled="locked" @click="refresh(true)">
        <LoadingIndicator v-if="loading" active :delay="0" /><RefreshCw v-else />检查更新
      </Button>
    </div>
    <p v-if="!canOpenExtensions || (data && !data.supported)" class="text-sm text-muted-foreground">
      请在本机 macOS ARM64 桌面工作台中管理扩展组件。
    </p>
    <template v-else>
      <div v-if="error" role="alert" class="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/5 px-3 py-2 text-xs text-destructive">
        <span class="min-w-0 flex-1 break-words">{{ error }}</span>
        <Button size="xs" variant="outline" :disabled="loading || !!submitting" @click="refresh()">刷新状态</Button>
      </div>
      <p v-else-if="notice" role="status" class="m-0 text-xs text-muted-foreground">{{ notice }}</p>
      <template v-if="data">
        <p v-if="stalled" role="status" class="text-xs text-(--workbench-warning)">工作台服务暂时无响应，恢复后才能管理扩展。</p>
        <div class="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          <ExtensionRow v-for="item in items" :key="item.id" :item="item" :data="data" :stalled="stalled" :locked="locked"
            :submitting="submitting === item.id" :compact="!!only" @prepare="prepare" @cancel="execute(true)" />
        </div>
        <p v-if="items.some(item => item.source !== 'external')" class="flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
          <ShieldCheck class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span v-if="!data.trusted">此版本缺少扩展签名公钥，暂时无法安装或更新组件。</span>
          <span v-else-if="!online">尚未配置在线下载源，可离线导入已签名的 .yssext 扩展包。</span>
          <span v-else>离线安装请选择 .yssext 扩展包。工作台会在安装前校验签名和兼容性。</span>
        </p>
      </template>
      <LoadingSkeleton v-else-if="loading" variant="cards" :rows="only ? 1 : 2" label="正在读取扩展状态" />
    </template>
    <Dialog :open="!!pending" @update:open="open => { if (!open) pending = undefined }">
      <DialogContent v-if="preview" @close-auto-focus="release">
        <DialogTitle class="pr-7">{{ confirmation }}{{ extensions[preview.item.id].name }}</DialogTitle>
        <DialogDescription v-if="preview.action === 'uninstall'">
          <template v-if="preview.item.otherWorkspaces">仅解除当前工作台的关联。另有 {{ preview.item.otherWorkspaces }} 个工作台正在使用，组件文件会保留。</template>
          <template v-else>解除当前工作台的关联。确认没有其他工作台或进程使用后，才会清理受管文件。</template>
        </DialogDescription>
        <DialogDescription v-else-if="preview.file">以下信息来自所选文件。确认后将核对签名、文件完整性和版本兼容性，验证通过才会安装。</DialogDescription>
        <DialogDescription v-else-if="preview.action === 'rollback'">当前工作台将切换到上一版本，其他工作台仍使用各自选择的版本。</DialogDescription>
        <DialogDescription v-else-if="preview.item.sharedVersion && preview.action === 'install'">复用此 macOS 用户已安装的组件，无需重复下载。工作台之间不共享工程数据。</DialogDescription>
        <DialogDescription v-else>从已配置的下载源获取兼容版本，校验通过后安装。工程数据和权限保持独立。</DialogDescription>
        <dl class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg bg-muted/60 p-3 text-xs">
          <template v-if="preview.file">
            <dt class="text-muted-foreground">来源</dt><dd>本地扩展包</dd>
          </template>
          <template v-if="preview.version">
            <dt class="text-muted-foreground">版本</dt><dd class="break-all">v{{ preview.version }}</dd>
          </template>
          <template v-if="preview.action === 'install' || preview.action === 'update'">
            <dt class="text-muted-foreground">适用平台</dt><dd>macOS ARM64</dd>
            <template v-if="preview.file || (preview.item.downloadBytes && !(preview.action === 'install' && preview.item.sharedVersion))">
              <dt class="text-muted-foreground">{{ preview.file ? '文件大小' : '下载大小' }}</dt><dd>{{ byteLabel(preview.file?.bytes ?? preview.item.downloadBytes) }}</dd>
            </template>
          </template>
          <template v-if="preview.action === 'uninstall' && preview.item.installedBytes">
            <dt class="text-muted-foreground">组件占用</dt><dd>{{ byteLabel(preview.item.installedBytes) }}</dd>
          </template>
        </dl>
        <p v-if="preview.action === 'uninstall'" class="text-sm">
          {{ preview.item.id === 'claude-mem' ? '将继续使用基础搜索，已保存的记忆和工程资料不会删除。' : '依赖此驱动的桌面操作将不可用，外部安装的驱动不会被删除。' }}
        </p>
        <DialogFooter>
          <Button variant="outline" size="sm" @click="pending = undefined">取消</Button>
          <Button :variant="preview.action === 'uninstall' ? 'destructive' : 'default'" size="sm" :disabled="locked" @click="execute()">
            确认{{ confirmation }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.extension-manager { container: extensions / inline-size; min-width: 0; }
</style>

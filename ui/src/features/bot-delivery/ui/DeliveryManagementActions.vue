<script setup lang="ts">
import { computed, ref } from 'vue'
import { Ellipsis } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { dshReadOnlyView } from '@/services/workbench'
import type { DeliveryManagement } from '@/services/workbench-delivery'
import DeliveryDifference from './DeliveryDifference.vue'

export type ManageAction = 'revise' | 'copy' | 'cancel' | 'trash' | 'restore'
const props = defineProps<{ item: DeliveryManagement; goal: string; busy: boolean }>()
const emit = defineEmits<{ action: [action: ManageAction] }>()
const confirming = ref<'cancel' | 'trash'>()
const terminal = computed(() => ['passed', 'canceled'].includes(props.item.status))
const updating = computed(() => !props.item.diskDelta && props.item.delta?.kind === 'materials' && !props.item.team)
const label = computed(() => confirming.value === 'cancel' ? '取消任务' : props.item.needsEnd ? '结束办理并移入回收站' : '移入回收站')
function confirm() {
  if (confirming.value) emit('action', confirming.value)
  confirming.value = undefined
}
</script>

<template>
  <div class="task-actions">
    <DeliveryDifference v-if="item.diskDelta" :goal="goal" :delta="item.diskDelta" disk />
    <DeliveryDifference v-else-if="item.delta && item.delta.kind !== 'same'" :goal="goal" :delta="item.delta" />
    <template v-if="!dshReadOnlyView">
      <Button v-if="item.trash" size="sm" variant="outline" :disabled="busy || !!item.reason" @click="emit('action', 'restore')">恢复任务</Button>
      <template v-else>
        <Button v-if="!item.editReason" size="sm" variant="outline" :disabled="busy" @click="emit('action', 'revise')">{{ updating ? '更新任务版本' : '修改任务' }}</Button>
        <Button v-else-if="!item.team && !item.copyReason" size="sm" variant="outline" :disabled="busy" @click="emit('action', 'copy')">{{ terminal ? '复制为新任务' : '创建关联任务' }}</Button>
        <DropdownMenu>
          <DropdownMenuTrigger as-child>
            <Button variant="ghost" size="sm" :disabled="busy" aria-label="更多任务操作"><Ellipsis /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem :disabled="!!item.editReason" @select="emit('action','revise')">修改任务</DropdownMenuItem>
            <DropdownMenuItem v-if="updating" :disabled="!!item.editReason" @select="emit('action','revise')">更新任务版本</DropdownMenuItem>
            <DropdownMenuItem v-if="!item.team" :disabled="!!item.copyReason" @select="emit('action','copy')">复制为新任务</DropdownMenuItem>
            <DropdownMenuItem v-if="!terminal" :disabled="!!item.reason && !['running', 'canceling'].includes(item.status)" @select="confirming = 'cancel'">取消任务</DropdownMenuItem>
            <DropdownMenuItem :disabled="!!item.trashReason" @select="confirming = 'trash'">删除任务</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </template>
      <small v-if="item.reason || (!item.trash && (item.trashReason || (!terminal && item.editReason)))" class="muted">{{ item.reason || item.trashReason || item.editReason }}</small>
    </template>
    <Dialog :open="!!confirming" @update:open="!$event && (confirming = undefined)">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{{ label }}？</DialogTitle>
          <DialogDescription class="break-words">{{ goal }}</DialogDescription>
        </DialogHeader>
        <div class="grid gap-2 text-sm">
          <p>{{ item.projectName }} · 修订 {{ item.revision }} · 已有 {{ item.executionCount }} 条执行记录</p>
          <p v-if="confirming === 'cancel'">关闭尚未受理的请求，并停止该任务在途轮次。任务仍在常用列表中。</p>
          <p v-else-if="item.needsEnd">结束该任务的办理，并从常用列表移除。恢复后仍为已取消，可复制为新任务继续办理。</p>
          <p v-else>从本机常用列表移除。恢复后{{ terminal ? '保留原终态' : '可编辑草稿' }}，不会自动执行。</p>
          <p>保留执行记录、候选代码、历史修订、证据和验收回执。</p>
        </div>
        <DialogFooter>
          <Button variant="outline" @click="confirming = undefined">{{ confirming === 'cancel' ? '继续办理' : '暂不删除' }}</Button>
          <Button variant="destructive" :disabled="busy" @click="confirm">{{ label }}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
.task-actions { display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; padding: 6px 12px; }
.task-actions small { flex-basis: 100%; max-width: 25rem; }
</style>

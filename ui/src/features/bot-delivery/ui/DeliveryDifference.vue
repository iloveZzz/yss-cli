<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog'
import type { DeliveryDelta } from '@/services/workbench-delivery'

defineProps<{ delta: DeliveryDelta; goal?: string; disk?: boolean }>()
const labels = { added: '新增', removed: '移除', modified: '修改' }
</script>

<template>
  <Dialog>
    <DialogTrigger as-child>
      <Button type="button" variant="outline" size="sm">{{ delta.kind === 'unknown' ? '查看原因' : delta.kind === 'rules' ? '查看影响' : '查看差异' }}</Button>
    </DialogTrigger>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>规格版本差异</DialogTitle>
        <DialogDescription class="break-words">{{ goal || '受控材料' }}</DialogDescription>
      </DialogHeader>
      <div class="grid gap-3 text-sm max-h-[60vh] overflow-auto">
        <p>{{ disk ? '记录版本' : '任务来源' }} <code :title="delta.from">{{ delta.from.slice(0, 12) || '未知' }}</code>
          → {{ disk ? '磁盘' : '记录版本' }} <code :title="delta.to">{{ delta.to.slice(0, 12) || '未知' }}</code></p>
        <p v-if="delta.reason">{{ delta.reason }}</p>
        <p v-if="delta.clauses.length">受影响条款 · {{ delta.clauses.join('、') }}</p>
        <p v-else-if="delta.kind === 'materials'">主规格、FR 和 AC 未变。下列文件的摘要发生变化。</p>
        <ul v-if="delta.files.length" class="grid gap-2">
          <li v-for="file in delta.files" :key="file.path" class="grid gap-1">
            <div class="flex gap-2">
              <span class="shrink-0">{{ labels[file.status] }}</span><code class="break-all">{{ file.path }}</code>
            </div>
            <div class="flex items-center justify-between flex-wrap gap-2">
              <code class="text-xs" :title="[file.before,file.after].join(' → ')">{{ file.before?.slice(0,12) || '无' }} → {{ file.after?.slice(0,12) || '无' }}</code>
            </div>
          </li>
        </ul>
      </div>
    </DialogContent>
  </Dialog>
</template>

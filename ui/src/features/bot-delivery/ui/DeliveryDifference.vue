<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { getConfirmationDiff, type ArtifactChange } from '@/services/workbench-platform'
import { dshReadOnlyView } from '@/services/workbench'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog'
import type { DeliveryDelta } from '@/services/workbench-delivery'

const props = defineProps<{ delta: DeliveryDelta; goal?: string; disk?: boolean }>()
const pending = ref('')
const selected = shallowRef<ArtifactChange>()
const notice = ref('')
let generation = 0
watch(() => props.delta, () => { generation++; pending.value = ''; selected.value = undefined; notice.value = '' })
async function compare(path: string) {
  const d = props.delta
  if (!d.baseConfirmationId) return
  const own = ++generation
  pending.value = path
  selected.value = undefined
  notice.value = ''
  try {
    const result = await getConfirmationDiff(d.specId, d.baseConfirmationId, path, 'latest')
    if (own !== generation) return
    const file = result.files.find(f => f.path === path)
    const ref = d.files.find(f => f.path === path)
    if (file && ref && file.before?.sha256 === ref.before && file.after?.sha256 === ref.after &&
        (!result.baseDigest || result.baseDigest === d.from) && (!result.currentDigest || result.currentDigest === d.to) &&
        (file.lines?.length || file.beforeText || file.afterText)) selected.value = file
    else notice.value = '没有可核实的两版正文，请核对文件摘要。'
  } catch {
    if (own === generation) notice.value = '无法读取历史正文，仍可核对文件摘要。'
  } finally { if (own === generation) pending.value = '' }
}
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
        <p>{{ disk ? '已采用' : '任务来源' }} <code :title="delta.from">{{ delta.from.slice(0, 12) || '未知' }}</code>
          → {{ disk ? '磁盘' : '已采用' }} <code :title="delta.to">{{ delta.to.slice(0, 12) || '未知' }}</code></p>
        <p v-if="delta.reason">{{ delta.reason }}</p>
        <p v-if="delta.clauses.length">受影响条款 · {{ delta.clauses.join('、') }}</p>
        <p v-else-if="delta.kind === 'materials'">主规格、FR 和 AC 未变。下列文件的确认摘要发生变化。</p>
        <ul v-if="delta.files.length" class="grid gap-2">
          <li v-for="file in delta.files" :key="file.path" class="grid gap-1">
            <div class="flex gap-2">
              <span class="shrink-0">{{ labels[file.status] }}</span><code class="break-all">{{ file.path }}</code>
            </div>
            <div class="flex items-center justify-between flex-wrap gap-2">
              <code class="text-xs" :title="[file.before,file.after].join(' → ')">{{ file.before?.slice(0,12) || '无' }} → {{ file.after?.slice(0,12) || '无' }}</code>
              <Button v-if="delta.baseConfirmationId && !dshReadOnlyView" variant="link" size="xs" :disabled="!!pending" @click="compare(file.path)">{{ pending === file.path ? '读取中…' : '比较正文' }}</Button>
            </div>
            <div v-if="selected?.path === file.path" class="text-xs whitespace-pre-wrap break-all">
              <template v-if="selected.lines?.length">
                <div v-for="(line, i) in selected.lines" :key="i" :class="{ 'bg-red-500/15': line.kind === 'remove', 'bg-green-500/15': line.kind === 'add' }">{{ line.kind === 'remove' ? '− ' : line.kind === 'add' ? '+ ' : '  ' }}{{ line.text }}</div>
              </template>
              <template v-else><p>原文</p>{{ selected.beforeText }}<p>新文</p>{{ selected.afterText }}</template>
            </div>
          </li>
        </ul>
        <p v-if="notice" role="status">{{ notice }}</p>
      </div>
    </DialogContent>
  </Dialog>
</template>

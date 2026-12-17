<script setup lang="ts">
import { Button } from '@/components/ui/button'
import type { DeliveryFrozen, DeliveryView } from '@/services/workbench-delivery'

defineProps<{
  current: DeliveryView
  available: boolean
  busy: boolean
  viewingHistory: boolean
  frozen?: DeliveryFrozen | null
  history?: DeliveryFrozen | null
  displayedFreeze?: DeliveryFrozen | null
  requestedFrozen: string
  requestedFrozenError: string
  manualBasis: string
}>()

const emit = defineEmits<{
  'update:manualBasis': [value: string]
  freezeCandidate: []
  showFrozen: [id: string]
  switchToCurrent: []
  exportPatch: [mode: 'download' | 'copy' | 'cli']
}>()
</script>

<template>
  <section v-if="current.candidate?.created || current.freezes.length || requestedFrozen" class="delivery-section">
    <h3>候选差异</h3>
    <form
      v-if="available && !['verify', 'analyze'].includes(current.scope?.draft.purpose ?? '') && !viewingHistory && current.candidate?.created && !current.candidate.missing"
      class="delivery-form"
      @submit.prevent="emit('freezeCandidate')"
    >
      <label>
        人工核对与接收依据
        <textarea
          :value="manualBasis"
          rows="2"
          placeholder="存在来源待核实的变化时填写"
          maxlength="8000"
          @input="emit('update:manualBasis', ($event.target as HTMLTextAreaElement).value)"
        />
      </label>
      <Button type="submit" variant="outline" :disabled="busy">核对并冻结差异</Button>
    </form>
    <div v-if="current.freezes.some(item => item.id !== frozen?.version.id)" class="inline-actions">
      <Button
        v-for="item in current.freezes"
        :key="item.id"
        type="button"
        size="sm"
        variant="outline"
        :disabled="busy"
        @click="emit('showFrozen', item.id)"
      >
        查看 {{ item.digest.slice(0, 10) }}
      </Button>
    </div>
    <div v-if="viewingHistory" class="delivery-inset" role="status">
      <div class="delivery-heading">
        <h4 id="delivery-history-heading" tabindex="-1">候选版本已变化</h4>
        <Button v-if="frozen" type="button" variant="outline" size="sm" @click="emit('switchToCurrent')">查看当前候选</Button>
      </div>
      <p v-if="requestedFrozenError">
        卡片指向的历史候选 <code>{{ requestedFrozen }}</code> 当前不可访问（{{ requestedFrozenError }}）。请显式切换到当前生效候选办理。
      </p>
      <p v-else-if="history">
        当前查看修订 R{{ history.version.revision }} 的历史冻结候选。<template v-if="frozen">当前生效候选已更新为 <code>{{ frozen.version.digest.slice(0, 12) }}</code>。</template><template v-else>当前修订尚无生效冻结候选。</template>
      </p>
      <p v-else>正在核对卡片指向的历史候选。</p>
    </div>
    <div v-if="displayedFreeze" class="delivery-inset">
      <div class="delivery-heading">
        <h4>{{ viewingHistory ? '历史冻结差异' : '当前冻结差异' }}</h4>
        <span v-if="displayedFreeze.baselineOnly">只读验收 · 无代码改动</span>
        <div v-else class="inline-actions">
          <Button type="button" size="sm" variant="outline" :disabled="busy" @click="emit('exportPatch', 'download')">导出 .patch</Button>
          <Button type="button" size="sm" variant="outline" :disabled="busy" @click="emit('exportPatch', 'copy')">复制无损差异</Button>
          <Button type="button" size="sm" variant="ghost" @click="emit('exportPatch', 'cli')">复制 CLI 取件命令</Button>
        </div>
      </div>
      <p>
        冻结摘要 <code>{{ displayedFreeze.version.digest }}</code>
        <template v-if="displayedFreeze.losslessTreeOid"> · 无损树 <code>{{ displayedFreeze.losslessTreeOid.slice(0, 12) }}</code></template>
      </p>
      <p v-if="displayedFreeze.manualBasis">人工接收依据 {{ displayedFreeze.manualBasis }}</p>
      <details v-for="file in displayedFreeze.changes" :key="file.path">
        <summary>{{ file.before === null ? '新增' : file.after === null ? '删除' : '修改' }} · {{ file.path }}</summary>
        <p v-if="file.beforeDescriptor && file.afterDescriptor && file.beforeDescriptor.mode !== file.afterDescriptor.mode">
          文件权限 <code>{{ file.beforeDescriptor.mode.toString(8) }} → {{ file.afterDescriptor.mode.toString(8) }}</code>
        </p>
        <p v-if="file.jobId">写入轮次 <code>{{ file.jobId }}</code></p>
        <div class="delivery-diff">
          <div><h4>修改前</h4><pre>{{ file.before ?? '文件不存在' }}</pre></div>
          <div><h4>修改后</h4><pre>{{ file.after ?? '文件不存在' }}</pre></div>
        </div>
      </details>
    </div>
  </section>
</template>

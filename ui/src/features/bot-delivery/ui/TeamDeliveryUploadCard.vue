<script setup lang="ts">
import { Button } from '@/components/ui/button'
import type { TeamReportDraftPreview } from '@/services/workbench-team'

const props = defineProps<{
  dshWorkbenchView: boolean
  busy: boolean
  preview?: TeamReportDraftPreview
  baselineOnly?: boolean
  includePatch: boolean
  excludedLogs: string[]
  summary: string
}>()

const emit = defineEmits<{
  'update:includePatch': [value: boolean]
  'update:excludedLogs': [value: string[]]
  'update:summary': [value: string]
  refresh: []
  submit: [saveOnly: boolean]
}>()

function toggleLog(logId: string, checked: boolean) {
  const next = checked ? props.excludedLogs.filter(id => id !== logId) : [...props.excludedLogs, logId]
  emit('update:excludedLogs', next)
  emit('refresh')
}
</script>

<template>
  <div class="delivery-inset space-y-2" aria-label="核对并上送团队轮次">
    <h4>核对并上送团队共享轮次</h4>
    <p v-if="dshWorkbenchView" class="muted">绑定团队轮次后，DSH 仅用于产出冻结候选与上送事实；逐条 AC 团队签收/退回请前往 Electron 桌面或浏览器办理。</p>
    <div class="inline-actions">
      <Button type="button" size="sm" variant="outline" :disabled="busy" @click="emit('refresh')">生成/刷新未入队核对草稿</Button>
    </div>
    <template v-if="preview">
      <p v-if="preview.autoReviewWarning" class="notice error">{{ preview.autoReviewWarning }}</p>
      <ul v-if="preview.blockingReasons.length" class="notice error">
        <li v-for="reason in preview.blockingReasons" :key="reason">{{ reason }}</li>
      </ul>
      <p v-if="baselineOnly" class="muted">本次验收已提交版本，仅上送验收记录和选中的日志。</p>
      <label v-else class="delivery-check">
        <input
          type="checkbox"
          :checked="includePatch"
          @change="emit('update:includePatch', ($event.target as HTMLInputElement).checked); emit('refresh')"
        />
        随报附带受控无损 .patch（{{ preview.patch.byteLength }} B）
      </label>
      <div v-for="log in preview.logs" :key="log.id" class="text-sm">
        <label class="delivery-check">
          <input
            type="checkbox"
            :checked="!excludedLogs.includes(log.id)"
            @change="toggleLog(log.id, ($event.target as HTMLInputElement).checked)"
          />
          附带脱敏日志 {{ log.name }}（{{ log.byteLength }} B，路径相对化 {{ log.relativizedReplacements ?? 0 }} 处）
        </label>
        <p v-for="f in log.findings" :key="f.line + f.rule" class="notice error">
          敏感凭据命中：{{ f.artifactName }} 第 {{ f.line }} 行 [{{ f.rule }}] {{ f.preview }}
        </p>
      </div>
      <p v-for="item in preview.items.filter(i => i.missingOriginalWarning)" :key="'warn-' + item.itemId" class="notice">
        {{ item.itemId }} 缺少必查原件依据，需清理后重传受控原件或补齐获权外部 originalUrl 方可签收。
      </p>
      <label>
        团队报告摘要（可选）
        <input
          :value="summary"
          maxlength="2000"
          placeholder="说明本次步骤交付与验证结果"
          @input="emit('update:summary', ($event.target as HTMLInputElement).value)"
        />
      </label>
      <div class="inline-actions">
        <Button type="button" :disabled="busy || !preview.canSubmitWithSelectedArtifacts" @click="emit('submit', false)">提交至团队轮次</Button>
        <Button type="button" variant="outline" :disabled="busy || !preview.canSubmitWithSelectedArtifacts" @click="emit('submit', true)">仅存离线队列</Button>
      </div>
    </template>
  </div>
</template>

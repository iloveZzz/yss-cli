<script setup lang="ts">
import { dateLabel, stages } from '@/services/workbench'
import { syncRecordLabels, type SyncRecord } from '@/services/workbench-lifecycle-sync'

defineProps<{ record: SyncRecord; detail?: boolean }>()
</script>

<template>
  <div class="min-w-0 space-y-1 break-words">
    <p class="font-medium">
      <span v-if="record.stage">{{ stages[record.stage] }} · </span>{{ syncRecordLabels[record.kind] }}
      <span v-if="record.title"> · {{ record.title === 'confirm' ? '确认' : record.title === 'reject' ? '退回' : record.title }}</span>
    </p>
    <p class="text-xs text-muted-foreground">
      {{ record.device }}<span v-if="record.recordedAt"> · {{ dateLabel(record.recordedAt) }}</span>
    </p>
    <p v-if="record.needsLocalEvidence" class="text-xs text-muted-foreground">
      证据待核实，请在现用工程版本重新核实，或在来源设备查阅原件。
    </p>
    <p v-if="detail && record.blocker" class="text-sm">阻塞 · {{ record.blocker }}</p>
    <p v-if="detail && record.nextAction" class="text-sm">下一步 · {{ record.nextAction }}</p>
    <div v-if="detail && record.evidence?.length" class="text-xs">
      <p class="text-muted-foreground">共享材料引用</p>
      <ul class="space-y-1">
        <li v-for="(item, index) in record.evidence" :key="index">{{ item.label }} · <span class="break-all font-mono">{{ item.reference }}</span></li>
      </ul>
    </div>
    <dl v-if="detail && (record.source || record.evidenceDigest || record.resolvedFrom)" class="space-y-1 text-xs">
      <template v-if="record.source">
        <dt class="text-muted-foreground">确认出处</dt>
        <dd>{{ record.source }}</dd>
      </template>
      <template v-if="record.evidenceDigest">
        <dt class="text-muted-foreground">证据摘要</dt>
        <dd class="break-all font-mono">{{ record.evidenceDigest }}</dd>
      </template>
      <template v-if="record.resolvedFrom">
        <dt class="text-muted-foreground">原决定</dt>
        <dd v-for="id in record.resolvedFrom" :key="id" class="break-all font-mono">
          {{ id }}<span v-if="record.selected === id" class="font-sans"> · 已采用</span>
        </dd>
        <dt class="text-muted-foreground">处理记录</dt>
        <dd class="break-all font-mono">{{ record.resultId }}</dd>
      </template>
    </dl>
  </div>
</template>

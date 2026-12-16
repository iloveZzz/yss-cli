<script setup lang="ts">
import { CircleDashed, ShieldQuestion, CircleHelp } from '@lucide/vue'
import type { ChannelActivity } from '@yss/protocol/contracts/bot-channel-activity.js'
defineProps<{ row?: ChannelActivity; uncertain: boolean; compact?: boolean; pinned?: boolean }>()
</script>

<template>
  <span v-if="row && (uncertain || row.running.length || row.pending || row.checking)" class="counts" :class="{ pinned }">
    <span v-if="!uncertain && row.running.length" :aria-label="row.running.length + ' 人执行'">
      <CircleDashed v-if="compact || pinned" />{{ row.running.length }}<template v-if="!compact && !pinned"> 人执行</template>
    </span>
    <span v-if="!uncertain && row.pending" class="attention" :aria-label="row.pending + ' 项待批'">
      <ShieldQuestion v-if="compact || pinned" />{{ row.pending }}<template v-if="!compact && !pinned"> 项待批</template>
    </span>
    <span v-if="uncertain || row.checking" class="attention" aria-label="待核对">
      <CircleHelp v-if="pinned || compact" /><template v-else>待核对</template>
    </span>
  </span>
</template>

<style scoped>
.counts { display: inline-flex; gap: 5px; font-size: 11px; color: var(--desk-action,#315bc9); flex: none; font-weight: 500; }
.counts span { display: inline-flex; align-items: center; gap: 1px; }
.counts svg { width: 12px; height: 12px; }
.attention { color: light-dark(#92500d,#f5bf74); }
.pinned { position: absolute; left: 1px; top: 6px; display: grid; gap: 3px; font-size: 10px; }
.pinned span { background: var(--card); border-radius: 5px; padding: 1px 3px; line-height: 14px; }
</style>

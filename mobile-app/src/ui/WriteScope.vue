<script setup lang="ts">
import { FileCode2, ShieldCheck } from '@lucide/vue'
defineProps<{
  files: { name: string; diff: string }[]
  directories: string[]
  branch: string
  head: string
  action?: string
}>()
</script>
<template>
  <div class="impact-title">
    当前已知改动 <small>{{ action }} · {{ branch }} · {{ head.slice(0, 8) }}</small>
  </div>
  <div v-for="file in files" :key="file.name">
    <b><FileCode2 />{{ file.name }}</b>
    <code tabindex="0">{{ file.diff }}</code>
  </div>
  <div class="allowed-paths">
    <b><ShieldCheck />本轮可写目录</b>
    <span v-for="path in directories" :key="path">{{ path === '.' ? '整个工程' : path }}</span>
    <small>本轮可继续修改目录内的其他文件，越界停止。</small>
  </div>
  <p v-if="!files.length || !directories.length || !head || files.some((f) => !f.diff)" class="attention">
    差异或授权范围不完整，暂不能批准。
  </p>
</template>
<style scoped>
.impact-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: space-between;
  font-size: 14px;
  font-weight: 600;
}
.allowed-paths {
  padding: 10px 12px;
  border-radius: 13px;
  background: var(--subtle);
  display: grid;
  gap: 4px;
  overflow-wrap: anywhere;
}
.allowed-paths span {
  font-family: ui-monospace, monospace;
  font-size: 14px;
}
code {
  white-space: pre;
  overflow: auto;
  max-width: 100%;
  display: block;
  max-height: 32vh;
  max-height: 32dvh;
  tab-size: 2;
}
</style>

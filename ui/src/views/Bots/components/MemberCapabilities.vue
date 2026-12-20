<script setup lang="ts">
import { computed } from 'vue'
import { botPermissionLabels } from '@yss/protocol/contracts/bot-access.js'
import type { ChannelCapability } from '@yss/protocol/contracts/bot-channel-capabilities.js'

const props = defineProps<{ member?: ChannelCapability }>()
const vision = { supported: '支持视觉', text_only: '仅文本', unknown: '视觉能力待核对' }
const origin = { unassigned: '工程未分配', channel: '跟随主工程', member: '频道单独指定', assistant: '沿用助手设置', materials: '仅本次材料', temporary: '本次指定' }
const status: Record<string, string> = { missing: '来源缺失', changed: '版本变化', conflict: '来源冲突', restricted: '受限', unassigned: '未指定', migration: '待迁移' }
const tools = computed(() => {
  const row = props.member
  if (!row) return []
  return [
    row.tools.files && '工程文件', row.tools.command && '受管验证', row.tools.delegate && '调用成员',
    row.tools.receive && '可接收委派', row.tools.engineering === 'owner' && '工程管理需本机确认',
  ].filter(Boolean)
})
</script>

<template>
  <div v-if="member" class="grid gap-1 break-words text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
    <p class="font-medium text-foreground">已保存的能力 · {{ member.busy ? '忙碌' : '空闲' }}</p>
    <p v-if="member.blocked" class="text-destructive">{{ member.blocked }}</p>
    <p>{{ origin[member.projectSource] }}<template v-if="member.projectName"> · {{ member.projectName }}</template> · {{ botPermissionLabels[member.permission] }}</p>
    <p v-if="member.restrictedDirectories?.length">限定目录 · {{ member.restrictedDirectories.join('、') }}</p>
    <p>{{ member.host }} · {{ member.model ?? '未指定模型' }} · {{ vision[member.vision] }}</p>
    <p v-if="tools.length">{{ tools.join(' · ') }}</p>
    <p>{{ member.guiLevel }} · {{ member.tools.preview ? '可预览本地原型' : member.tools.browser ? '本地原型预览未开启' : '浏览器不可用' }}</p>
    <details v-if="member.projectId && member.folderScope !== 'blocked'">
      <summary class="cursor-pointer">自动 {{ member.skills.length }} · 手选 {{ member.manual.length }} · 停用 {{ member.disabled.length }} · 不可用 {{ member.unavailable.length }}</summary>
      <p v-if="member.skills.length">自动 · {{ member.skills.join('、') }}</p>
      <p v-if="member.manual.length">手选 · {{ member.manual.join('、') }}</p>
      <p v-if="member.disabled.length">停用 · {{ member.disabled.join('、') }}</p>
      <p v-for="item in member.unavailable" :key="item.name">{{ status[item.status] ?? '不可用' }} · {{ item.name }}</p>
    </details>
  </div>
</template>

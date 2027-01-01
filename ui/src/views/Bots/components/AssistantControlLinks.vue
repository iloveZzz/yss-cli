<script setup lang="ts">
import { Eye, ChevronRight, GitBranch, History, Monitor } from '@lucide/vue'
import { Button } from '@/components/ui/button'

export type ControlSection = 'delegation' | 'guiControl' | 'effectiveContext' | 'history'
const props = defineProps<{
  delegation: string
  desktop: string
  delegationDraft?: boolean
  desktopDraft?: boolean
  revision: string
  canOpen?: (section: ControlSection) => boolean
}>()
const emit = defineEmits<{ open: [section: ControlSection] }>()
function available(section: ControlSection) {
  return props.canOpen?.(section) ?? true
}
function open(section: ControlSection) {
  if (available(section)) emit('open', section)
}
</script>

<template>
  <div class="bot-setting-group control-links" role="group" aria-label="协作与控制">
    <Button type="button" variant="ghost" class="bot-setting-entry" data-setting="delegation"
      :aria-disabled="!available('delegation') || undefined" @click="open('delegation')">
      <span class="bot-setting-icon"><GitBranch /></span>委派协作
      <small v-if="delegationDraft">草稿</small>
      <span class="muted ms-auto" :title="delegation">{{ delegation }}</span>
      <ChevronRight />
    </Button>
    <Button type="button" variant="ghost" class="bot-setting-entry" data-setting="guiControl"
      :aria-disabled="!available('guiControl') || undefined" @click="open('guiControl')">
      <span class="bot-setting-icon"><Monitor /></span>桌面与浏览器控制
      <small v-if="desktopDraft">草稿</small>
      <span class="muted ms-auto" :title="desktop">{{ desktop }}</span>
      <ChevronRight />
    </Button>
    <div class="inspect-links">
      <Button type="button" variant="ghost" data-setting="effectiveContext" aria-label="生效上下文与边界"
        title="查看生效上下文、预算和边界" :aria-disabled="!available('effectiveContext') || undefined" @click="open('effectiveContext')">
        <Eye />生效上下文
      </Button>
      <Button type="button" variant="ghost" data-setting="history" :title="revision"
        :aria-disabled="!available('history') || undefined" @click="open('history')">
        <History />配置历史<span class="revision">{{revision}}</span>
      </Button>
    </div>
  </div>
</template>

<style scoped>
.control-links { container-type:inline-size; }
.inspect-links {
  display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); position:relative;
  border-top:1px solid color-mix(in srgb, var(--border) 65%, transparent);
}
.inspect-links::after {
  content:""; position:absolute; width:1px; height:14px; top:calc(50% - 7px); left:50%; background:var(--border);
}
.inspect-links button {
  min-width:0; min-height:38px; font-size:12px; padding-inline:6px; gap:6px; border-radius:0;
  color:var(--workbench-secondary);
}
.inspect-links button:not([aria-disabled]):is(:hover,:focus-visible) {
  color:var(--workbench-action); background:var(--workbench-selection);
}
.inspect-links button:focus-visible { outline-offset:-2px; }
.inspect-links svg { width:14px; height:14px; }
.bot-setting-entry small { color:var(--workbench-warning); font-size:11px; }
.revision { font-size:11px; font-variant-numeric:tabular-nums; }
@container (width < 292px) {
  .revision { display:none; }
  .control-links .bot-setting-entry { flex-wrap:wrap; height:auto; padding-block:8px; row-gap:4px; }
  .control-links .bot-setting-entry > .muted { order:1; flex-basis:100%; padding-inline-start:30px; text-align:start; }
  .control-links .bot-setting-entry > svg { margin-inline-start:auto; }
}
@media (width < 720px), (pointer:coarse) {
  .control-links .bot-setting-entry, .inspect-links button { min-height:44px; }
}
</style>

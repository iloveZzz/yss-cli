<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef } from 'vue'
import { Check, ChevronDown, Code2, Copy, FolderOpen, Terminal } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  isDesktopElectron,
  listDesktopProjectApps,
  openDesktopProjectDirectory,
  type DesktopOpenApp,
} from '@/services/desktop-window'

const props = withDefaults(defineProps<{
  projectName?: string
  directory?: string
  compact?: boolean
  align?: 'start' | 'end'
}>(), {
  compact: false,
  align: 'end',
})

const apps = shallowRef<DesktopOpenApp[]>([])
const loadingApps = shallowRef(false)
const feedback = shallowRef<{ kind: 'ok' | 'error'; text: string } | null>(null)
let feedbackTimer: ReturnType<typeof setTimeout> | undefined

const normalizedDir = computed(() => props.directory?.trim() || '')
const triggerLabel = computed(() => {
  if (props.projectName) return `打开工程 ${props.projectName}`
  return '打开本机工程目录'
})

function setFeedback(kind: 'ok' | 'error', text: string) {
  feedback.value = { kind, text }
  if (feedbackTimer) clearTimeout(feedbackTimer)
  feedbackTimer = setTimeout(() => {
    feedback.value = null
  }, 2400)
}

onBeforeUnmount(() => {
  if (feedbackTimer) clearTimeout(feedbackTimer)
})

async function onOpenChange(open: boolean) {
  if (!open) return
  if (!isDesktopElectron || apps.value.length > 0 || loadingApps.value) return
  loadingApps.value = true
  try {
    apps.value = await listDesktopProjectApps()
  } finally {
    loadingApps.value = false
  }
}

async function openWithApp(app: DesktopOpenApp) {
  if (!normalizedDir.value) return
  const result = await openDesktopProjectDirectory(app.id, normalizedDir.value)
  if (!result.ok) {
    setFeedback('error', result.error || '无法打开工程目录')
  }
}

function quoteShellPath(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`
}

async function copyText(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text)
    setFeedback('ok', label)
  } catch {
    setFeedback('error', '复制失败')
  }
}
</script>

<template>
  <DropdownMenu v-if="normalizedDir" :modal="false" @update:open="onOpenChange">
    <DropdownMenuTrigger as-child>
      <Button
        type="button"
        variant="ghost"
        :size="compact ? 'icon-sm' : 'sm'"
        class="topbar-project-open-btn topbar-no-drag"
        :class="{ 'is-compact': compact }"
        :aria-label="triggerLabel"
        :title="`${triggerLabel} · ${normalizedDir}`"
      >
        <FolderOpen :size="14" aria-hidden="true" />
        <span v-if="!compact" class="topbar-project-open-label">打开</span>
        <ChevronDown v-if="!compact" :size="12" class="opacity-65" aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      :align="align"
      :side-offset="6"
      :collision-padding="10"
      class="topbar-project-open-menu"
    >
      <DropdownMenuLabel class="topbar-project-open-head">
        <span class="topbar-project-open-name truncate">{{ projectName || '当前工程目录' }}</span>
        <code class="topbar-project-open-path" :title="normalizedDir">{{ normalizedDir }}</code>
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      <template v-if="isDesktopElectron">
        <DropdownMenuItem
          v-for="app in apps"
          :key="app.id"
          class="topbar-project-open-item"
          @select="openWithApp(app)"
        >
          <FolderOpen v-if="app.kind === 'file-manager'" :size="14" aria-hidden="true" />
          <Terminal v-else-if="app.kind === 'terminal'" :size="14" aria-hidden="true" />
          <Code2 v-else :size="14" aria-hidden="true" />
          <span>{{ app.label }}</span>
        </DropdownMenuItem>
        <p v-if="loadingApps && !apps.length" class="topbar-project-open-note">正在探测本机应用…</p>
        <DropdownMenuSeparator v-if="apps.length" />
      </template>
      <DropdownMenuItem class="topbar-project-open-item" @select="copyText(normalizedDir, '已复制路径')">
        <Check v-if="feedback?.kind === 'ok' && feedback.text === '已复制路径'" :size="14" aria-hidden="true" />
        <Copy v-else :size="14" aria-hidden="true" />
        <span>复制目录路径</span>
      </DropdownMenuItem>
      <DropdownMenuItem class="topbar-project-open-item" @select="copyText(`cd ${quoteShellPath(normalizedDir)}`, '已复制 cd 命令')">
        <Terminal :size="14" aria-hidden="true" />
        <span>复制 cd 命令</span>
      </DropdownMenuItem>
      <p v-if="feedback" class="topbar-project-open-feedback" :data-kind="feedback.kind" role="status">
        {{ feedback.text }}
      </p>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<style scoped>
.topbar-project-open-btn {
  height: 26px;
  min-height: 26px;
  padding-inline: 7px;
  gap: 4px;
  border-radius: 7px;
  font-size: 12px;
  color: var(--brand-color-text-secondary);
}
.topbar-project-open-btn.is-compact {
  width: 28px;
  min-width: 28px;
  padding: 0;
}
.topbar-project-open-btn:hover,
.topbar-project-open-btn[aria-expanded='true'] {
  color: var(--yss-colors-text-title);
  background: rgb(23 26 32 / 6%);
}
.topbar-project-open-label {
  font-weight: 500;
}
:global(.topbar-project-open-menu) {
  width: 268px;
  max-width: min(320px, calc(100vw - 16px));
}
.topbar-project-open-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-block: 6px;
  font-weight: 400;
}
.topbar-project-open-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}
.topbar-project-open-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.35;
  color: var(--brand-color-text-secondary);
  overflow-wrap: anywhere;
}
.topbar-project-open-item {
  min-height: 32px;
  font-size: 12.5px;
}
.topbar-project-open-note,
.topbar-project-open-feedback {
  margin: 0;
  padding: 5px 8px;
  font-size: 11.5px;
  color: var(--brand-color-text-secondary);
}
.topbar-project-open-feedback[data-kind='ok'] {
  color: #197357;
}
.topbar-project-open-feedback[data-kind='error'] {
  color: var(--yss-colors-error-text);
}
</style>

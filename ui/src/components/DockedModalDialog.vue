<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, shallowRef, watch } from 'vue'
import { Maximize2, Minimize2, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import ModalDialog from '@/components/ModalDialog.vue'

defineOptions({ inheritAttrs: false })

const props = withDefaults(
  defineProps<{
    title: string
    closeLabel?: string
    defaultMaximized?: boolean
  }>(),
  {
    closeLabel: '关闭对话框',
    defaultMaximized: true
  }
)

const open = defineModel<boolean>({ required: true })
const maximized = shallowRef(props.defaultMaximized)
const dockedPanel = shallowRef<HTMLElement | null>(null)
const windowAction = computed(() => (maximized.value ? '还原窗口' : '最大化窗口'))

let invoker: HTMLElement | undefined
let sessionVersion = 0

function getFocusFallback() {
  const trigger = invoker
  return trigger?.isConnected && trigger.getClientRects().length && !trigger.matches(':disabled') ? trigger : null
}

function focusDockedPanel(version: number) {
  void nextTick().then(() => {
    if (open.value && maximized.value && sessionVersion === version) {
      dockedPanel.value?.focus({ preventScroll: true })
    }
  })
}

watch(
  open,
  (value, oldValue) => {
    sessionVersion++
    const version = sessionVersion
    if (value) {
      const active = document.activeElement
      invoker = active instanceof HTMLElement && active !== document.body ? active : undefined
      maximized.value = props.defaultMaximized
      if (maximized.value) focusDockedPanel(version)
      return
    }
    if (oldValue && maximized.value) {
      void nextTick().then(() => {
        if (!open.value && sessionVersion === version) {
          getFocusFallback()?.focus({ preventScroll: true })
        }
      })
    }
  },
  { flush: 'sync', immediate: true }
)

watch(maximized, (value) => {
  if (open.value && value) focusDockedPanel(sessionVersion)
})

onBeforeUnmount(() => {
  sessionVersion++
  invoker = undefined
})

function close() {
  open.value = false
}

function handleDockedEscape(event: KeyboardEvent) {
  if (event.defaultPrevented) return
  event.preventDefault()
  close()
}
</script>

<template>
  <section
    v-if="open && maximized"
    ref="dockedPanel"
    v-bind="$attrs"
    class="viewer-docked"
    role="region"
    :aria-label="title"
    data-reader-find-layer
    tabindex="-1"
    @keydown.escape="handleDockedEscape"
  >
    <header class="viewer-docked-header">
      <h2>{{ title }}</h2>
      <div class="viewer-docked-actions">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          :aria-label="windowAction"
          :title="windowAction"
          @click="maximized = false"
        >
          <Minimize2 :size="14" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          :aria-label="closeLabel"
          title="关闭"
          @click="close"
        >
          <X :size="14" aria-hidden="true" />
        </Button>
      </div>
    </header>
    <slot />
  </section>
  <ModalDialog
    v-else
    v-model="open"
    :title="title"
    class="viewer-dialog"
    :focus-fallback="getFocusFallback"
  >
    <template #actions>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        :aria-label="windowAction"
        :title="windowAction"
        @click="maximized = true"
      >
        <Maximize2 :size="14" aria-hidden="true" />
      </Button>
    </template>
    <slot />
  </ModalDialog>
</template>

<style scoped>
.viewer-docked {
  position: fixed;
  inset-block: var(--workbench-topbar-height, 40px) 0;
  inset-inline: var(--workbench-content-start, var(--workbench-rail-width, 0px)) 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--brand-color-bg-container, #fff);
  outline: none;
}
.viewer-docked-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  padding: 10px 16px;
  border-bottom: 1px solid var(--yss-colors-border);
  background: var(--brand-color-bg-container, #fff);
}
.viewer-docked-header h2 {
  min-width: 0;
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  font-weight: 600;
  color: var(--brand-color-text);
}
.viewer-docked-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
@media (prefers-reduced-motion: no-preference) {
  .viewer-docked {
    transition: inset-inline-start var(--workbench-motion-panel) var(--workbench-motion-ease);
  }
}
:global(.workbench-dialog.viewer-dialog) {
  width: min(1280px, calc(100vw - 64px));
  height: min(860px, calc(100dvh - 64px));
  max-width: none;
  max-height: none;
  padding: 0;
  gap: 0;
  overflow: hidden;
  scrollbar-gutter: auto;
}
:global(.workbench-dialog.viewer-dialog[data-state='open']) {
  display: flex;
  flex-direction: column;
}
:global(.workbench-dialog.viewer-dialog .dialog-header) {
  flex-shrink: 0;
  gap: 12px;
  margin: 0;
  padding: 10px 16px;
  border-bottom: 1px solid var(--yss-colors-border);
}
:global(.workbench-dialog.viewer-dialog .dialog-header h2) {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
}
@media (width < 720px) {
  :global(.workbench-dialog.viewer-dialog) {
    width: calc(100vw - 24px);
    height: calc(100dvh - 32px);
  }
}
</style>

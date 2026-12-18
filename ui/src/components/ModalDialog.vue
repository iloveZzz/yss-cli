<script lang="ts">
let dialogStackOrder = 50
let openDialogCount = 0
</script>
<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  title: string
  busy?: boolean
  beforeClose?: () => boolean | Promise<boolean>
  focusFallback?: () => HTMLElement | null | undefined
}>()
const open = defineModel<boolean>({ required: true })
const checking = ref(false)
const layerZIndex = shallowRef(50)
let countedOpen = false
let invoker: HTMLElement | undefined
let openVersion = 0

watch(open, (value) => {
  openVersion++
  if (value) {
    if (!countedOpen) {
      countedOpen = true
      openDialogCount++
    }
    dialogStackOrder += 2
    layerZIndex.value = dialogStackOrder
    const active = document.activeElement
    invoker = active instanceof HTMLElement && active !== document.body ? active : undefined
  } else if (countedOpen) {
    countedOpen = false
    openDialogCount = Math.max(0, openDialogCount - 1)
    if (openDialogCount === 0) dialogStackOrder = 50
  }
}, { flush: 'sync', immediate: true })

onBeforeUnmount(() => {
  if (countedOpen) {
    countedOpen = false
    openDialogCount = Math.max(0, openDialogCount - 1)
    if (openDialogCount === 0) dialogStackOrder = 50
  }
})

async function close() {
  if (!open.value || props.busy || checking.value) return
  const version = openVersion
  checking.value = true
  try {
    if ((!props.beforeClose || await props.beforeClose()) && openVersion === version && !props.busy) {
      open.value = false
    }
  } finally {
    checking.value = false
  }
}

defineExpose({ close })

function updateOpen(value: boolean) {
  if (!value) void close()
}

function handleEscape(event: KeyboardEvent) {
  event.preventDefault()
  void close()
}

function setInitialFocus(event: Event) {
  if (!(event.target instanceof HTMLElement)) return
  const field = event.target.querySelector<HTMLElement>('[autofocus]:not(:disabled)')
  if (!field) return
  event.preventDefault()
  field.focus({ preventScroll: true })
}

async function restoreFocus(event: Event) {
  event.preventDefault()
  const trigger = invoker
  const version = openVersion
  await nextTick()
  if (open.value || version !== openVersion) return
  if (trigger?.isConnected && trigger.getClientRects().length && !trigger.matches(':disabled')) {
    trigger.focus({ preventScroll: true })
  }
  if (document.activeElement !== trigger) props.focusFallback?.()?.focus({ preventScroll: true })
}
</script>

<template>
  <Dialog :open="open" @update:open="updateOpen">
    <DialogContent
      v-bind="$attrs"
      class="workbench-dialog"
      :layer-z-index="layerZIndex"
      :show-close-button="false"
      :aria-describedby="undefined"
      @escape-key-down="handleEscape"
      @interact-outside.prevent
      @open-auto-focus="setInitialFocus"
      @close-auto-focus="restoreFocus"
    >
      <DialogHeader class="dialog-header">
        <DialogTitle as="h2">{{ title }}</DialogTitle>
        <div class="dialog-actions">
          <slot name="actions" />
          <Button type="button" variant="ghost" size="icon-xs" :disabled="busy || checking" aria-label="关闭对话框" @click="close">
            <X :size="14" aria-hidden="true" />
          </Button>
        </div>
      </DialogHeader>
      <slot />
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.dialog-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
</style>

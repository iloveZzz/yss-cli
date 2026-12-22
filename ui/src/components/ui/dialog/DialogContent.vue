<script setup lang="ts">
import type { DialogContentEmits, DialogContentProps } from "reka-ui"
import type { HTMLAttributes } from "vue"
import { onBeforeUnmount } from "vue"
import { X } from "@lucide/vue"
import { reactiveOmit } from "@vueuse/core"
import {
  DialogClose,
  DialogContent,
  DialogPortal,
  useForwardPropsEmits,
} from "reka-ui"
import { cn } from "@/lib/utils"
import { layerFocus } from "../layerFocus"
import DialogOverlay from "./DialogOverlay.vue"

defineOptions({
  inheritAttrs: false,
})

const props = withDefaults(defineProps<DialogContentProps & {
  class?: HTMLAttributes["class"]
  showCloseButton?: boolean
  layerZIndex?: number
}>(), {
  showCloseButton: true,
})
const emits = defineEmits<DialogContentEmits>()

const delegatedProps = reactiveOmit(props, "class", "showCloseButton", "layerZIndex")

const forwarded = useForwardPropsEmits(delegatedProps, emits)

// Selection and form data can be cleared before Reka finishes the exit fade.
// Keep the last visible border box, without constraining an open dialog.
let observer: ResizeObserver | undefined
function trackSize(event: Event) {
  stopTracking()
  const panel = event.target
  if (!(panel instanceof HTMLElement) || typeof ResizeObserver === "undefined") return
  observer = new ResizeObserver(([entry]) => {
    const size = entry?.borderBoxSize[0]
    if (!size || panel.dataset.state !== "open") return
    panel.style.setProperty("--dialog-exit-height", size.blockSize + "px")
    panel.style.setProperty("--dialog-exit-width", size.inlineSize + "px")
  })
  observer.observe(panel, { box: "border-box" })
}
function stopTracking() {
  observer?.disconnect()
  observer = undefined
}
onBeforeUnmount(stopTracking)
</script>

<template>
  <DialogPortal>
    <DialogOverlay :style="props.layerZIndex !== undefined ? { zIndex: props.layerZIndex } : undefined" />
    <DialogContent
      data-slot="dialog-content"
      v-on="layerFocus"
      @open-auto-focus="trackSize"
      @close-auto-focus="stopTracking"
      v-bind="{ ...$attrs, ...forwarded }"
      :style="props.layerZIndex !== undefined ? { zIndex: props.layerZIndex + 1 } : undefined"
      :class="
        cn(
          'bg-background fixed top-[50%] left-[50%] z-50 grid w-full max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] overflow-y-auto overscroll-contain translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg sm:max-w-lg',
          props.class,
        )"
    >
      <slot />

      <DialogClose
        v-if="showCloseButton"
        data-slot="dialog-close"
        class="workbench-layer-close ring-offset-background focus:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute rounded-md opacity-90 hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
      >
        <X />
        <span class="sr-only">关闭对话框</span>
      </DialogClose>
    </DialogContent>
  </DialogPortal>
</template>

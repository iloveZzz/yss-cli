<script setup lang="ts">
import type { DialogContentEmits, DialogContentProps } from "reka-ui"
import type { HTMLAttributes } from "vue"
import { X } from "@lucide/vue"
import { reactiveOmit } from "@vueuse/core"
import { cn } from "@/lib/utils"
import { layerFocus } from "../layerFocus"
import {
  DialogClose,
  DialogContent,
  DialogPortal,
  useForwardPropsEmits,
} from "reka-ui"
import SheetOverlay from "./SheetOverlay.vue"

interface SheetContentProps extends DialogContentProps {
  class?: HTMLAttributes["class"]
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
  layerZIndex?: number
}

defineOptions({
  inheritAttrs: false,
})

const props = withDefaults(defineProps<SheetContentProps>(), {
  side: "right",
  showCloseButton: true,
})
const emits = defineEmits<DialogContentEmits>()

const delegatedProps = reactiveOmit(props, "class", "side", "showCloseButton", "layerZIndex")

const forwarded = useForwardPropsEmits(delegatedProps, emits)
</script>

<template>
  <DialogPortal>
    <SheetOverlay :style="props.layerZIndex !== undefined ? { zIndex: props.layerZIndex } : undefined" />
    <DialogContent
      data-slot="sheet-content"
      v-on="layerFocus"
      :data-side="side"
      :style="props.layerZIndex !== undefined ? { zIndex: props.layerZIndex + 1 } : undefined"
      :class="cn(
        'bg-background fixed z-50 flex max-h-dvh flex-col gap-4 overflow-y-auto overscroll-contain shadow-lg',
        side === 'right' && 'inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm',
        side === 'left' && 'inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm',
        side === 'top' && 'inset-x-0 top-0 h-auto border-b',
        side === 'bottom' && 'inset-x-0 bottom-0 h-auto border-t',
        props.class)"
      v-bind="{ ...$attrs, ...forwarded }"
    >
      <slot />

      <DialogClose
        v-if="showCloseButton"
        data-slot="sheet-close"
        class="workbench-layer-close ring-offset-background focus:ring-ring data-[state=open]:bg-secondary absolute rounded-md opacity-90 hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none"
      >
        <X class="size-4" />
        <span class="sr-only">关闭</span>
      </DialogClose>
    </DialogContent>
  </DialogPortal>
</template>

<style scoped>
[data-slot='sheet-content'] {
  /* A moving sheet uses the dimmed overlay for separation without reblurring the page every frame. */
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}
</style>

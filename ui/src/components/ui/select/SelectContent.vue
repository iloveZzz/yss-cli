<script setup lang="ts">
import type { SelectContentEmits, SelectContentProps } from "reka-ui"
import type { HTMLAttributes } from "vue"
import { reactiveOmit } from "@vueuse/core"
import {
  SelectContent,
  SelectPortal,
  SelectViewport,
  useForwardPropsEmits,
} from "reka-ui"
import { cn } from "@/lib/utils"
import { SelectScrollDownButton, SelectScrollUpButton } from "."

defineOptions({
  inheritAttrs: false,
})

const props = withDefaults(
  defineProps<SelectContentProps & { class?: HTMLAttributes["class"] }>(),
  {
    position: "popper",
    sideOffset: 6,
    collisionPadding: 12,
  },
)
const emits = defineEmits<SelectContentEmits>()

const delegatedProps = reactiveOmit(props, "class")

const forwarded = useForwardPropsEmits(delegatedProps, emits)
</script>

<template>
  <SelectPortal>
    <SelectContent
      data-slot="select-content"
      v-bind="{ ...$attrs, ...forwarded }"
      :class="cn(
        'bg-popover text-popover-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 relative z-60 flex max-h-[min(20rem,var(--reka-select-content-available-height,20rem))] min-w-[8rem] max-w-[min(calc(100vw-16px),var(--reka-select-content-available-width,100vw))] flex-col overflow-hidden rounded-xl border border-border/90 shadow-[0_14px_34px_-12px_rgba(15,23,42,0.18),0_4px_12px_-4px_rgba(15,23,42,0.08)]',
        position === 'popper'
          && 'min-w-[max(8rem,var(--reka-select-trigger-width))]',
        props.class,
      )
      "
    >
      <slot name="header" />
      <SelectScrollUpButton />
      <SelectViewport
        v-scroll-edges
        data-slot="select-viewport"
        :class="cn('scroll-fade-y min-h-0 flex-1 overflow-y-auto p-1.5', position === 'popper' && 'w-full scroll-my-1')"
      >
        <slot />
      </SelectViewport>
      <SelectScrollDownButton />
      <slot name="footer" />
    </SelectContent>
  </SelectPortal>
</template>

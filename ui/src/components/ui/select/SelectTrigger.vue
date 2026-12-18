<script setup lang="ts">
import type { SelectTriggerProps } from "reka-ui"
import type { HTMLAttributes } from "vue"
import { ChevronDown } from "@lucide/vue"
import { reactiveOmit } from "@vueuse/core"
import { SelectIcon, SelectTrigger, useForwardProps } from "reka-ui"
import { cn } from "@/lib/utils"

const props = withDefaults(
  defineProps<SelectTriggerProps & { class?: HTMLAttributes["class"], size?: "mini" | "xs" | "sm" | "default" | "lg" }>(),
  { size: "mini" },
)

const delegatedProps = reactiveOmit(props, "class", "size")
const forwardedProps = useForwardProps(delegatedProps)

const sizeClasses: Record<NonNullable<typeof props.size>, string> = {
  mini: "h-6 min-h-6 rounded-md px-2 py-0 text-xs [&_svg:not([class*='size-'])]:size-3",
  xs: "h-6 min-h-6 rounded-md px-2 py-0 text-xs [&_svg:not([class*='size-'])]:size-3",
  sm: "h-7 min-h-7 rounded-[7px] px-2.5 py-0 text-xs [&_svg:not([class*='size-'])]:size-3.5",
  default: "h-6 min-h-6 rounded-md px-2 py-0 text-xs [&_svg:not([class*='size-'])]:size-3",
  lg: "h-8.5 min-h-8.5 rounded-lg px-3 py-1.5 text-[13px] [&_svg:not([class*='size-'])]:size-4",
}
</script>

<template>
  <SelectTrigger
    data-slot="select-trigger"
    :data-size="size"
    v-bind="forwardedProps"
    :class="cn(
      `group border-input data-[placeholder]:text-muted-foreground [&_svg:not([class*='text-'])]:text-muted-foreground hover:border-foreground/25 hover:bg-background focus-visible:border-ring focus-visible:ring-ring/25 data-[state=open]:border-ring data-[state=open]:ring-ring/20 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:bg-input/30 dark:hover:bg-input/50 flex w-fit cursor-pointer items-center justify-between gap-1.5 border bg-background/95 whitespace-nowrap shadow-xs transition-[color,background-color,border-color,box-shadow] outline-none focus-visible:ring-3 data-[state=open]:ring-3 disabled:cursor-not-allowed disabled:opacity-50 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 [&_svg]:pointer-events-none [&_svg]:shrink-0`,
      sizeClasses[size],
      props.class,
    )"
  >
    <slot />
    <SelectIcon as-child>
      <ChevronDown class="opacity-80 transition-transform duration-200 ease-out group-hover:opacity-100 group-data-[state=open]:rotate-180 group-data-[state=open]:opacity-100" />
    </SelectIcon>
  </SelectTrigger>
</template>

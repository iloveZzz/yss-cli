<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { useVModel } from "@vueuse/core"
import { cn } from "@/lib/utils"

const props = withDefaults(defineProps<{
  defaultValue?: string | number
  modelValue?: string | number
  size?: "mini" | "xs" | "sm" | "default" | "lg"
  class?: HTMLAttributes["class"]
}>(), {
  size: "mini",
})

const emits = defineEmits<{
  (e: "update:modelValue", payload: string | number): void
}>()

const modelValue = useVModel(props, "modelValue", emits, {
  passive: true,
  defaultValue: props.defaultValue,
})

const sizeClasses: Record<NonNullable<typeof props.size>, string> = {
  default: "h-6 min-h-6 rounded-md px-2 py-0 text-xs",
  mini: "h-6 min-h-6 rounded-md px-2 py-0 text-xs",
  xs: "h-6 min-h-6 rounded-md px-2 py-0 text-xs",
  sm: "h-7 min-h-7 rounded-[7px] px-2.5 py-0.5 text-xs",
  lg: "h-8.5 min-h-8.5 rounded-lg px-3 py-1 text-[13px]",
}
</script>

<template>
  <input
    v-model="modelValue"
    data-slot="input"
    :data-size="size"
    :class="cn(
      'file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground dark:bg-input/30 border-input w-full min-w-0 border bg-transparent shadow-xs transition-[color,box-shadow] outline-none file:inline-flex file:h-5 file:border-0 file:bg-transparent file:text-xs file:font-medium disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50',
      sizeClasses[size],
      'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-3',
      'aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive',
      props.class,
    )"
  >
</template>

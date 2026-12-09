<script setup lang="ts">
import type { SelectLabelProps } from "reka-ui"
import type { HTMLAttributes } from "vue"
import { SelectLabel } from "reka-ui"
import { cn } from "@/lib/utils"

const props = defineProps<SelectLabelProps & { class?: HTMLAttributes["class"] }>()
</script>

<template>
  <SelectLabel
    data-slot="select-label"
    :class="cn('px-2.5 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground/85', props.class)"
  >
    <slot />
  </SelectLabel>
</template>

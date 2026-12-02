<script setup lang="ts">
import type { HTMLAttributes } from "vue"
import { Loader2Icon } from "@lucide/vue"
import { cn } from "@/lib/utils"

const props = defineProps<{
  class?: HTMLAttributes["class"]
}>()
</script>

<template>
  <Loader2Icon
    data-slot="spinner"
    role="status"
    aria-label="Loading"
    :class="cn('size-4', props.class)"
  />
</template>

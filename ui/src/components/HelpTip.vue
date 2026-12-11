<script setup lang="ts">
import { computed, useSlots } from 'vue'
import { CircleHelp } from '@lucide/vue'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

const props = withDefaults(defineProps<{
  text?: string
  title?: string
  items?: string[]
  meta?: string
  mode?: 'auto' | 'tooltip' | 'popover'
  label?: string
  side?: 'top' | 'right' | 'bottom' | 'left'
  align?: 'start' | 'center' | 'end'
  size?: number
}>(), {
  text: '',
  title: '',
  items: () => [],
  meta: '',
  mode: 'auto',
  label: '查看说明',
  side: 'top',
  align: 'center',
  size: 13,
})

const slots = useSlots()

const resolvedMode = computed<'tooltip' | 'popover'>(() => {
  if (props.mode === 'tooltip' || props.mode === 'popover') return props.mode
  if (slots.default || props.title || props.meta || props.items.length > 0) return 'popover'
  return props.text.length > 72 ? 'popover' : 'tooltip'
})

const hasContent = computed(() =>
  Boolean(slots.default || props.title || props.text || props.meta || props.items.length),
)
</script>

<template>
  <template v-if="hasContent">
    <Popover v-if="resolvedMode === 'popover'">
      <PopoverTrigger as-child>
        <button
          type="button"
          class="inline-flex shrink-0 items-center justify-center rounded-full p-0.5 text-muted-foreground/75 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :aria-label="label"
          @click.stop
        >
          <CircleHelp :size="size" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        :side="side"
        :align="align"
        class="w-72 p-3 text-xs leading-relaxed space-y-1.5"
        @click.stop
      >
        <slot>
          <p v-if="title" class="font-medium text-foreground m-0">{{ title }}</p>
          <p v-if="text" class="text-muted-foreground whitespace-pre-wrap break-words m-0">{{ text }}</p>
          <ul v-if="items.length" class="list-disc pl-4 space-y-1 text-muted-foreground m-0">
            <li v-for="(item, idx) in items" :key="idx">{{ item }}</li>
          </ul>
          <p v-if="meta" class="border-t border-border pt-1.5 text-[11px] text-muted-foreground/85 break-all m-0">
            {{ meta }}
          </p>
        </slot>
      </PopoverContent>
    </Popover>

    <Tooltip v-else>
      <TooltipTrigger as-child>
        <button
          type="button"
          class="inline-flex shrink-0 items-center justify-center rounded-full p-0.5 text-muted-foreground/75 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :aria-label="label"
          @click.stop.prevent
        >
          <CircleHelp :size="size" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent
        :side="side"
        :align="align"
        class="max-w-64 whitespace-normal text-left leading-relaxed"
      >
        {{ text }}
      </TooltipContent>
    </Tooltip>
  </template>
</template>

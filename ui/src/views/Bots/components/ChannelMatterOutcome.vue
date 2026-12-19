<script setup lang="ts">
import { Button } from '@/components/ui/button'
import type { ChannelMatter } from '@/services/workbench-matters'
import { matterStatusLabel } from '../schemas/channel-matter'

defineProps<{ item: ChannelMatter; name: (id: string) => string }>()
defineEmits<{ open: [id: string] }>()
</script>

<template>
  <Button type="button" variant="ghost" size="sm" class="my-1 flex w-full min-w-0 justify-start gap-2 px-2 text-xs"
    :title="item.displayTitle || item.goal" @click="$emit('open', item.id)">
    <span class="truncate">{{ item.displayTitle || item.goal }}</span>
    <span class="max-w-[45%] truncate text-muted-foreground">{{ name(item.hostId) }} · {{ matterStatusLabel(item) }}</span>
    <span class="ms-auto shrink-0 text-primary">查看回执</span>
  </Button>
</template>

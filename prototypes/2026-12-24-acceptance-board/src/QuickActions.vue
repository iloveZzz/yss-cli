<script setup lang="ts">
import { DropdownMenuRoot, DropdownMenuTrigger, DropdownMenuPortal, DropdownMenuContent, DropdownMenuItem } from 'reka-ui'
import { Ellipsis } from '@lucide/vue'
defineProps<{ id: string }>()
const emit = defineEmits<{ choose: [mode: string] }>()
</script>
<template>
  <DropdownMenuRoot :modal="false">
    <DropdownMenuTrigger :aria-label="id + ' 快捷操作'"><Ellipsis /></DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent class="quick22" :collision-padding="8" align="end">
        <DropdownMenuItem v-for="(label,key) in {start:'我来处理或续办',order:'交给 Bot',plan:'编辑个人计划',brief:'准备 Bot 草稿'}" :key="key"
          @select="emit('choose', key)">{{ label }}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
<style scoped>
.quick22 { position:relative; z-index:100; font-size:13px; padding:4px; background:var(--popover,white); color:var(--popover-foreground); border:1px solid var(--border); border-radius:8px; box-shadow:0 5px 18px #0002 }
.quick22 > div { padding:8px 14px; cursor:pointer; border-radius:4px }
.quick22 > div[data-highlighted] { background:var(--muted); outline:none }
</style>

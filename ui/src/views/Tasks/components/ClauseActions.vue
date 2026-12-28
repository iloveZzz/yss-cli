<script setup lang="ts">
import { computed, ref } from 'vue'
import { Ellipsis, FileText, NotebookPen, Bot } from '@lucide/vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
const props=defineProps<{ label: string; full?: boolean; extra?: boolean; secondary?: boolean }>()
const emit = defineEmits<{ choose: [mode: string] }>()
const actions = computed(()=>[
  { mode: '我来处理', label: '我来处理', icon: NotebookPen },
  { mode: '交办任务', label: '普通交办', icon: Bot },
  { mode: '建个人计划', label: '建个人计划', icon: NotebookPen },
  { mode: '准备 Bot 草稿', label: '准备 Bot 草稿', icon: FileText },
].filter(a=>!props.secondary || (a.mode!=='交办任务' && a.mode!=='建个人计划')))
const trigger = ref<InstanceType<typeof DropdownMenuTrigger>>()
function choose(mode: string) {
  // The menu item is removed before the sheet closes. Remember its persistent trigger instead.
  const button = trigger.value?.$el
  if (button instanceof HTMLElement) button.focus({ preventScroll: true })
  emit('choose', mode)
}
</script>
<template>
  <DropdownMenu :modal="false">
    <DropdownMenuTrigger ref="trigger" class="clause-actions" :aria-label="label + ' 快捷操作'">
      <Ellipsis :size="16" /><span v-if="full">快捷操作</span><span v-if="extra">更多</span>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem v-for="action in actions" :key="action.mode" @select="choose(action.mode)">
        <component :is="action.icon" />{{ action.label }}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
<style scoped>
.clause-actions { display:inline-flex; align-items:center; justify-content:center; gap:5px; min-width:30px; min-height:30px; border-radius:6px; cursor:pointer }
.clause-actions:hover,.clause-actions[aria-expanded=true] { background:var(--muted); color:var(--primary) }
@media (width < 720px) { .clause-actions { min-width:44px; min-height:44px } }
</style>

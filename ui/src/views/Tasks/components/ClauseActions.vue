<script setup lang="ts">
import { computed } from 'vue'
import { BookOpen, Bot, Ellipsis, FilePenLine, ListChecks, NotebookPen, UserRoundCheck } from '@lucide/vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useClauseMenu } from '@/components/workflow/useClauseMenu'

const props = defineProps<{
  label: string
  full?: boolean
  extra?: boolean
  secondary?: boolean
  local?: boolean
  allowPlan?: boolean
}>()
const emit = defineEmits<{ choose: [mode: string] }>()
const plan = { mode: '建个人计划', label: '建个人计划', icon: NotebookPen }
const actions = computed(() => {
  if (props.local) return [
    { mode: 'detail', label: '在列表中查看', icon: ListChecks },
    { mode: 'source', label: '查看原版条款', icon: BookOpen },
    ...(props.allowPlan ? [plan] : []),
  ]
  return [
    { mode: '我来处理', label: '我来处理', icon: UserRoundCheck },
    { mode: '交办任务', label: '普通交办', icon: Bot },
    plan,
    { mode: '准备 Bot 草稿', label: '准备 Bot 草稿', icon: FilePenLine },
  ].filter(a => !props.secondary || (a.mode !== '交办任务' && a !== plan))
})
const { trigger, open, choose, closeAutoFocus } = useClauseMenu(mode => emit('choose', mode))
</script>
<template>
  <DropdownMenu v-model:open="open" :modal="false">
    <DropdownMenuTrigger ref="trigger" class="clause-actions" :class="{ 'is-icon': !full && !extra }"
      :data-clause-action="label" :aria-label="label + ' 快捷操作'" title="更多操作">
      <Ellipsis aria-hidden="true" /><span v-if="full">快捷操作</span><span v-if="extra">更多</span>
    </DropdownMenuTrigger>
    <DropdownMenuContent class="clause-action-menu" align="end" :side-offset="5" hide-when-detached
      @close-auto-focus="closeAutoFocus">
      <template v-for="(action, index) in actions" :key="action.mode">
        <DropdownMenuSeparator v-if="index === 2" class="clause-divider" />
        <DropdownMenuItem @select="choose(action.mode)">
          <component :is="action.icon" aria-hidden="true" />{{ action.label }}
        </DropdownMenuItem>
      </template>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

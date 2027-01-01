<script setup lang="ts">
import { DropdownMenuRoot, DropdownMenuTrigger, DropdownMenuPortal, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from 'reka-ui'
import { Bot, Ellipsis, FilePenLine, NotebookPen, UserRoundCheck } from '@lucide/vue'
import { useClauseMenu } from '../../../ui/src/components/workflow/useClauseMenu'

defineProps<{ id: string }>()
const emit = defineEmits<{ choose: [mode: string] }>()
const actions = [
  { key: 'start', label: '我来处理或续办', icon: UserRoundCheck },
  { key: 'order', label: '交给 Bot', icon: Bot },
  { key: 'plan', label: '编辑个人计划', icon: NotebookPen },
  { key: 'brief', label: '准备 Bot 草稿', icon: FilePenLine },
]
const { trigger, open, choose, closeAutoFocus } = useClauseMenu(key => emit('choose', key))
</script>
<template>
  <DropdownMenuRoot v-model:open="open" :modal="false">
    <DropdownMenuTrigger ref="trigger" data-slot="dropdown-menu-trigger" class="clause-actions is-icon"
      :aria-label="id + ' 快捷操作'" title="更多操作">
      <Ellipsis aria-hidden="true" />
    </DropdownMenuTrigger>
    <DropdownMenuPortal>
      <DropdownMenuContent class="clause-action-menu" data-slot="dropdown-menu-content"
        :collision-padding="8" :side-offset="5" align="end" hide-when-detached @close-auto-focus="closeAutoFocus">
        <template v-for="action in actions" :key="action.key">
          <DropdownMenuSeparator v-if="action.key === 'plan'" class="clause-divider" />
          <DropdownMenuItem data-slot="dropdown-menu-item" @select="choose(action.key)">
            <component :is="action.icon" aria-hidden="true" />{{ action.label }}
          </DropdownMenuItem>
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>

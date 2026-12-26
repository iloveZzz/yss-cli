<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog'
import ExtensionManager from './ExtensionManager.vue'
import type { ExtensionId } from './api'

const open = defineModel<boolean>('open', { required: true })
defineProps<{ componentId: ExtensionId }>()
const emit = defineEmits<{ closed: [] }>()
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="sm:max-w-xl" @close-auto-focus="emit('closed')">
      <DialogTitle>补装扩展组件</DialogTitle>
      <DialogDescription>
        {{ componentId === 'claude-mem'
          ? '当前使用基础搜索。补装后，将为原先已启用且仍有权限的工程恢复增强检索。'
          : '尚未执行桌面操作。补装后请检查系统权限，再手动发起操作。' }}
      </DialogDescription>
      <ExtensionManager :active="open" :only="componentId" />
      <DialogFooter>
        <Button size="sm" variant="outline" @click="open = false">{{ componentId === 'claude-mem' ? '返回检索' : '返回对话' }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

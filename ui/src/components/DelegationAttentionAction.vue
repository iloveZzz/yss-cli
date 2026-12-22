<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog'
import { refreshHomeAttention } from '@/hooks/useWorkbenchHomeSummary'
import { ApiError, dshReadOnlyView, errorMessage } from '@/services/workbench'
import { removeDelegationAttention, type HomeAiAttentionItem } from '@/services/workbench-home'

const props = defineProps<{ item: HomeAiAttentionItem; disabled?: boolean }>()
const target = shallowRef<HomeAiAttentionItem>()
const pending = shallowRef(false)
const error = shallowRef('')
const changed = computed(() => !!target.value && target.value.delegationRemoval?.revision !== props.item.delegationRemoval?.revision)

function setOpen(open: boolean) {
  if (pending.value) return
  target.value = open ? props.item : undefined
  error.value = ''
}

async function remove() {
  // The list can update while the confirmation is open. Only acknowledge the displayed attempt.
  const removal = target.value?.delegationRemoval
  if (!removal || pending.value || props.disabled || changed.value) return
  pending.value = true
  error.value = ''
  try {
    await removeDelegationAttention(removal)
    target.value = undefined
    refreshHomeAttention()
  } catch (cause) {
    error.value = errorMessage(cause)
    if (cause instanceof ApiError && cause.status === 409) refreshHomeAttention()
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <Dialog v-if="item.delegationRemoval && !dshReadOnlyView" :open="!!target" @update:open="setOpen">
    <DialogTrigger as-child>
      <Button
        type="button" variant="ghost" size="sm" class="text-muted-foreground"
        :aria-label="`移除委派待办：${item.title}`" :disabled="disabled"
      >
        移除
      </Button>
    </DialogTrigger>
    <DialogContent class="sm:max-w-sm" :show-close-button="!pending">
      <DialogHeader>
        <DialogTitle>移除委派待办？</DialogTitle>
        <DialogDescription class="wrap-anywhere">
          「{{ target?.title }}」将从首页待办和系统提醒中移除。委派记录、执行追踪和工程回执会保留。
        </DialogDescription>
      </DialogHeader>
      <p v-if="changed || error" role="alert" class="text-sm text-destructive">
        {{ changed ? '委派状态已变化，请关闭后核对最新待办。' : error }}
      </p>
      <DialogFooter>
        <Button type="button" variant="outline" :disabled="pending" @click="setOpen(false)">取消</Button>
        <Button type="button" :disabled="pending || disabled || changed" @click="remove">
          {{ pending ? '移除中…' : '移除待办' }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

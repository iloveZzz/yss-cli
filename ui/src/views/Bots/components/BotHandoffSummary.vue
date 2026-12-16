<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { CheckCircle2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import type { BotConversation } from '@/services/workbench-bots'
import { fields } from '../hooks/handoff-form'

const props = defineProps<{ conversation: BotConversation; introduction?: boolean }>()
const emit = defineEmits<{ chooseConversation: [id: string] }>()
const open = shallowRef(false)
const source = computed(() => props.conversation.handoffSource)
const summary = computed(() => {
  const sections = props.conversation.handoffSections
  const length = props.conversation.handoffRemarkLength
  const prefix = '\n交接备注：'
  if (!sections || !length || length < 1 || !sections.pendingConstraints.slice(0, -length).endsWith(prefix))
    return { sections, remark: '' }
  return {
    sections: { ...sections, pendingConstraints: sections.pendingConstraints.slice(0, -(length + prefix.length)) },
    remark: sections.pendingConstraints.slice(-length),
  }
})
</script>

<template>
  <div v-if="source && conversation.handoffSummary" :class="introduction ? 'mx-auto my-6 grid w-full max-w-[780px] gap-3 text-sm [overflow-wrap:anywhere]' : ''">
    <template v-if="introduction">
      <h2 class="flex items-center gap-2 text-base font-semibold"><CheckCircle2 class="size-4 text-primary" />已在新话题接续</h2>
      <p class="text-xs text-muted-foreground">
        {{ source.sourceDeleted ? '原交接话题已删除' : source.sourceTitle || source.title }} · 草稿与授权留在原话题
      </p>
      <div v-if="summary.remark">
        <h3 class="mb-1 text-xs text-muted-foreground">交接备注</h3>
        <p class="whitespace-pre-wrap">{{ summary.remark }}</p>
      </div>
      <div v-if="summary.sections">
        <h3 class="mb-1 text-xs text-muted-foreground">下一步建议</h3>
        <p class="whitespace-pre-wrap">{{ summary.sections.nextSteps }}</p>
      </div>
    </template>
    <div class="flex flex-wrap items-center gap-2">
      <Button v-if="introduction && !source.sourceDeleted && source.conversationId" size="sm" variant="outline"
        @click="emit('chooseConversation', source.conversationId)">回看原话题</Button>
      <Dialog v-model:open="open">
        <DialogTrigger as-child>
          <Button :size="introduction ? 'sm' : 'xs'" :variant="introduction ? 'outline' : 'link'" :class="{ 'px-0': !introduction }">查看已确认摘要</Button>
        </DialogTrigger>
        <DialogContent class="max-h-[90dvh] max-w-[min(528px,calc(100vw-24px))] overflow-y-auto p-5 text-sm [overflow-wrap:anywhere] sm:max-w-[528px]">
          <DialogHeader class="pr-6 text-left">
            <DialogTitle>已确认摘要</DialogTitle>
            <DialogDescription>{{ source.sourceDeleted ? '原交接话题已删除' : source.sourceTitle || source.title }}
              <template v-if="source.sourceRoundCount"> · 截至第 {{ source.sourceRoundCount }} 轮</template>
            </DialogDescription>
          </DialogHeader>
          <template v-if="summary.sections">
            <div v-for="[key, label] in fields" :key="key">
              <h3 class="mb-1 text-xs text-muted-foreground">{{ label }}<template v-if="key === 'confirmedDecisions' && conversation.handoffPhoneRule"> · 交接时已确认</template></h3>
              <p class="whitespace-pre-wrap">{{ summary.sections[key] || '无' }}</p>
            </div>
            <div v-if="summary.remark">
              <h3 class="mb-1 text-xs text-muted-foreground">交接备注</h3>
              <p class="whitespace-pre-wrap">{{ summary.remark }}</p>
            </div>
          </template>
          <p v-else class="whitespace-pre-wrap">{{ conversation.handoffSummary }}</p>
        </DialogContent>
      </Dialog>
    </div>
  </div>
</template>

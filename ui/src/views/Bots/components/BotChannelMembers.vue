<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { BotAvatarChoice } from '@/services/workbench-bots'
import type { ChannelMatter } from '@/services/workbench-matters'
import BotAvatar from './BotAvatar.vue'
import BotConfigHistoryPanel from './BotConfigHistoryPanel.vue'

type Page = 'list' | 'member' | 'assignment' | 'history'
const emit = defineEmits<{ mention: [id: string]; edit: [id: string] }>()
const props = defineProps<{
  channel: string; channelId: string; canMention: boolean; editable: boolean
  canInspect: boolean; work?: ChannelMatter
  members: { id: string; name: string; avatar?: BotAvatarChoice; duty: string; project: string; permission: string; answers: boolean; coordinator: boolean; unavailable: boolean; dedicated?: boolean }[]
}>()
const open = shallowRef(false)
const page = shallowRef<Page>('list')
const selected = shallowRef('')
const member = computed(() => props.members.find(m => m.id === selected.value))
const title = { list: '频道成员', member: '成员资料', assignment: '分配依据', history: '配置历史' }
const inspecting = computed(() => page.value === 'assignment' || page.value === 'history')
watch(() => props.canInspect, allowed => {
  if (!allowed && inspecting.value) open.value = false
}, { flush: 'sync' })
const assignments = computed(() => {
  const item = props.work
  if (!item?.plan?.steps.length) return props.members.map(m => ({
    key: m.id, name: m.name, project: m.project, duty: m.unavailable ? '当前不可用' : m.duty,
  }))
  return item.plan.steps.map(step => {
    const saved = item.audience?.members.find(m => m.id === step.assistantId)
    const project = item.home?.members.find(p => p.projectId === step.projectId)?.name
    const current = props.members.find(m => m.id === step.assistantId)
    return {
      key: step.key, name: saved?.name || current?.name || '原成员不可用',
      project: project || (saved?.projectId === step.projectId && saved.project) || '工程待核对',
      duty: step.independent ? '独立验收' : step.write ? '实施与自测' : '只读核对',
    }
  })
})
const body = useTemplateRef<HTMLElement>('body')
let trigger: HTMLElement | null = null
function show(next: Page, id = '') {
  if ((next === 'assignment' || next === 'history') && !props.canInspect) return
  if (!open.value) {
    trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    open.value = true
  }
  selected.value = id
  page.value = next
  void nextTick(() => {
    if (body.value) body.value.scrollTop = 0
    body.value?.focus({ preventScroll: true })
  })
}
function restore(event: Event) {
  if (!trigger?.isConnected) return
  event.preventDefault()
  trigger.focus({ preventScroll: true })
}
function edit() {
  trigger = null
  open.value = false
  emit('edit', selected.value)
}
defineExpose({ show })
</script>
<template>
  <Dialog v-model:open="open">
    <DialogContent class="bot-member-dialog sm:max-w-[448px]" :class="{ 'bot-member-inspection': inspecting }" @close-auto-focus="restore">
      <DialogHeader class="min-w-0 pe-6 text-start">
        <DialogTitle>{{ title[page] }}</DialogTitle>
        <DialogDescription class="truncate">
          {{ channel }}<template v-if="!inspecting"> · {{ members.length }} 位成员</template>
        </DialogDescription>
      </DialogHeader>
      <div ref="body" class="grid min-h-0 content-start gap-2 overflow-y-auto overscroll-contain p-1 text-sm outline-none" tabindex="-1" :aria-label="title[page]">
        <template v-if="inspecting">
          <BotConfigHistoryPanel v-if="canInspect && page === 'history'" :key="channelId"
            target-kind="channels" :target-id="channelId" read-only />
          <template v-else-if="canInspect">
            <template v-if="work?.plan?.steps.length">
              <strong>{{ work.displayTitle || work.specSource?.title || '当前工作' }}</strong>
              <p class="text-muted-foreground">按这次交办记录的分工显示。实际操作仍以本次授权为准。</p>
            </template>
            <p v-else>Bot 根据任务、成员能力和工程归属安排分工。以下是频道成员的职责，具体分工可在交办后查看。</p>
            <div v-for="row in assignments" :key="row.key" class="border-t py-2">
              <div class="flex flex-wrap items-baseline justify-between gap-x-2">
                <strong>{{ row.name }}</strong>
                <span class="text-xs text-muted-foreground">{{ row.project }}</span>
              </div>
              <p class="mt-1 text-muted-foreground">{{ row.duty }}</p>
            </div>
          </template>
        </template>
        <template v-else-if="page === 'member'">
          <template v-if="member">
            <BotAvatar :identity="member.id" :avatar="member.avatar" :size="50" />
            <strong>{{ member.name }}</strong>
            <p>{{ member.duty }}</p>
            <p class="text-muted-foreground">工程 · {{ member.project }}</p>
            <p class="text-muted-foreground">权限 · {{ member.permission }}</p>
            <p v-if="member.answers">负责频道默认答复</p>
            <p v-if="member.coordinator">{{ member.dedicated ? '专职协调新工作' : '兼任新工作协调' }}</p>
          </template>
          <p v-else>该成员已不在频道中。</p>
        </template>
        <template v-else>
          <p>选择成员查看职责、工程和权限。</p>
          <Button v-for="m in members" :key="m.id" variant="outline" class="h-11 min-w-0 justify-start" @click="show('member',m.id)">
            <BotAvatar :identity="m.id" :avatar="m.avatar" :size="26" />
            <span class="truncate">{{ m.name }}</span>
            <small class="ms-auto text-muted-foreground">{{ m.unavailable ? '不可用' : [m.answers && '答复',m.coordinator && '协调'].filter(Boolean).join(' · ') }}</small>
            <ChevronRight />
          </Button>
        </template>
      </div>
      <DialogFooter v-if="!inspecting" class="flex-row flex-wrap justify-end">
        <Button v-if="page === 'member'" variant="outline" @click="show('list')">返回成员</Button>
        <Button v-if="editable && (!selected || member)" variant="outline" @click="edit">{{ selected ? '调整分工' : '频道设置' }}</Button>
        <Button v-if="member && !member.unavailable" :disabled="!canMention" @click="emit('mention', member.id); open = false">在草稿中点名</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
<style>
.bot-member-dialog { height: min(470px,90dvh); grid-template-rows: auto minmax(0,1fr) auto; grid-template-columns: minmax(0,1fr); overflow: hidden; overflow-wrap: anywhere; }
.bot-member-dialog.bot-member-inspection { height: auto; max-height: min(590px, 88dvh); grid-template-rows: auto minmax(0,1fr); }
.bot-member-dialog:not(.bot-member-inspection) [tabindex="-1"] button { min-height: 42px; gap: 8px; padding: 6px 10px; }
.bot-member-dialog [data-slot="dialog-footer"] button { min-height: 30px; }
@media (max-width: 400px), (max-height: 480px) { .bot-member-dialog { gap: 8px; padding: 14px; } }
</style>

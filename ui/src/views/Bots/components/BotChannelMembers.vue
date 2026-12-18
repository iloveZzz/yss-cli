<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue'
import { Check, ChevronRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { BotAvatarChoice } from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'

type Page = 'list' | 'member' | 'default' | 'coordinator'
const emit = defineEmits<{ mention: [id: string] }>()
const props = defineProps<{
  channel: string; canMention: boolean; editable: boolean; version: number
  members: { id: string; name: string; avatar?: BotAvatarChoice; duty: string; project: string; permission: string; answers: boolean; coordinator: boolean; unavailable: boolean; issue: string }[]
  save: (role: 'default' | 'coordinator', id: string, version: number) => Promise<string>
}>()
const open = shallowRef(false)
const page = shallowRef<Page>('list')
const selected = shallowRef('')
const member = computed(() => props.members.find(m => m.id === selected.value))
const title = { list: '频道成员与设置', member: '成员资料', default: '默认答复', coordinator: '新事项协调' }
const saving = shallowRef(false)
const error = shallowRef('')
const body = useTemplateRef<HTMLElement>('body')
let openedVersion = 0
let trigger: HTMLElement | null = null
function show(next: Page, id = '') {
  if (saving.value) return
  if (!open.value) {
    trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    openedVersion = props.version
    open.value = true
  }
  selected.value = props.members.find(m => next === 'default' ? m.answers : next === 'coordinator' && m.coordinator)?.id ?? id
  page.value = next
  error.value = ''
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
async function confirm() {
  if (!props.editable || saving.value || !member.value || member.value.unavailable || (page.value !== 'default' && page.value !== 'coordinator')) return
  saving.value = true
  try {
    error.value = await props.save(page.value, selected.value, openedVersion)
    if (!error.value) open.value = false
  } finally { saving.value = false }
}
defineExpose({ show })
</script>
<template>
  <Dialog :open="open" @update:open="value => { if (!saving) open = value }">
    <DialogContent class="bot-member-dialog sm:max-w-[448px]" @close-auto-focus="restore">
      <DialogHeader class="min-w-0 pe-6 text-start">
        <DialogTitle>{{ title[page] }}</DialogTitle>
        <DialogDescription class="truncate">{{ channel }} · {{ members.length }} 位成员</DialogDescription>
      </DialogHeader>
      <div ref="body" class="grid min-h-0 content-start gap-2 overflow-y-auto overscroll-contain p-1 text-sm outline-none" tabindex="-1" :aria-label="title[page]">
        <template v-if="page === 'member'">
          <template v-if="member">
            <BotAvatar :identity="member.id" :avatar="member.avatar" :size="50" />
            <strong>{{ member.name }}</strong>
            <p>{{ member.duty }}</p>
            <p class="text-muted-foreground">工程 · {{ member.project }}</p>
            <p class="text-muted-foreground">权限 · {{ member.permission }}</p>
            <p v-if="member.answers">负责频道默认答复</p>
            <p v-if="member.coordinator">负责新事项协调</p>
          </template>
          <p v-else>该成员已不在频道中。</p>
        </template>
        <template v-else>
          <p>{{ page === 'list' ? '选择成员查看职责和工程。' : page === 'default' ? '一般交流交默认助手，按专业分配时专业问题交对应成员。' : '仅对新事项生效，已有事项保留原主持。' }}</p>
          <Button v-for="m in members" :key="m.id" variant="outline" class="h-11 min-w-0 justify-start"
            :aria-pressed="page === 'list' ? undefined : selected === m.id"
            :disabled="saving || (page !== 'list' && (m.unavailable || (page === 'coordinator' && !!m.issue)))"
            @click="page === 'list' ? show('member',m.id) : selected = m.id">
            <BotAvatar :identity="m.id" :avatar="m.avatar" :size="26" />
            <span class="truncate">{{ m.name }}</span>
            <small class="ms-auto text-muted-foreground">{{ page === 'coordinator' && m.issue ? m.issue : [m.answers && '答复',m.coordinator && '协调'].filter(Boolean).join(' · ') }}</small>
            <ChevronRight v-if="page === 'list'" /><Check v-else-if="m.id === selected" class="text-primary" />
          </Button>
        </template>
      </div>
      <DialogFooter class="flex-row flex-wrap justify-end">
        <p v-if="error" role="alert" class="max-h-14 w-full overflow-auto text-sm text-destructive">{{ error }}</p>
        <template v-if="page === 'list'">
          <Button variant="outline" :disabled="!editable" @click="show('default')">默认答复</Button>
          <Button variant="outline" :disabled="!editable" @click="show('coordinator')">新事项协调</Button>
        </template>
        <template v-else>
          <Button variant="outline" :disabled="saving" @click="show('list')">返回成员</Button>
          <Button v-if="page === 'member' && member && !member.unavailable" :disabled="!canMention" @click="emit('mention', member.id); open = false">在草稿中点名</Button>
          <Button v-if="page !== 'member'" :disabled="!editable || saving || !member || member.unavailable || (page === 'coordinator' && !!member.issue)" @click="confirm">{{ saving ? '保存中…' : '确认选择' }}</Button>
        </template>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
<style>
.bot-member-dialog { height: min(470px,90dvh); grid-template-rows: auto minmax(0,1fr) auto; grid-template-columns: minmax(0,1fr); overflow: hidden; overflow-wrap: anywhere; }
.bot-member-dialog [tabindex="-1"] button { min-height: 42px; gap: 8px; padding: 6px 10px; }
.bot-member-dialog [data-slot="dialog-footer"] button { min-height: 30px; }
.bot-member-dialog button[aria-pressed=true] { border-color: var(--primary); background: var(--accent); }
@media (max-width: 400px), (max-height: 480px) { .bot-member-dialog { gap: 8px; padding: 14px; } }
</style>

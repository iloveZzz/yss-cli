<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  updateBotOptions,
  type Assistant,
  type BotConfiguration,
} from '@/services/workbench-bots'
import {
  defaultAssistantDelegationPolicy,
  type AssistantDelegationPolicy,
} from '@/services/workbench-delegation'
import BotAvatar from './BotAvatar.vue'
import { useAssistantControlDraft, type ControlDraft } from '../hooks/useAssistantControlDraft'

const props = defineProps<{
  bot: Assistant
  assistants: Assistant[]
  configuration?: BotConfiguration
  readOnly?: boolean
}>()

const emit = defineEmits<{ changed: [] }>()

const effectiveReadOnly = computed(() => Boolean(props.readOnly || dshWorkbenchView.value))
const otherActiveAssistants = computed(() =>
  props.assistants.filter(a => a.id !== props.bot.id && !a.archived),
)

const draft = ref<AssistantDelegationPolicy>(defaultAssistantDelegationPolicy())
const busy = shallowRef(false)
const notice = shallowRef('')
const error = shallowRef('')

function syncFromConfig() {
  const stored = props.configuration?.options.delegation
  draft.value = stored
    ? {
        allowBeingDelegated: stored.allowBeingDelegated !== false,
        canDelegate: stored.canDelegate !== false,
        allowedTargetMode: stored.allowedTargetMode === 'selected' ? 'selected' : 'all_active',
        allowedTargetIds: Array.isArray(stored.allowedTargetIds) ? [...stored.allowedTargetIds] : [],
      }
    : defaultAssistantDelegationPolicy()
}

const dirty = computed(() => {
  const stored = props.configuration?.options.delegation ?? defaultAssistantDelegationPolicy()
  return (
    draft.value.allowBeingDelegated !== stored.allowBeingDelegated
    || draft.value.canDelegate !== stored.canDelegate
    || draft.value.allowedTargetMode !== stored.allowedTargetMode
    || JSON.stringify([...draft.value.allowedTargetIds].sort()) !== JSON.stringify([...(stored.allowedTargetIds ?? [])].sort())
  )
})

watch(dirty, editing => { if (editing) notice.value = '' })
const pending = defineModel<ControlDraft<AssistantDelegationPolicy>>('pending')
const { conflict, reset } = useAssistantControlDraft(pending, {
  source: () => props.configuration?.options.delegation,
  dirty,
  input: () => draft.value,
  restore: value => { draft.value = value },
  reset: syncFromConfig,
})

function toggleTarget(assistantId: string, checked: boolean) {
  const next = new Set(draft.value.allowedTargetIds)
  if (checked) next.add(assistantId)
  else next.delete(assistantId)
  draft.value.allowedTargetIds = [...next]
}

async function save() {
  if (effectiveReadOnly.value || !props.configuration || busy.value || conflict.value) return
  busy.value = true
  notice.value = ''
  error.value = ''
  try {
    await updateBotOptions(props.bot.id, props.configuration.options.revision, {
      action: 'delegation',
      delegation: {
        allowBeingDelegated: draft.value.allowBeingDelegated,
        canDelegate: draft.value.canDelegate,
        allowedTargetMode: draft.value.allowedTargetMode,
        allowedTargetIds: draft.value.allowedTargetMode === 'selected' ? draft.value.allowedTargetIds : [],
      },
    })
    pending.value = undefined
    notice.value = '委派协作策略已保存，下次委派立即生效。'
    emit('changed')
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="space-y-3">
    <p class="muted text-[11.5px] leading-relaxed">
      接受委派时沿用来源会话或频道话题的任务权限。实际执行仍受目录范围、同仓写锁和敏感信息保护限制。
    </p>

    <Alert v-if="effectiveReadOnly" class="py-2 text-xs">
      {{ dshWorkbenchView ? 'DSH 入口不可修改委派策略与白名单，请在本机桌面或本机浏览器调整。' : '当前处于只读模式，不可修改委派设置。' }}
    </Alert>

    <div class="divide-y divide-border/60 rounded-lg border border-border bg-card">
      <label class="flex cursor-pointer items-start gap-2.5 px-3 py-2.5 text-[12.5px]">
        <Checkbox
          class="mt-0.5"
          :model-value="draft.allowBeingDelegated"
          :disabled="effectiveReadOnly || busy"
          @update:model-value="draft.allowBeingDelegated = Boolean($event)"
        />
        <span class="grid gap-0.5">
          <span class="font-medium text-foreground">允许被其他助手委派</span>
          <span class="muted text-[11.5px]">允许同行助手发现本助手并在隔离会话中交办任务。</span>
        </span>
      </label>

      <label class="flex cursor-pointer items-start gap-2.5 px-3 py-2.5 text-[12.5px]">
        <Checkbox
          class="mt-0.5"
          :model-value="draft.canDelegate"
          :disabled="effectiveReadOnly || busy"
          @update:model-value="draft.canDelegate = Boolean($event)"
        />
        <span class="grid gap-0.5">
          <span class="font-medium text-foreground">允许主动委派其他助手</span>
          <span class="muted text-[11.5px]">允许本助手在需要时并行拆分并委派子任务。</span>
        </span>
      </label>
    </div>

    <div v-if="draft.canDelegate" class="space-y-2 rounded-lg border border-border bg-card px-3 py-2.5">
      <Label class="text-[11.5px] font-medium text-muted-foreground">可委派目标范围</Label>
      <RadioGroup
        :model-value="draft.allowedTargetMode"
        :disabled="effectiveReadOnly || busy"
        class="space-y-1.5"
        @update:model-value="draft.allowedTargetMode = $event === 'selected' ? 'selected' : 'all_active'"
      >
        <label class="flex cursor-pointer items-center gap-2 text-[12.5px]">
          <RadioGroupItem value="all_active" />
          <span>全部在用助手（默认）</span>
        </label>
        <label class="flex cursor-pointer items-center gap-2 text-[12.5px]">
          <RadioGroupItem value="selected" />
          <span>仅限下方白名单助手</span>
        </label>
      </RadioGroup>

      <div v-if="draft.allowedTargetMode === 'selected'" class="mt-2 space-y-1 border-t border-border/60 pt-2">
        <p v-if="!otherActiveAssistants.length" class="muted text-[11.5px]">暂无其他未归档助手可选。</p>
        <div v-else class="grid gap-1">
          <label
            v-for="item in otherActiveAssistants"
            :key="item.id"
            class="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted/60"
          >
            <Checkbox
              :model-value="draft.allowedTargetIds.includes(item.id)"
              :disabled="effectiveReadOnly || busy"
              @update:model-value="toggleTarget(item.id, Boolean($event))"
            />
            <BotAvatar :avatar="item.settings.avatar" :identity="item.id" :size="18" />
            <span class="font-medium">{{ item.settings.name }}</span>
            <span v-if="item.settings.title" class="muted truncate text-[11px]">{{ item.settings.title }}</span>
          </label>
        </div>
      </div>
    </div>

    <Alert v-if="conflict" role="alert" class="text-xs">委派配置已有更新。已保留未保存的草稿，点「重置」可改用最新配置。</Alert>
    <Alert v-if="error" variant="destructive" class="py-1.5 text-xs" role="alert">{{ error }}</Alert>
    <p v-else-if="notice" class="muted text-xs" role="status">{{ notice }}</p>

    <div v-if="!effectiveReadOnly" class="flex justify-end gap-1.5">
      <Button type="button" variant="outline" size="sm" class="h-7 px-2.5 text-xs" :disabled="(!dirty && !conflict) || busy" @click="reset(); error=''; notice=''">重置</Button>
      <Button type="button" size="sm" class="h-7 px-3 text-xs" :disabled="!dirty || busy || conflict || !configuration" @click="save">
        {{ busy ? '保存中…' : '保存设置' }}
      </Button>
    </div>
  </div>
</template>

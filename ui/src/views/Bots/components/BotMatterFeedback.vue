<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { MessageSquareText } from '@lucide/vue'
import { deliveryIdentity, type ExperienceState, type FeedbackInput } from '@yss/protocol/contracts/bot-matter-experience.js'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage } from '@/services/workbench'
import { matterExperience, type ChannelMatter, type AudienceChoice, type AudiencePreview } from '@/services/workbench-matters'
import { compactProgress, matterStatusLabels } from '../schemas/channel-matter'
import BotAudience from './BotAudience.vue'

const props = defineProps<{ item:ChannelMatter; busy:boolean; messages:ExperienceState['messages']; priorIssues?:ExperienceState['priorIssues'] }>()
const emit = defineEmits<{ repair:[id:string]; received:[state:ExperienceState,repair:boolean] }>()
const open = ref(false)
const note = ref('')
const error = ref('')
const notice = ref('')
const saving = ref(false)
const preview = shallowRef<AudiencePreview>()
const priorFiles = shallowRef<ExperienceState['priorFiles']>()
const previous = shallowRef<FeedbackInput>()
const disabled = computed(() => props.busy || saving.value)
const latest = computed(() => props.messages.find(m => m.repair)?.repair)
watch(open,() => { error.value = ''; preview.value = undefined })
function follow(id:string) {
  open.value = false
  emit('repair',id)
}
async function send(action:FeedbackInput['action'], audience?:AudienceChoice) {
  const text = note.value.trim()
  if (!text || disabled.value) return
  const prior = previous.value
  const requestId = prior?.action === action && prior.note === text ? prior.requestId : crypto.randomUUID()
  const common = { requestId,note:text }
  const command = previous.value = action === 'record' ? { ...common,action } : { ...common,action,audience }
  saving.value = true
  error.value = notice.value = ''
  try {
    const result = await matterExperience(props.item,command)
    preview.value = result.audience
    priorFiles.value = result.priorFiles
    if (result.audience) return
    const saved = result.messages.find(m => m.requestId === requestId)
    emit('received',result,!!saved?.repairId)
    if (!saved) {
      error.value = result.notice || '请核对原反馈的办理情况。'
      return
    }
    previous.value = undefined
    note.value = ''
    notice.value = result.notice || '已记录'
    open.value = false
  } catch (cause) {
    error.value = errorMessage(cause)
    preview.value = undefined
  } finally { saving.value = false }
}
</script>

<template>
  <Dialog :open="open" @update:open="v => { if (!saving) open = v }">
    <DialogTrigger as-child>
      <Button type="button" size="sm" variant="outline" :disabled="disabled">
        <MessageSquareText />反馈{{ messages.length ? ' · ' + messages.length : '' }}
      </Button>
    </DialogTrigger>
    <DialogContent :layer-z-index="220" class="max-h-[88dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>反馈体验问题</DialogTitle>
        <DialogDescription class="break-words">
          {{ item.specSource?.title }} · 交付版本 {{ deliveryIdentity(item)?.slice(0,10) }}
        </DialogDescription>
      </DialogHeader>
      <section v-if="priorIssues?.length && !preview" aria-label="原版反馈" class="min-w-0 text-xs [overflow-wrap:anywhere]">
        <p class="font-medium">对照原版反馈</p>
        <p v-for="issue in priorIssues" :key="issue.id">
          {{ issue.deliveryId.slice(0,10) }} · {{ issue.note }}
          <Button type="button" variant="link" size="sm" :disabled="disabled || !!note" @click="note = issue.note">本版也能复现，填入问题</Button>
        </p>
      </section>
      <Textarea v-model="note" :disabled="disabled || !!preview" aria-label="问题与复现步骤" :maxlength="2048" :rows="3"
        placeholder="你做了什么，实际发生了什么？可附验收条款编号。" />
      <p class="text-xs leading-5 text-muted-foreground">仅记录会把问题留在本版。反馈并修复会先核对原件、分工和权限，再安排定位和独立复验。</p>
      <details v-if="preview && priorFiles?.length" class="text-xs leading-5 [overflow-wrap:anywhere]">
        <summary class="cursor-pointer font-medium">按分工只读共享原版受测文件，未改文件沿用原件</summary>
        <p v-for="p in priorFiles" :key="p.project">{{ p.project }} · {{ p.unchanged ? '只读沿用' : '定位问题' }} · {{ p.paths.join('、') }}</p>
      </details>
      <BotAudience v-if="preview" :preview="preview" :busy="disabled" plan
        @confirm="send('repair',$event)" @cancel="preview = undefined" />
      <p v-if="saving" role="status" class="text-sm text-muted-foreground">{{ previous?.action === 'repair' ? '正在核对版本和办理范围…' : '正在保存…' }}</p>
      <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
      <DialogFooter v-if="!preview" class="gap-2">
        <Button type="button" variant="outline" :disabled="disabled || !note.trim()" @click="send('record')">仅记录</Button>
        <Button type="button" :disabled="disabled || !note.trim()" @click="send('repair')">反馈并修复</Button>
      </DialogFooter>
      <section v-if="messages.length" class="min-w-0 divide-y border-t text-xs [overflow-wrap:anywhere]" aria-label="本版反馈">
        <article v-for="m in messages" :key="m.id" class="space-y-1 py-2">
          <p class="text-muted-foreground">{{ new Date(m.at).toLocaleString('zh-CN') }} · {{ m.operator }} · {{ m.action === 'record' ? '已记录' : m.compareWith ? '待对照修正版' : '已申请修复' }}</p>
          <p class="whitespace-pre-wrap">{{ m.note }}</p>
          <Button v-if="m.compareWith" variant="link" size="sm" class="px-0" :disabled="disabled" @click="follow(m.compareWith.matterId)">查看关联修复</Button>
          <Button v-if="m.repair" variant="link" size="sm" class="px-0" :disabled="disabled" @click="follow(m.repair.id)">
            {{ m.repair.deliveryId ? '查看修正版 ' + m.repair.deliveryId.slice(0,10) : '查看修复 · ' + matterStatusLabels[m.repair.status] }}
          </Button>
        </article>
      </section>
    </DialogContent>
  </Dialog>
  <p v-if="notice" role="status" class="order-last w-full text-xs text-muted-foreground">{{ notice }}</p>
  <div v-if="latest" class="order-last flex w-full flex-wrap items-center gap-x-2 text-xs">
    <Button type="button" size="sm" variant="link" class="px-0" :disabled="disabled" @click="follow(latest.id)">
      {{ latest.deliveryId ? '查看修正版 ' + latest.deliveryId.slice(0,10) : '查看修复 · ' + matterStatusLabels[latest.status] }}
    </Button>
    <span v-if="!latest.deliveryId" class="text-muted-foreground">{{ compactProgress(latest.nextStep) }}</span>
  </div>
</template>

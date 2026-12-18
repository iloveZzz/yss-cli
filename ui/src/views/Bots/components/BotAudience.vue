<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import { previewRecipients, type AudienceChoice, type AudiencePreview, type ChannelMatter, type MatterCommand } from '@/services/workbench-matters'

const props = defineProps<{
  item?: ChannelMatter
  plan?: boolean
  submit?: (command: MatterCommand) => Promise<ChannelMatter>
  preview?: AudiencePreview
  busy: boolean
}>()
const emit = defineEmits<{ confirm: [choice: AudienceChoice]; cancel: [] }>()
const panel = shallowRef<AudiencePreview>()
const choices = computed(() => props.preview ? [props.preview, ...props.preview.alternatives ?? []] : [])
const loading = ref(false)
const error = ref('')
const selected = ref<string[]>([])
const version = ref(0)
const visibleMembers = computed(() => props.plan ? panel.value?.members.filter(m => panel.value?.required.includes(m.id)) : panel.value?.members)
const invalid = computed(() => !panel.value || panel.value.required.some(id => !selected.value.includes(id)))
function display(data?: AudiencePreview) {
  panel.value = data
  selected.value = data?.members.filter(m => !m.issue && (!props.plan && m.approved || data.required.includes(m.id))).map(m => m.id) ?? []
}
watch(() => props.preview, display, { immediate: true })
async function adjust() {
  const m = props.item
  if (!m) return
  loading.value = true
  error.value = ''
  try {
    version.value = m.version
    display(await previewRecipients(m.conversationId, { requestId: crypto.randomUUID(), matterId: m.id, prompt: '', manage: true }))
  } catch (cause) { error.value = errorMessage(cause) }
  finally { loading.value = false }
}
async function confirm() {
  if (!panel.value || invalid.value) return
  const audience = { home: panel.value.home, revision: panel.value.revision,
    members: panel.value.members.filter(m => selected.value.includes(m.id)).map(({ id, digest }) => ({ id, digest })) }
  if (!props.item || !props.submit) return emit('confirm', audience)
  loading.value = true
  error.value = ''
  try {
    await props.submit({ action: 'confirmRecipients', requestId: crypto.randomUUID(), matterId: props.item.id, version: version.value, audience })
    display()
  } catch (cause) { error.value = errorMessage(cause) }
  finally { loading.value = false }
}
</script>
<template>
  <section class="grid gap-2 rounded-md border bg-background p-2 text-xs" aria-label="本事项接收范围">
    <div class="flex items-center justify-between gap-2">
      <strong>{{ item ? '本事项接收范围' : '本次协作 · 核对接收范围' }}</strong>
      <Button v-if="item" type="button" size="sm" variant="outline" :disabled="loading || busy" @click="adjust">
        {{ loading ? '核对中…' : panel ? '重新核对' : '调整成员' }}
      </Button>
    </div>
    <template v-if="panel">
      <p v-if="plan" class="text-muted-foreground">仅向下列成员共享本次请求、分工和获准的材料。</p>
      <p v-else class="text-muted-foreground">共享本次请求、各自分工和获准的相关材料。候补仅在接到分工时接收。工程写入需另行授权。</p>
      <label v-if="choices.length > 1" class="flex flex-wrap items-center gap-2">本事项工程
        <select class="max-w-full rounded border bg-background p-1" :value="choices.indexOf(panel)" :disabled="busy || loading"
          @change="display(choices[Number(($event.target as HTMLSelectElement).value)])">
          <option v-for="(choice, index) in choices" :key="index" :value="index">{{ choice.homeLabel }}</option>
        </select>
      </label>
      <p v-else-if="panel.home" class="font-medium">本次确认 Home 工程 · {{ panel.homeLabel }}</p>
      <div class="grid max-h-44 gap-1 overflow-auto">
        <label v-for="m in visibleMembers" :key="m.id" class="flex flex-wrap items-center gap-x-2 py-0.5">
          <input v-if="!plan" v-model="selected" type="checkbox" :value="m.id" :disabled="busy || loading || !!m.issue || panel.required.includes(m.id)" />
          <strong>{{ m.id === panel.hostId ? '主持' : panel.required.includes(m.id) ? '参与' : '候补' }} · {{ m.name }}</strong>
          <span v-if="m.assignment" class="text-foreground">{{ m.assignment }}</span>
          <span class="text-muted-foreground break-all">{{ m.service }} · {{ m.project || '仅材料' }} · {{ m.permission }}</span>
          <span v-if="m.changed || m.issue" class="text-destructive">{{ m.issue || m.changes?.join('、') || '配置已变化' }}</span>
        </label>
      </div>
      <p v-if="panel.removed.length" class="text-destructive">已退出 · {{ panel.removed.join('、') }}</p>
      <p v-if="invalid" role="alert">必需成员不可用，请核对成员和运行时配置。</p>
      <div class="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" :disabled="busy || loading" @click="item ? display() : emit('cancel')">取消</Button>
        <Button type="button" size="sm" :disabled="invalid || busy || loading" @click="confirm">{{ item ? '确认接收范围' : plan ? '确认分工并发送' : '确认并发送' }}</Button>
      </div>
    </template>
    <template v-else-if="item">
      <div v-for="m in item.audience?.members" :key="m.id" class="break-all">{{ m.name }} · {{ m.service }} · {{ m.project || '仅材料' }} · {{ m.permission }}</div>
      <p v-if="!item.audience?.members.length">待核对接收范围</p>
    </template>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
  </section>
</template>

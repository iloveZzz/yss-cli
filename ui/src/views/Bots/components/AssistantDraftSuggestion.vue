<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, useId, watch } from 'vue'
import { Sparkles } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Label } from '@/components/ui/label'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { dshReadOnlyView, errorMessage } from '@/services/workbench'
import { suggestAssistantDraft, type AssistantDraftSuggestion, type AssistantSettings } from '@/services/workbench-bots'
import { isExecutableAgentHost } from '@/services/workbench-platform'

const props = defineProps<{ fields: AssistantSettings; disabled?: boolean }>()
const emit = defineEmits<{ apply: [suggestion: AssistantDraftSuggestion] }>()
const id = useId()
const open = ref(false)
const description = ref('')
const request = shallowRef<AbortController>()
const suggestion = shallowRef<AssistantDraftSuggestion>()
const status = ref('')
const failed = ref(false)
const needsPiModel = computed(() => props.fields.runtime.host === 'pi' && !props.fields.runtime.model)
const canGenerate = computed(() => !props.disabled && !dshReadOnlyView.value &&
  isExecutableAgentHost(props.fields.runtime.host) && !needsPiModel.value && Boolean(description.value.trim()))

function clearResult() {
  request.value?.abort()
  request.value = undefined
  suggestion.value = undefined
  status.value = ''
  failed.value = false
}

watch([
  open, description, () => props.disabled, () => props.fields.name, () => props.fields.profile,
  () => props.fields.runtime.host, () => props.fields.runtime.model?.provider, () => props.fields.runtime.model?.id,
], clearResult, { flush: 'sync' })
onScopeDispose(clearResult)

async function generate() {
  if (!canGenerate.value || request.value) return
  clearResult()
  const controller = new AbortController()
  request.value = controller
  const { name, profile, runtime } = props.fields
  try {
    const result = await suggestAssistantDraft({ name, profile, runtime, description: description.value.trim() }, controller.signal)
    if (controller.signal.aborted) return
    suggestion.value = result
    status.value = '建议已生成，请核对后填入草稿。'
  } catch (cause) {
    if (controller.signal.aborted) return
    failed.value = true
    status.value = errorMessage(cause)
  } finally {
    if (request.value === controller) request.value = undefined
  }
}

function apply() {
  if (props.disabled || !suggestion.value) return
  emit('apply', suggestion.value)
  status.value = '已填入称号和角色指令，可继续编辑。'
}
</script>

<template>
  <Collapsible v-if="!dshReadOnlyView" v-model:open="open" class="grid min-w-0 gap-2">
    <CollapsibleTrigger as-child>
      <Button type="button" variant="outline" size="sm" class="justify-self-start" :disabled="disabled">
        <Sparkles aria-hidden="true" />AI 补充称号和角色指令
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent class="grid min-w-0 gap-2 rounded-lg border bg-muted/25 p-3">
      <Label :for="id + '-description'">助手职责描述</Label>
      <Textarea :id="id + '-description'" v-model="description" :rows="3" maxlength="2000"
        :aria-describedby="id + '-hint'" placeholder="例如，整理访谈和需求，先给结论，再列出待确认事项" />
      <p :id="id + '-hint'" class="muted">
        {{ needsPiModel ? '请先在下方为 Pi 手动选择一个模型后再生成建议。' : '使用下方选择的 Agent 和模型生成建议。' }}
      </p>
      <div class="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" :disabled="!canGenerate" @click="request ? clearResult() : generate()">
          <Spinner v-if="request" aria-hidden="true" />{{ request ? '停止生成' : '生成建议' }}
        </Button>
        <p v-if="request" class="muted">正在生成建议…</p>
      </div>
      <p role="status" class="break-words empty:hidden" :class="failed ? 'text-destructive' : 'muted'">{{ status }}</p>
      <div v-if="suggestion" class="grid min-w-0 gap-2">
        <dl class="grid min-w-0 gap-1 text-sm">
          <dt class="font-medium">建议称号</dt>
          <dd class="break-words">{{ suggestion.title }}</dd>
          <dt class="mt-1 font-medium">建议角色指令</dt>
          <dd class="max-h-40 overflow-y-auto whitespace-pre-wrap break-words" tabindex="0">{{ suggestion.instruction }}</dd>
        </dl>
        <Button type="button" variant="outline" size="sm" class="justify-self-start" :disabled="disabled" @click="apply">
          {{ fields.title.trim() || fields.instruction.trim() ? '用建议替换两项草稿' : '填入两项草稿' }}
        </Button>
      </div>
    </CollapsibleContent>
  </Collapsible>
</template>

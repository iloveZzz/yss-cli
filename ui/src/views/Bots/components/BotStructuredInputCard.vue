<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Check, ChevronDown, ChevronRight, Copy, RotateCcw, SkipForward } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import { errorMessage } from '@/services/workbench'
import {
  cancelStructuredInput,
  retryStructuredInput,
  submitStructuredInput,
  type BotStructuredInputCard,
} from '@/services/workbench-bots'

const props = defineProps<{
  card: BotStructuredInputCard
  readOnly?: boolean
}>()

const emit = defineEmits<{ changed: [] }>()

const busy = ref(false)
const error = ref('')
const copied = ref(false)
const showRawPayload = ref(false)

const selectedChoices = ref<string[]>([])
const formValues = reactive<Record<string, string>>({})
const draftValue = ref('')
const fields = computed(() => Array.isArray(props.card.fields) ? props.card.fields : [])

watch(
  () => props.card.id,
  () => {
    selectedChoices.value = []
    for (const key of Object.keys(formValues)) delete formValues[key]
    for (const f of fields.value) {
      if (f?.id) formValues[f.id] = f.defaultValue ?? ''
    }
    draftValue.value = props.card.draftContent ?? ''
    error.value = ''
  },
  { immediate: true },
)

const isPending = computed(() => props.card.status === 'pending')
const canAct = computed(() => !props.readOnly && isPending.value)
// A skill interaction has no ordinary fields. Never send it as an empty form.
const supported = computed(() => {
  const card = props.card
  if (card.interaction != null) return false
  switch (card.cardType) {
    case 'form': return fields.value.length > 0 && fields.value.every(f =>
      f?.id && f.label && ['text', 'textarea', 'select', 'date'].includes(f.type))
    case 'choice': return Array.isArray(card.options) && card.options.length > 0 && card.options.every(o => o?.label)
    case 'confirm': return Array.isArray(card.confirmActions) && card.confirmActions.length > 0 && card.confirmActions.every(Boolean)
    case 'draft': return true
    default: return false
  }
})

function toggleChoice(label: string) {
  if (!canAct.value) return
  if (props.card.multiSelect) {
    if (selectedChoices.value.includes(label)) {
      selectedChoices.value = selectedChoices.value.filter(v => v !== label)
    } else {
      selectedChoices.value = [...selectedChoices.value, label]
    }
  } else {
    selectedChoices.value = [label]
  }
}

async function handleSubmit(explicitValue?: unknown) {
  if (!canAct.value || busy.value || !supported.value) return
  busy.value = true
  error.value = ''
  try {
    let payload: unknown = explicitValue
    if (payload === undefined) {
      if (props.card.cardType === 'choice') {
        payload = props.card.multiSelect ? selectedChoices.value : (selectedChoices.value[0] ?? '')
      } else if (props.card.cardType === 'form') {
        payload = { ...formValues }
      } else if (props.card.cardType === 'draft') {
        payload = { text: draftValue.value }
      }
    }
    await submitStructuredInput(props.card.id, payload)
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleCancelSkip() {
  if (!canAct.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await cancelStructuredInput(props.card.id)
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleRetry() {
  if (props.readOnly || props.card.status !== 'deliveryFailed' || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await retryStructuredInput(props.card.id)
    emit('changed')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch {
    // Clipboard unavailable
  }
}
</script>

<template>
  <article class="my-2 rounded-lg border border-border bg-card p-3.5 text-xs shadow-xs" :aria-label="`结构化收集卡：${card.title}`">
    <header class="flex flex-wrap items-center justify-between gap-2">
      <strong class="text-sm">{{ card.title }}</strong>
      <span class="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">
        {{
          card.status === 'pending'
            ? '等待填写'
            : card.status === 'answered'
              ? '已答复'
              : card.status === 'cancelled'
                ? '已跳过本次收集'
                : card.status === 'deliveryFailed'
                  ? '送达失败待重试'
                  : '已过期'
        }}
      </span>
    </header>
    <p v-if="card.reason" class="mt-1 text-muted-foreground">{{ card.reason }}</p>

    <!-- Pending interactive controls -->
    <div v-if="isPending" class="mt-3 space-y-2.5">
      <p v-if="!supported" role="alert" class="text-destructive">
        当前页面无法显示这张卡片，已停用提交。请更新工作台页面后重新打开原话题。
      </p>
      <!-- choice -->
      <template v-else-if="card.cardType === 'choice'">
        <div class="space-y-1.5">
          <button
            v-for="opt in card.options"
            :key="opt.label"
            type="button"
            class="flex w-full items-start gap-2 rounded-md border p-2 text-left transition-colors"
            :class="selectedChoices.includes(opt.label) ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted/50'"
            :disabled="!canAct || busy"
            @click="toggleChoice(opt.label)"
          >
            <Checkbox v-if="card.multiSelect" :model-value="selectedChoices.includes(opt.label)" class="mt-0.5 pointer-events-none" />
            <div class="min-w-0 flex-1">
              <div class="font-medium">{{ opt.label }}</div>
              <div v-if="opt.description" class="text-muted-foreground">{{ opt.description }}</div>
            </div>
          </button>
        </div>
      </template>

      <!-- form (max 6 fields, zero password input) -->
      <template v-else-if="card.cardType === 'form'">
        <div v-for="field in card.fields" :key="field.id" class="space-y-1">
          <Label :for="`si-${card.id}-${field.id}`">
            {{ field.label }}<span v-if="field.required" class="text-destructive"> *</span>
          </Label>
          <Textarea
            v-if="field.type === 'textarea'"
            :id="`si-${card.id}-${field.id}`"
            v-model="formValues[field.id]"
            :placeholder="field.placeholder"
            :disabled="!canAct || busy"
            rows="3"
          />
          <SingleSelect
            v-else-if="field.type === 'select'"
            :id="`si-${card.id}-${field.id}`"
            v-model="formValues[field.id]"
            :options="[{ value: '', label: '请选择…' }, ...(field.options ?? []).map(opt => ({ value: opt, label: opt }))]"
            size="sm"
            :disabled="!canAct || busy"
            :aria-label="field.label"
            class="w-full"
          />
          <Input
            v-else
            :id="`si-${card.id}-${field.id}`"
            v-model="formValues[field.id]"
            :type="field.type === 'date' ? 'date' : 'text'"
            :placeholder="field.placeholder || (field.type === 'date' ? 'YYYY-MM-DD' : '')"
            :disabled="!canAct || busy"
          />
        </div>
      </template>

      <!-- draft -->
      <template v-else-if="card.cardType === 'draft'">
        <div class="flex items-center justify-between">
          <Label :for="`si-draft-${card.id}`">{{ card.draftLabel || '可编辑草稿' }}</Label>
          <Button type="button" size="sm" variant="ghost" @click="copyText(draftValue)">
            <component :is="copied ? Check : Copy" :size="12" aria-hidden="true" />
            <span>{{ copied ? '已复制' : '复制草稿' }}</span>
          </Button>
        </div>
        <Textarea :id="`si-draft-${card.id}`" v-model="draftValue" rows="6" :disabled="!canAct || busy" />
      </template>

      <!-- confirm -->
      <template v-else-if="card.cardType === 'confirm'">
        <div v-if="card.confirmPreview" class="whitespace-pre-wrap rounded border border-border/70 bg-muted/40 p-2.5">
          {{ card.confirmPreview }}
        </div>
        <div v-if="canAct" class="flex flex-wrap gap-2">
          <Button
            v-for="(act, idx) in card.confirmActions"
            :key="act"
            type="button"
            size="sm"
            :variant="idx === 0 ? 'default' : 'outline'"
            :disabled="busy"
            @click="handleSubmit(act)"
          >
            {{ act }}
          </Button>
        </div>
      </template>

      <div v-if="canAct" class="flex flex-wrap items-center gap-2 pt-1">
        <Button
          v-if="card.cardType !== 'confirm'"
          type="button"
          size="sm"
          :disabled="busy || !supported || (card.cardType === 'choice' && selectedChoices.length === 0)"
          @click="handleSubmit()"
        >
          提交答复
        </Button>
        <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="handleCancelSkip">
          <SkipForward :size="13" aria-hidden="true" />
          <span>取消/跳过本次收集</span>
        </Button>
      </div>
    </div>

    <!-- Settled / deliveryFailed / expired states -->
    <div v-else class="mt-2.5 space-y-1.5">
      <p v-if="card.readableSummary" class="rounded bg-muted/50 px-2.5 py-1.5 font-medium">
        {{ card.readableSummary }}
      </p>
      <p v-if="card.status === 'deliveryFailed' && card.deliveryError" role="alert" class="text-amber-700 dark:text-amber-300">
        {{ card.deliveryError }}
      </p>
      <p v-if="card.status === 'expired'" class="text-muted-foreground">
        所属轮次已中止、超时或经冷重启，本次收集已过期（不可重试送达）。
      </p>
      <div class="flex flex-wrap items-center gap-2">
        <Button
          v-if="!readOnly && card.status === 'deliveryFailed'"
          type="button"
          size="sm"
          variant="outline"
          :disabled="busy"
          @click="handleRetry"
        >
          <RotateCcw :size="12" aria-hidden="true" />
          <span>重试送达</span>
        </Button>
        <Button
          v-if="card.readableSummary"
          type="button"
          size="sm"
          variant="ghost"
          @click="copyText(card.readableSummary)"
        >
          <component :is="copied ? Check : Copy" :size="12" aria-hidden="true" />
          <span>{{ copied ? '已复制' : '复制内容' }}</span>
        </Button>
        <Button
          v-if="card.lockedPayload"
          type="button"
          size="sm"
          variant="ghost"
          class="text-muted-foreground"
          @click="showRawPayload = !showRawPayload"
        >
          <component :is="showRawPayload ? ChevronDown : ChevronRight" :size="12" aria-hidden="true" />
          <span>{{ showRawPayload ? '收起原始结构化回传' : '查看原始结构化回传' }}</span>
        </Button>
      </div>
      <pre v-if="showRawPayload && card.lockedPayload" class="overflow-x-auto rounded bg-muted/60 p-2 text-[11px]">{{ JSON.stringify(card.lockedPayload, null, 2) }}</pre>
    </div>

    <p v-if="error" role="alert" class="mt-2 text-destructive">{{ error }}</p>
  </article>
</template>

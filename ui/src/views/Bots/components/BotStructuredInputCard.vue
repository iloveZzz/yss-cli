<script setup lang="ts">
import BotCardDisclosure from './BotCardDisclosure.vue'
import { computed, ref, watch } from 'vue'
import { Check, ChevronDown, ChevronRight, Copy, RotateCcw, SkipForward } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import StructuredFields from '@/components/StructuredFields.vue'
import { checkFields, initialValue, structuredFields, type FieldValues } from '@yss/protocol/structured-fields'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  getStructuredInput,
  cancelStructuredInput,
  retryStructuredInput,
  submitStructuredInput,
  type BotStructuredInputCard,
} from '@/services/workbench-bots'

const props = defineProps<{
  card: BotStructuredInputCard
  collapsible?: boolean
  readOnly?: boolean
}>()

const emit = defineEmits<{ changed: [] }>()

const busy = ref(false)
const error = ref('')
const copied = ref(false)
const showRawPayload = ref(false)

const selectedChoices = ref<string[]>([])
const formValues = ref<FieldValues>({})
const tried = ref(false)
const locked = ref(false)
const uncertain = ref(false)
const draftValue = ref('')
const fields = computed(() => (Array.isArray(props.card.fields) ? props.card.fields : []))

const isPending = computed(() => props.card.status === 'pending')
const canAct = computed(() => !props.readOnly && isPending.value && !locked.value && !uncertain.value)
const checked = computed(() => checkFields(fields.value, formValues.value))
const key = computed(() =>
  JSON.stringify([
    'yss:pending',
    dshWorkbenchView.value,
    props.card.conversationId,
    props.card.jobId,
    props.card.id,
    props.card.revision,
  ]),
)
watch(
  [key, isPending, () => props.readOnly],
  ([id, pending, readOnly]) => {
    tried.value = locked.value = uncertain.value = false
    selectedChoices.value = []
    formValues.value = Object.fromEntries(fields.value.map((f) => [f.id, initialValue(f)]))
    draftValue.value = props.card.draftContent ?? ''
    error.value = ''
    if (readOnly || props.card.interaction) return
    try {
      if (!pending) {
        sessionStorage.removeItem(id)
        return
      }
      const saved = JSON.parse(sessionStorage.getItem(id) ?? 'null')
      if (!saved) return
      if (typeof saved.text === 'string') draftValue.value = saved.text
      if (Array.isArray(saved.choices))
        selectedChoices.value = saved.choices.filter((s: string) =>
          props.card.options?.some((o) => o.label === s),
        )
      for (const f of fields.value) {
        const value = saved.values?.[f.id]
        if (
          f.type === 'multi'
            ? Array.isArray(value) && value.every((v) => typeof v === 'string')
            : typeof value === 'string'
        )
          formValues.value[f.id] = value
      }
      uncertain.value = saved.uncertain === true
    } catch {
      error.value = '暂时无法读取本页草稿'
    }
  },
  { immediate: true },
)
watch(
  [formValues, draftValue, selectedChoices, uncertain],
  () => {
    if (props.readOnly || !isPending.value || props.card.interaction || locked.value) return
    try {
      sessionStorage.setItem(
        key.value,
        JSON.stringify({
          text: draftValue.value,
          choices: selectedChoices.value,
          values: formValues.value,
          uncertain: uncertain.value,
        }),
      )
    } catch {
      error.value = '草稿仅在当前页面保留'
    }
  },
  { deep: true },
)

function finish(owner: string) {
  if (owner !== key.value) return
  locked.value = true
  uncertain.value = false
  try {
    sessionStorage.removeItem(owner)
  } catch {
    /* Storage is optional. */
  }
}
async function receipt() {
  const owner = key.value
  try {
    const current = await getStructuredInput(props.card.id)
    if (owner !== key.value || props.readOnly || !isPending.value) return
    if (
      current.jobId !== props.card.jobId ||
      current.conversationId !== props.card.conversationId ||
      current.id !== props.card.id ||
      current.revision !== props.card.revision
    ) {
      error.value = '收集卡版本已改变，请刷新后核对。'
      emit('changed')
      return
    }
    if (current.status !== 'pending') finish(owner)
    else uncertain.value = false
    error.value = locked.value ? '' : '尚未收到答复，请核对后再提交。'
    emit('changed')
  } catch {
    if (owner === key.value) error.value = '送达状态未知，请恢复连接后核对回执。'
  }
}

// A skill interaction has no ordinary fields. Never send it as an empty form.
const supported = computed(() => {
  const card = props.card
  if (card.interaction != null) return false
  switch (card.cardType) {
    case 'form':
      return structuredFields.safeParse(fields.value).success
    case 'choice':
      return Array.isArray(card.options) && card.options.length > 0 && card.options.every((o) => o?.label)
    case 'confirm':
      return (
        Array.isArray(card.confirmActions) &&
        card.confirmActions.length > 0 &&
        card.confirmActions.every(Boolean)
      )
    case 'draft':
      return true
    default:
      return false
  }
})

function toggleChoice(label: string) {
  if (!canAct.value) return
  if (props.card.multiSelect) {
    if (selectedChoices.value.includes(label)) {
      selectedChoices.value = selectedChoices.value.filter((v) => v !== label)
    } else {
      selectedChoices.value = [...selectedChoices.value, label]
    }
  } else {
    selectedChoices.value = [label]
  }
}

async function handleSubmit(explicitValue?: unknown) {
  if (!canAct.value || busy.value || !supported.value) return
  const owner = key.value
  tried.value = true
  if (props.card.cardType === 'form' && Object.keys(checked.value.errors).length) return
  busy.value = true
  error.value = ''
  try {
    let payload: unknown = explicitValue
    if (payload === undefined) {
      if (props.card.cardType === 'choice') {
        payload = props.card.multiSelect ? selectedChoices.value : (selectedChoices.value[0] ?? '')
      } else if (props.card.cardType === 'form') {
        payload = checked.value.values
      } else if (props.card.cardType === 'draft') {
        payload = { text: draftValue.value }
      }
    }
    uncertain.value = true
    await submitStructuredInput(props.card.id, payload)
    finish(owner)
    emit('changed')
  } catch (err) {
    if (owner === key.value) {
      await receipt()
      if (owner === key.value && !uncertain.value && !locked.value) error.value = errorMessage(err)
    }
  } finally {
    busy.value = false
  }
}

async function handleCancelSkip() {
  if (!canAct.value || busy.value) return
  const owner = key.value
  busy.value = true
  error.value = ''
  uncertain.value = true
  try {
    await cancelStructuredInput(props.card.id)
    finish(owner)
    emit('changed')
  } catch (err) {
    if (owner === key.value) await receipt()
    if (owner === key.value && !uncertain.value && !locked.value) error.value = errorMessage(err)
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
    setTimeout(() => {
      copied.value = false
    }, 1500)
  } catch {
    // Clipboard unavailable
  }
}
</script>

<template>
  <article
    :data-bot-card="collapsible || undefined"
    tabindex="-1"
    class="my-2 rounded-lg border border-border bg-card p-3.5 text-xs shadow-xs"
    :aria-label="`结构化收集卡：${card.title}`"
  >
    <BotCardDisclosure :card="card" :fixed="!collapsible">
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
              :class="
                selectedChoices.includes(opt.label)
                  ? 'border-primary bg-primary/10'
                  : 'border-border hover:bg-muted/50'
              "
              :disabled="!canAct || busy"
              @click="toggleChoice(opt.label)"
            >
              <Checkbox
                v-if="card.multiSelect"
                :model-value="selectedChoices.includes(opt.label)"
                class="mt-0.5 pointer-events-none"
              />
              <div class="min-w-0 flex-1">
                <div class="font-medium">{{ opt.label }}</div>
                <div v-if="opt.description" class="text-muted-foreground">{{ opt.description }}</div>
              </div>
            </button>
          </div>
        </template>

        <!-- form (max 6 fields, zero password input) -->
        <template v-else-if="card.cardType === 'form'">
          <StructuredFields
            v-model="formValues"
            :fields="fields"
            :disabled="!canAct || busy"
            :errors="tried ? checked.errors : {}"
          />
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
          <div
            v-if="card.confirmPreview"
            class="whitespace-pre-wrap rounded border border-border/70 bg-muted/40 p-2.5"
          >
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

        <Button v-if="uncertain && !readOnly && !busy" type="button" size="sm" @click="receipt"
          >核对回执</Button
        >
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
        <p
          v-if="card.status === 'deliveryFailed' && card.deliveryError"
          role="alert"
          class="text-amber-700 dark:text-amber-300"
        >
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
        <pre
          v-if="showRawPayload && card.lockedPayload"
          class="overflow-x-auto rounded bg-muted/60 p-2 text-[11px]"
          >{{ JSON.stringify(card.lockedPayload, null, 2) }}</pre>
      </div>

      <p v-if="error" role="alert" class="mt-2 text-destructive">{{ error }}</p>
    </BotCardDisclosure>
  </article>
</template>

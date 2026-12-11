<script setup lang="ts">
import { computed, onMounted, onScopeDispose, reactive, shallowRef } from 'vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { useWorkbench } from '@/hooks/useWorkbench'
import { dshWorkbenchView, errorMessage } from '@/services/workbench'
import {
  DEFAULT_DELEGATION_GUARDRAILS,
  getDelegationGuardrails,
  saveDelegationGuardrails,
  type WorkbenchDelegationGuardrails,
} from '@/services/workbench-delegation'

const { sourceState } = useWorkbench()
const owner = new AbortController()
const loading = shallowRef(false)
const saving = shallowRef(false)
const error = shallowRef('')
const notice = shallowRef('')
const saved = shallowRef<WorkbenchDelegationGuardrails>({ ...DEFAULT_DELEGATION_GUARDRAILS })

const form = reactive({
  maxDepth: DEFAULT_DELEGATION_GUARDRAILS.maxDepth,
  maxConcurrentFanOut: DEFAULT_DELEGATION_GUARDRAILS.maxConcurrentFanOut,
  maxCumulativeFanOut: DEFAULT_DELEGATION_GUARDRAILS.maxCumulativeFanOut,
  defaultTimeoutSec: DEFAULT_DELEGATION_GUARDRAILS.defaultTimeoutSec,
})

const isStalled = computed(
  () => (sourceState.value as { runtimeHealth?: { status?: string } } | undefined)?.runtimeHealth?.status === 'stalled',
)
const canEdit = computed(() => !dshWorkbenchView.value && !isStalled.value)

const dirty = computed(() =>
  form.maxDepth !== saved.value.maxDepth
  || form.maxConcurrentFanOut !== saved.value.maxConcurrentFanOut
  || form.maxCumulativeFanOut !== saved.value.maxCumulativeFanOut
  || form.defaultTimeoutSec !== saved.value.defaultTimeoutSec,
)

function applyFrom(data: WorkbenchDelegationGuardrails) {
  saved.value = { ...data }
  form.maxDepth = data.maxDepth
  form.maxConcurrentFanOut = data.maxConcurrentFanOut
  form.maxCumulativeFanOut = data.maxCumulativeFanOut
  form.defaultTimeoutSec = data.defaultTimeoutSec
}

async function load() {
  if (loading.value || owner.signal.aborted) return
  loading.value = true
  error.value = ''
  try {
    const data = await getDelegationGuardrails(owner.signal)
    if (!owner.signal.aborted) applyFrom(data)
  } catch (cause) {
    if (!owner.signal.aborted) error.value = errorMessage(cause)
  } finally {
    loading.value = false
  }
}

async function save() {
  if (saving.value || !canEdit.value || owner.signal.aborted) return
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    const updated = await saveDelegationGuardrails(
      {
        maxDepth: Number(form.maxDepth),
        maxConcurrentFanOut: Number(form.maxConcurrentFanOut),
        maxCumulativeFanOut: Number(form.maxCumulativeFanOut),
        defaultTimeoutSec: Number(form.defaultTimeoutSec),
      },
      owner.signal,
    )
    if (!owner.signal.aborted) {
      applyFrom(updated)
      notice.value = '已保存跨 Bot 委派护栏默认上限，将在下一次新委派中生效。'
    }
  } catch (cause) {
    if (!owner.signal.aborted) error.value = errorMessage(cause)
  } finally {
    saving.value = false
  }
}

function restoreDefaults() {
  form.maxDepth = DEFAULT_DELEGATION_GUARDRAILS.maxDepth
  form.maxConcurrentFanOut = DEFAULT_DELEGATION_GUARDRAILS.maxConcurrentFanOut
  form.maxCumulativeFanOut = DEFAULT_DELEGATION_GUARDRAILS.maxCumulativeFanOut
  form.defaultTimeoutSec = DEFAULT_DELEGATION_GUARDRAILS.defaultTimeoutSec
}

onMounted(() => { void load() })
onScopeDispose(() => { owner.abort() })
</script>

<template>
  <Card class="platform-section block gap-0 py-0 shadow-none" aria-label="跨 Bot 委派协作护栏">
    <div class="section-heading">
      <div>
        <h2>跨 Bot 委派协作护栏</h2>
        <p class="muted text-xs">
          控制多 Bot 串接深度、并行扇出与超时预算；环路始终拦截，默认按目标 Bot 完整授权执行。
        </p>
      </div>
      <Badge variant="outline" class="shrink-0">工作台默认上限</Badge>
    </div>

    <Alert v-if="error" variant="destructive" class="notice error mt-2" role="alert">{{ error }}</Alert>
    <Alert v-else-if="notice" role="status" class="notice mt-2">{{ notice }}</Alert>

    <form class="mt-3 space-y-3" @submit.prevent="save">
      <div class="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        <Field class="gap-1">
          <FieldLabel for="delegation-max-depth" class="text-xs">最大深度（1–5）</FieldLabel>
          <div class="relative flex items-center">
            <Input
              id="delegation-max-depth"
              v-model.number="form.maxDepth"
              type="number"
              min="1"
              max="5"
              step="1"
              class="h-8 tabular-nums"
              style="padding-right: 2rem"
              :disabled="!canEdit || saving || loading"
            />
            <span class="pointer-events-none absolute right-2.5 text-[11px] text-muted-foreground">跳</span>
          </div>
          <p class="muted text-[11px]">默认 3 跳，环路永阻断</p>
        </Field>

        <Field class="gap-1">
          <FieldLabel for="delegation-max-concurrent" class="text-xs">单轮并发扇出（1–8）</FieldLabel>
          <div class="relative flex items-center">
            <Input
              id="delegation-max-concurrent"
              v-model.number="form.maxConcurrentFanOut"
              type="number"
              min="1"
              max="8"
              step="1"
              class="h-8 tabular-nums"
              style="padding-right: 2rem"
              :disabled="!canEdit || saving || loading"
            />
            <span class="pointer-events-none absolute right-2.5 text-[11px] text-muted-foreground">项</span>
          </div>
          <p class="muted text-[11px]">同时在途上限，默认 4</p>
        </Field>

        <Field class="gap-1">
          <FieldLabel for="delegation-max-cumulative" class="text-xs">单轮累计扇出（1–16）</FieldLabel>
          <div class="relative flex items-center">
            <Input
              id="delegation-max-cumulative"
              v-model.number="form.maxCumulativeFanOut"
              type="number"
              min="1"
              max="16"
              step="1"
              class="h-8 tabular-nums"
              style="padding-right: 2rem"
              :disabled="!canEdit || saving || loading"
            />
            <span class="pointer-events-none absolute right-2.5 text-[11px] text-muted-foreground">项</span>
          </div>
          <p class="muted text-[11px]">不小于并发数，默认 8</p>
        </Field>

        <Field class="gap-1">
          <FieldLabel for="delegation-default-timeout" class="text-xs">单次默认超时（60–3600）</FieldLabel>
          <div class="relative flex items-center">
            <Input
              id="delegation-default-timeout"
              v-model.number="form.defaultTimeoutSec"
              type="number"
              min="60"
              max="3600"
              step="30"
              class="h-8 tabular-nums"
              style="padding-right: 2rem"
              :disabled="!canEdit || saving || loading"
            />
            <span class="pointer-events-none absolute right-2.5 text-[11px] text-muted-foreground">秒</span>
          </div>
          <p class="muted text-[11px]">总预算，默认 900 秒</p>
        </Field>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <p v-if="dshWorkbenchView" class="muted text-xs">
          DSH 视图不可修改护栏，请在本机桌面或本机浏览器操作。
        </p>
        <p v-else-if="isStalled" class="muted text-xs">
          服务处于停滞态，暂不可修改护栏设置。
        </p>
        <span v-else class="muted text-[11.5px]">修改后仅对后续新发起的委派任务生效。</span>

        <div class="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            class="h-7 px-2.5 text-xs"
            :disabled="!canEdit || saving || loading"
            @click="restoreDefaults"
          >
            恢复默认
          </Button>
          <Button type="submit" size="sm" class="h-7 px-3 text-xs" :disabled="!canEdit || !dirty || saving || loading">
            <LoadingIndicator :active="saving" />
            {{ saving ? '保存中…' : '保存护栏配置' }}
          </Button>
        </div>
      </div>
    </form>
  </Card>
</template>

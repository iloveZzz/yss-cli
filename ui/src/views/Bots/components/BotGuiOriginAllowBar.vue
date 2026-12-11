<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import { ShieldPlus } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { ApiError, errorMessage } from '@/services/workbench'
import {
  allowRoundBlockedOrigin,
  type AllowRoundBlockedOriginResult,
} from '@/services/workbench-cua'

const props = defineProps<{
  conversationId: string
  jobId: string
  assistantName: string
  blockedOrigins: readonly string[]
  assistantCeilingOrigins?: readonly string[]
  sessionOrigins?: readonly string[]
  disabledReason?: string
  appliedMap?: Readonly<Record<string, {
    scope: string
    assistantId: string
    assistantName: string
    appliedAt: string
    nextJobId?: string
    dispatchError?: string
  }>>
}>()

const emit = defineEmits<{
  updated: [result: AllowRoundBlockedOriginResult]
}>()

const busyOrigin = shallowRef<string | null>(null)
const pendingConfirmOrigin = shallowRef<string | null>(null)
const pendingConfirmMessage = shallowRef('')
const localApplied = ref<Record<string, { scope: string; dispatchError?: string }>>({})
const errorText = shallowRef('')
const successText = shallowRef('')

function isOriginCovered(origin: string, list: readonly string[] | undefined): boolean {
  if (!list?.length) return false
  const norm = origin.trim().toLowerCase()
  for (const raw of list) {
    const entry = raw.trim().toLowerCase()
    if (entry === norm) return true
    const m = entry.match(/^(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]):\*$/)
    if (m) {
      try {
        const parsed = new URL(norm)
        const host = parsed.hostname.toLowerCase()
        const normalizedHost = host === '::1' ? '[::1]' : host
        if (parsed.protocol === `${m[1]}:` && normalizedHost === m[2]) return true
      } catch {
        // ignore
      }
    }
  }
  return false
}

const origins = computed(() =>
  Array.from(new Set(props.blockedOrigins.filter(o => typeof o === 'string' && o.trim())))
    .filter(o => {
      // Hide origins already covered by BOTH assistant ceiling and current session whitelist (unless already applied in this round)
      if (localApplied.value[o] || props.appliedMap?.[o]) return true
      if (!props.assistantCeilingOrigins || !props.sessionOrigins) return true
      return !(isOriginCovered(o, props.assistantCeilingOrigins) && isOriginCovered(o, props.sessionOrigins))
    }),
)

function appliedInfo(origin: string) {
  return localApplied.value[origin] ?? props.appliedMap?.[origin]
}

function isCaseA(origin: string): boolean {
  if (!props.assistantCeilingOrigins) return false
  return isOriginCovered(origin, props.assistantCeilingOrigins)
}

function actionButtonLabel(origin: string): string {
  if (busyOrigin.value === origin) return '处理中…'
  if (props.assistantCeilingOrigins) {
    return isCaseA(origin)
      ? `将 ${origin} 恢复至本会话白名单并开启新轮次`
      : `将 ${origin} 加入助手（${props.assistantName}）与本会话白名单并开启新轮次`
  }
  return `将 ${origin} 写入白名单并开启新轮次`
}

async function submitOrigin(origin: string, confirmAssistantUpdate = false) {
  if (busyOrigin.value || props.disabledReason) return
  if (!confirmAssistantUpdate) {
    pendingConfirmOrigin.value = null
    pendingConfirmMessage.value = ''
  }
  busyOrigin.value = origin
  errorText.value = ''
  successText.value = ''
  try {
    const res = await allowRoundBlockedOrigin(props.conversationId, props.jobId, {
      origin,
      confirmAssistantUpdate,
    })
    pendingConfirmOrigin.value = null
    pendingConfirmMessage.value = ''
    localApplied.value = {
      ...localApplied.value,
      [origin]: { scope: res.scope, dispatchError: res.dispatchError },
    }
    if (res.dispatchError) {
      errorText.value = `已写入白名单（${origin}），但自动开启新轮次失败：${res.dispatchError}；可稍后手动重发。`
    } else {
      successText.value = res.scope === 'assistant_and_session'
        ? `已将 ${origin} 加入助手「${res.assistantName}」与本会话白名单并开启新轮次。`
        : `已将 ${origin} 恢复至本会话白名单并开启新轮次。`
    }
    emit('updated', res)
  } catch (cause) {
    const msg = errorMessage(cause)
    const isConfirmRequired =
      (cause instanceof ApiError && cause.context.code === 'CONFIRMATION_REQUIRED') ||
      msg.includes('尚未列入助手')
    if (!confirmAssistantUpdate && isConfirmRequired) {
      pendingConfirmOrigin.value = origin
      pendingConfirmMessage.value = msg
    } else {
      pendingConfirmOrigin.value = null
      pendingConfirmMessage.value = ''
      errorText.value = msg
    }
  } finally {
    busyOrigin.value = null
  }
}
</script>

<template>
  <section
    v-if="origins.length"
    class="rounded-md border border-amber-500/35 bg-amber-500/5 p-3 space-y-2 text-xs"
    aria-label="缺失业务 Origin 原生受控补配区"
  >
    <div class="flex items-center gap-1.5 font-medium text-foreground">
      <ShieldPlus :size="14" aria-hidden="true" />
      <span>工作台受控白名单补配（不轮中扩权，确认后开启新轮次）</span>
    </div>
    <p class="text-muted-foreground m-0">
      本轮访问被 Origin 白名单拦截；如需放行以下精确站点（不自动泛化端口），可一键写入配置并以新轮次重试（绝不覆盖输入框原草稿）：
    </p>
    <p v-if="disabledReason" class="text-muted-foreground m-0" role="status">{{ disabledReason }}</p>
    <div class="space-y-1.5">
      <div
        v-for="origin in origins"
        :key="origin"
        class="flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 bg-background/80 px-2.5 py-1.5"
      >
        <code class="break-all">{{ origin }}</code>
        <span v-if="appliedInfo(origin)" class="text-muted-foreground">
          {{ appliedInfo(origin)?.dispatchError ? '已写入白名单（待手动重发）' : '已写入白名单并开启新轮次' }}
        </span>
        <Button
          v-else
          type="button"
          size="sm"
          variant="outline"
          :disabled="Boolean(busyOrigin) || Boolean(disabledReason)"
          :title="disabledReason || undefined"
          @click="submitOrigin(origin, false)"
        >
          {{ actionButtonLabel(origin) }}
        </Button>
      </div>
    </div>

    <div
      v-if="pendingConfirmOrigin"
      class="rounded-md border border-amber-500/45 bg-amber-500/10 p-2.5 space-y-2"
      role="alert"
    >
      <p class="m-0 text-foreground">
        {{ pendingConfirmMessage || `Origin ${pendingConfirmOrigin} 尚未列入助手「${assistantName}」的白名单上限，确认后将同步扩大助手与本会话白名单并开启新轮次。` }}
      </p>
      <div class="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          :disabled="Boolean(busyOrigin)"
          @click="pendingConfirmOrigin = null; pendingConfirmMessage = ''"
        >
          取消
        </Button>
        <Button
          type="button"
          size="sm"
          :disabled="Boolean(busyOrigin)"
          @click="submitOrigin(pendingConfirmOrigin, true)"
        >
          确认加入助手（{{ assistantName }}）与本会话并开启新轮次
        </Button>
      </div>
    </div>

    <p v-if="successText" class="text-emerald-700 dark:text-emerald-400 m-0" role="status">{{ successText }}</p>
    <p v-if="errorText" class="bot-notice m-0" role="alert">{{ errorText }}</p>
  </section>
</template>

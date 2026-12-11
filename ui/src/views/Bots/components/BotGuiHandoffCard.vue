<script setup lang="ts">
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { ExternalLink, ShieldAlert } from '@lucide/vue'
import AuthenticatedMediaImage from '@/components/AuthenticatedMediaImage.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { isDesktopEmbeddedBrowserAvailable, isEmbeddedBrowserCarrier } from '@/services/desktop-browser'
import type { BotGuiApproval } from '@/services/workbench-bots'
import {
  focusRoundGuiBrowser,
  guiHandoffCategoryLabels,
  guiMediaAssetUrl,
} from '@/services/workbench-cua'

const props = defineProps<{
  conversationId: string
  jobId: string
  approval: BotGuiApproval
  terminal: boolean
  archived: boolean
  busy: boolean
  stalled?: boolean
  stopPending?: boolean
  errorText?: string
}>()

const emit = defineEmits<{
  decide: [choice: 'allow' | 'deny']
  openEmbeddedBrowser: []
}>()

const nowMs = shallowRef(Date.now())
let timer: ReturnType<typeof setInterval> | undefined

const isActiveWait = computed(() =>
  !props.terminal &&
  (props.approval.status === 'pending' || props.approval.status === 'checking'),
)

function stopTimer() {
  if (timer) {
    clearInterval(timer)
    timer = undefined
  }
}

watch(
  () => isActiveWait.value && Boolean(props.approval.expiresAt),
  (shouldRun) => {
    stopTimer()
    if (shouldRun) {
      nowMs.value = Date.now()
      timer = setInterval(() => {
        nowMs.value = Date.now()
      }, 1000)
    }
  },
  { immediate: true },
)

onBeforeUnmount(stopTimer)

const focusBusy = shallowRef(false)
const focusNotice = shallowRef('')

const categoryLabel = computed(() =>
  props.approval.handoffCategory
    ? (guiHandoffCategoryLabels[props.approval.handoffCategory] ?? '登录认证')
    : '登录认证',
)

const statusLabel = computed(() => {
  switch (props.approval.status) {
    case 'pending': return props.terminal ? '已失效' : '等待人工接管'
    case 'checking': return props.terminal ? '已失效' : '复检中'
    case 'approved': return '已接管完成（继续执行）'
    case 'denied': return '已放弃接管（转替代方案）'
    case 'timed_out': return '接管超时（已释放）'
    case 'invalidated': return '已失效（零执行）'
    default: return ''
  }
})

const countdownLabel = computed(() => {
  if (!isActiveWait.value || !props.approval.expiresAt) return ''
  const end = Date.parse(props.approval.expiresAt)
  if (!Number.isFinite(end)) return ''
  const remainSec = Math.ceil((end - nowMs.value) / 1000)
  if (remainSec <= 0) return '已到期，正在释放…'
  const mm = String(Math.floor(remainSec / 60)).padStart(2, '0')
  const ss = String(remainSec % 60).padStart(2, '0')
  return `剩余 ${mm}:${ss}`
})

// Never fall back to raw external origin recheckNotice under DSH views (FR-02.3 / AC-02)
const recheckHint = computed(() => {
  if (dshWorkbenchView.value) {
    if (props.approval.recheckNoticeRedacted) return props.approval.recheckNoticeRedacted
    if (props.approval.recheckNotice) return '当前页面仍停留在非白名单外部页面，等待本机完成跳转后继续。'
    return ''
  }
  return props.approval.recheckNotice || ''
})

const thumbnailUrl = computed(() => {
  if (dshReadOnlyView.value || !props.approval.thumbnailMediaFile) return ''
  return guiMediaAssetUrl(props.conversationId, props.jobId, props.approval.thumbnailMediaFile)
})

const actionsDisabled = computed(() =>
  props.busy ||
  props.approval.status === 'checking' ||
  Boolean(props.stopPending) ||
  Boolean(props.stalled),
)

const isEmbeddedDesktopHandoff = computed(() =>
  isDesktopEmbeddedBrowserAvailable() && isEmbeddedBrowserCarrier(props.approval.executionCarrier),
)

async function handleFocusBrowser() {
  if (dshWorkbenchView.value || props.stalled || props.archived || props.terminal || focusBusy.value) return
  if (isEmbeddedDesktopHandoff.value) {
    emit('openEmbeddedBrowser')
    return
  }
  focusBusy.value = true
  focusNotice.value = ''
  try {
    const res = await focusRoundGuiBrowser(props.conversationId, props.jobId)
    focusNotice.value = res.message
  } catch (cause) {
    focusNotice.value = errorMessage(cause)
  } finally {
    focusBusy.value = false
  }
}
</script>

<template>
  <section
    class="bot-preference-card space-y-2.5"
    aria-label="人工浏览器接管"
    :data-bot-question="approval.id"
    tabindex="-1"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <h4 class="text-sm font-semibold m-0">人工浏览器接管</h4>
        <Badge variant="outline" class="text-[11px]">{{ categoryLabel }}</Badge>
        <Badge v-if="countdownLabel" variant="secondary" class="text-[11px] tabular-nums">{{ countdownLabel }}</Badge>
      </div>
      <span class="text-xs text-muted-foreground" role="status">{{ statusLabel }}</span>
    </div>

    <div class="rounded-md border border-border/80 bg-muted/30 p-2.5 space-y-1.5 text-xs">
      <div class="font-medium text-foreground">工作台核验客观事实</div>
      <dl class="bot-scope-facts text-xs m-0">
        <dt>浏览器模式</dt>
        <dd>{{ approval.persistenceLabel || '受控浏览器' }}</dd>
        <template v-if="approval.sanitizedUrl || approval.targetUrl">
          <dt>触发前页面</dt>
          <dd class="break-all"><code>{{ approval.sanitizedUrl || approval.targetUrl }}</code></dd>
        </template>
      </dl>
      <div v-if="thumbnailUrl" class="pt-1 max-w-[260px]">
        <AuthenticatedMediaImage
          :url="thumbnailUrl"
          alt="触发接管前的业务入口画面（仅本机回显）"
          compact
        />
      </div>
      <p v-if="approval.recordingSealedNote" class="text-[11px] text-muted-foreground m-0">
        {{ approval.recordingSealedNote }}
      </p>
      <p class="flex items-start gap-1.5 text-[11px] text-muted-foreground m-0">
        <ShieldAlert :size="13" class="shrink-0 mt-0.5" aria-hidden="true" />
        <span>接管期间 Agent 已完全暂停且活跃录屏已停止封口，不会读取密码或截屏；请核对浏览器真实地址栏后再登录。</span>
      </p>
    </div>

    <div class="rounded-md border border-border/60 bg-background/60 p-2.5 space-y-1 text-xs">
      <div class="text-[11px] font-medium text-muted-foreground">助手接管说明（纯文本隔离）</div>
      <p class="text-sm text-foreground m-0 whitespace-pre-wrap break-words">{{ approval.reason || approval.summary }}</p>
      <p v-if="approval.userActionHint" class="text-xs text-muted-foreground m-0 whitespace-pre-wrap break-words">
        操作提示：{{ approval.userActionHint }}
      </p>
    </div>

    <p v-if="recheckHint" class="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300 m-0" role="alert">
      {{ recheckHint }}
    </p>
    <p v-if="focusNotice" class="text-xs text-muted-foreground m-0" role="status">{{ focusNotice }}</p>
    <p v-if="errorText" class="bot-notice" role="alert">{{ errorText }}</p>
    <p v-else-if="approval.message" class="bot-notice" role="status">{{ approval.message }}</p>

    <p v-if="isActiveWait && stalled" class="text-xs text-muted-foreground m-0" role="status">
      服务处于停滞态（stalled），暂不可继续接管操作，仅可使用轮次停止按钮回收浏览器与租约。
    </p>
    <p v-else-if="isActiveWait && dshWorkbenchView" class="text-xs text-muted-foreground m-0" role="status">
      人工浏览器接管仅支持本机桌面（owner）或本机浏览器（local）操作，请返回本机工作台完成登录并继续。
    </p>
    <div v-else-if="isActiveWait && !archived" class="flex flex-wrap justify-end gap-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        :disabled="actionsDisabled"
        @click="emit('decide', 'deny')"
      >
        暂不登录，结束本轮并给替代方案
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        :disabled="focusBusy || actionsDisabled"
        @click="handleFocusBrowser"
      >
        <ExternalLink :size="13" aria-hidden="true" />
        <span>{{ focusBusy ? '正在置顶…' : (isEmbeddedDesktopHandoff ? '在内置浏览器完成登录' : '前往浏览器完成登录') }}</span>
      </Button>
      <Button
        type="button"
        size="sm"
        :disabled="actionsDisabled"
        @click="emit('decide', 'allow')"
      >
        {{ approval.status === 'checking' ? '复检中…' : '我已完成，继续执行' }}
      </Button>
    </div>
  </section>
</template>

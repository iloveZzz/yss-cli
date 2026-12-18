<script setup lang="ts">
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { computed, defineAsyncComponent, nextTick, provide, shallowRef, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Card } from '@/components/ui/card'
import { Empty, EmptyDescription } from '@/components/ui/empty'
import { useDialogSnapshot } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import JobDisclosure from './JobDisclosure.vue'
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport
} from '@/components/ui/message-scroller'
import { dshReadOnlyView } from '@/services/workbench'
import type { ConversationPage, JobActivity } from '@/services/workbench-platform'
import { getJobCanvases, type BotCanvasSnapshot } from '@/services/workbench-bots'
import {
  assistantVisualHostKey,
  ConversationMessage,
  ConversationProcessGroup,
  ConversationReasoning,
  ConversationTool,
  GrokProgress,
  loadBotCanvasPane,
  loadBotDiagramViewerPane,
  partitionConversationEntries,
  type CanvasOpenRequest,
  type DiagramInspectTarget,
} from '@/features/assistant-conversation'
import ConversationQuestion from './ConversationQuestion.vue'

const BotCanvasPane = defineAsyncComponent(loadBotCanvasPane)
const BotDiagramViewerPane = defineAsyncComponent(loadBotDiagramViewerPane)

const props = defineProps<{
  jobId: string
  conversationId?: string
  page?: ConversationPage
  items: JobActivity[]
  terminal: boolean
  readOnly?: boolean
  status: string
  assistantLabel: string
  error: string
  hasOlder: boolean
  loadingHistory: boolean
  historyError: string
  busy: boolean
  answeringRequest?: string
  submit: (requestId: string, value: unknown) => Promise<string | void>
}>()
const emit = defineEmits<{ retry: []; older: [] }>()
const router = useRouter()
const section = useTemplateRef<HTMLElement>('section')
const grokMessage = computed(() => props.page?.host === 'grok' ? props.items.findLast(row => row.kind === 'message')?.id : undefined)
const partitionedItems = computed(() =>
  partitionConversationEntries(props.items, row => ({
    key: String(row.id),
    processRow: row.question ? undefined : row,
    settlesProcess: row.kind === 'message',
  })),
)

const roundCanvases = shallowRef<BotCanvasSnapshot[]>([])
const sourceConversationId = shallowRef<string | null>(null)
const drawerMode = shallowRef<'canvas' | 'diagram'>()
const { displayed: shownDrawer, release: releaseDrawer } = useDialogSnapshot(() => drawerMode.value)
const activeCanvasLogicalId = shallowRef('')
const activeCanvasVersion = shallowRef<number | null>(null)
const liveOverlayCanvas = shallowRef<BotCanvasSnapshot | null>(null)
const activeDiagram = shallowRef<DiagramInspectTarget | null>(null)
let drawerTriggerEl: HTMLElement | null = null

const mergedRoundCanvases = computed<BotCanvasSnapshot[]>(() => {
  if (!liveOverlayCanvas.value) return roundCanvases.value
  const exists = roundCanvases.value.some(c => c.roundId === liveOverlayCanvas.value!.roundId && c.indexInRound === liveOverlayCanvas.value!.indexInRound)
  return exists ? roundCanvases.value : [...roundCanvases.value, liveOverlayCanvas.value]
})

const latestVersionByLogical = computed<Record<string, number>>(() => {
  const map: Record<string, number> = {}
  for (const snap of mergedRoundCanvases.value) {
    if (snap.status === 'ready' && snap.version !== null) {
      map[snap.logicalId] = Math.max(map[snap.logicalId] ?? 0, snap.version)
    }
  }
  return map
})

watch([() => props.jobId, () => props.terminal], ([id], _prev, onCleanup) => {
  if (!id) {
    roundCanvases.value = []
    sourceConversationId.value = null
    return
  }
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  void getJobCanvases(id, controller.signal)
    .then((res) => {
      if (controller.signal.aborted) return
      roundCanvases.value = res.items
      sourceConversationId.value = res.conversationId
    })
    .catch(() => {
      // Non-Bot jobs or unavailable canvases simply stay empty.
    })
}, { immediate: true })

function openJobCanvas(request: CanvasOpenRequest) {
  if (request.liveSnapshot) liveOverlayCanvas.value = request.liveSnapshot
  activeCanvasLogicalId.value = request.logicalId
  activeCanvasVersion.value = request.version ?? null
  drawerTriggerEl = request.triggerEl ?? null
  drawerMode.value = 'canvas'
}

function openJobDiagram(target: DiagramInspectTarget) {
  activeDiagram.value = target
  drawerTriggerEl = target.triggerEl ?? null
  drawerMode.value = 'diagram'
}

function closeDrawer() {
  drawerMode.value = undefined
}

function returnDrawerFocus(event: Event) {
  event.preventDefault()
  if (drawerMode.value) return
  releaseDrawer()
  activeDiagram.value = null
  const trigger = drawerTriggerEl
  drawerTriggerEl = null
  if (trigger?.isConnected) trigger.focus({ preventScroll: true })
}

function openSourceConversation() {
  if (!sourceConversationId.value) return
  drawerTriggerEl = null
  closeDrawer()
  void router.push({
    name: 'workbench-bots',
    query: { conversation: sourceConversationId.value, round: props.jobId },
  })
}

provide(assistantVisualHostKey, {
  openCanvas: openJobCanvas,
  openDiagram: openJobDiagram,
})

watch(() => props.hasOlder, async (hasOlder) => {
  if (hasOlder || document.activeElement !== section.value?.querySelector('[data-load-older]')) return
  await nextTick()
  section.value?.querySelector<HTMLElement>('[data-conversation-viewport]')?.focus({ preventScroll: true })
})

async function focusQuestion(id: number) {
  await nextTick()
  const card = section.value?.querySelector<HTMLElement>(`#pi-question-${id}`)
  card?.focus({ preventScroll: true })
  card?.scrollIntoView({ block: 'nearest' })
}

defineExpose({ focusQuestion })
</script>

<template>
  <section ref="section" class="job-conversation-section" aria-label="本轮会话">
    <Card class="job-conversation gap-0 shadow-none">
      <div class="conversation-toolbar">
        <div>
          <span class="muted" role="status">{{ status }}</span>
          <p v-if="page && !page.prompt" class="muted">本轮未留存原始要求</p>
        </div>
        <Button
          v-if="hasOlder"
          data-load-older
          variant="outline"
          type="button"
          :aria-disabled="loadingHistory"
          @click="!loadingHistory && emit('older')"
        >
          <LoadingIndicator :active="loadingHistory" />
          {{ loadingHistory ? '正在读取…' : '加载更早记录' }}
        </Button>
      </div>
      <JobDisclosure v-if="page?.prompt && hasOlder" class="conversation-requirement">
        <template #label>本轮要求</template>
        <div class="original-prompt">
          <ConversationMessage :text="page.prompt" user />
        </div>
      </JobDisclosure>
      <Alert v-if="error || historyError" class="notice warning">
        <AlertDescription class="text-current">
          <p>{{ error || historyError }}</p>
          <Button v-if="error" type="button" variant="ghost" @click="emit('retry')">重新连接</Button>
        </AlertDescription>
      </Alert>
      <MessageScrollerProvider v-if="page" auto-scroll default-scroll-position="end" :scroll-edge-threshold="20">
        <MessageScroller class="conversation-scroller">
          <MessageScrollerViewport
            data-conversation-viewport
            :preserve-scroll-on-prepend="true"
            aria-label="会话记录"
            role="region"
            tabindex="0"
          >
            <MessageScrollerContent class="conversation-scroll-content">
              <MessageScrollerItem v-if="page.prompt && !hasOlder" key="prompt" message-id="prompt" class="conversation-entry">
                <ConversationMessage :text="page.prompt" user />
              </MessageScrollerItem>
              <MessageScrollerItem v-for="part in partitionedItems" :key="part.key" :message-id="part.key" class="conversation-entry">
                <ConversationProcessGroup
                  v-if="part.kind === 'process-group'"
                  :job-id="jobId"
                  :rows="part.rows"
                  :terminal="terminal"
                  :settled-by-following-content="part.settledByFollowingContent"
                />
                <ConversationMessage
                  v-else-if="part.entry.kind === 'message' || part.entry.kind === 'user'"
                  :row="part.entry"
                  :job-id="jobId"
                  :conversation-id="conversationId"
                  :read-only-dsh="dshReadOnlyView"
                  :assistant-label="assistantLabel"
                  assistant-ui
                  allow-canvas
                  :round-canvases="mergedRoundCanvases"
                  :latest-version-by-logical="latestVersionByLogical"
                  :round-prompt="page.prompt"
                  :citation-streaming="part.entry.kind === 'message' && !part.entry.status"
                  :streaming="part.entry.kind === 'message' && !part.entry.status && !terminal && (page.host !== 'grok' || part.entry.id === grokMessage)"
                />
                <ConversationQuestion
                  v-else-if="part.entry.question"
                  :row="part.entry"
                  :question="part.entry.question"
                  :terminal="terminal || !!readOnly"
                  :busy="busy"
                  :submitting="answeringRequest === part.entry.question.requestId"
                  :submit="submit"
                />
                <ConversationReasoning
                  v-else-if="part.entry.kind === 'reasoning'"
                  :row="part.entry"
                  :terminal="terminal"
                />
                <ConversationTool
                  v-else-if="part.entry.kind === 'tool' || part.entry.kind === 'command' || part.entry.kind === 'files'"
                  :job-id="jobId"
                  :row="part.entry"
                  :terminal="terminal"
                />
                <GrokProgress v-else-if="part.entry.kind === 'progress'" :row="part.entry" :terminal="terminal" />
                <Alert v-else-if="part.entry.kind === 'error'" variant="destructive" role="note" class="notice error preserve-lines">
                  <AlertDescription class="text-current">{{ part.entry.text }}</AlertDescription>
                </Alert>
              </MessageScrollerItem>
              <Empty v-if="!items.length" class="p-3">
                <EmptyDescription>{{ terminal ? '本轮暂无其他会话记录' : `等待 ${assistantLabel} 开始答复…` }}</EmptyDescription>
              </Empty>
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <MessageScrollerButton size="sm" variant="outline" behavior="auto" class="conversation-latest">
            回到最新
          </MessageScrollerButton>
        </MessageScroller>
      </MessageScrollerProvider>
      <LoadingSkeleton
        v-else-if="!error && !historyError"
        class="conversation-loading"
        variant="text"
        :rows="4"
        label="正在读取本轮会话"
      />
    </Card>
    <Sheet :open="!!drawerMode" @update:open="!$event && closeDrawer()">
      <SheetContent :show-close-button="false" class="inset-0 h-full w-full max-w-none gap-0 border-0 sm:max-w-none"
        @close-auto-focus="returnDrawerFocus">
        <SheetTitle class="sr-only">{{ shownDrawer === 'canvas' ? '单轮画布只读预览' : '图表与图解大图检视' }}</SheetTitle>
        <SheetDescription class="sr-only">查看本轮执行中的画布或图表</SheetDescription>
        <BotCanvasPane
          v-if="shownDrawer === 'canvas'"
          :conversation-id="sourceConversationId ?? jobId"
          :snapshots="mergedRoundCanvases"
          :active-logical-id="activeCanvasLogicalId"
          :active-version="activeCanvasVersion"
          :can-fill-draft="false"
          read-only-reason="单轮执行回看页仅供只读查看；点击「打开原会话」可返回 Bot 会话查看跨轮多版本与差异。"
          :fullscreen="false"
          drawer-mode
          :source-conversation-link="sourceConversationId ? { path: `/bots?conversation=${encodeURIComponent(sourceConversationId)}&round=${encodeURIComponent(jobId)}`, label: '打开原会话' } : null"
          @select-canvas="(logicalId, ver) => { activeCanvasLogicalId = logicalId; activeCanvasVersion = ver }"
          @open-source-conversation="openSourceConversation"
          @close="closeDrawer"
        />
        <BotDiagramViewerPane
          v-else-if="shownDrawer === 'diagram' && activeDiagram"
          :target="activeDiagram"
          :fullscreen="false"
          drawer-mode
          return-label="关闭"
          @close="closeDrawer"
        />
      </SheetContent>
    </Sheet>
  </section>
</template>

<style scoped>
.job-conversation-section {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-block-size: 0;
  margin-bottom: 0;
}
.job-conversation {
  display: flex;
  flex-direction: column;
  flex: 1 1 0%;
  min-block-size: 0;
  padding: 0;
  overflow: hidden;
}
.conversation-toolbar {
  flex: none;
  min-height: 48px;
  padding: 6px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.conversation-toolbar button[aria-disabled='true'] {
  opacity: 0.65;
}
.conversation-requirement {
  flex: none;
  padding: 0 16px;
  border-bottom: 1px solid var(--yss-colors-border);
}
.original-prompt {
  max-height: min(32vh, 20rem);
  overflow-y: auto;
  padding-block: 4px 12px;
}
.job-conversation > .notice {
  flex: none;
  margin: 12px 16px 0;
}
.conversation-scroller {
  flex: 1 1 auto;
  min-height: 240px;
  height: auto;
}
.conversation-scroll-content {
  max-width: 1024px;
  margin: 0 auto;
  padding: 16px 20px 52px;
  gap: 14px;
}
.conversation-entry {
  content-visibility: visible;
}
.conversation-loading {
  min-height: clamp(250px, 52vh, 650px);
  padding: 16px;
}
.conversation-latest {
  box-shadow: 0 2px 6px #171a2015;
}
@media (width < 720px) {
  .conversation-scroll-content {
    padding-inline: 12px;
  }
}
</style>

<script setup lang="ts">
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Card } from '@/components/ui/card'
import { Empty, EmptyDescription } from '@/components/ui/empty'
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
import type { ConversationPage, JobActivity } from '@/services/workbench-platform'
import ConversationMessage from './ConversationMessage.vue'
import ConversationQuestion from './ConversationQuestion.vue'
import ConversationReasoning from './ConversationReasoning.vue'
import ConversationTool from './ConversationTool.vue'
import GrokProgress from './GrokProgress.vue'

const props = defineProps<{
  jobId: string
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
const section = useTemplateRef<HTMLElement>('section')
const grokMessage = computed(() => props.page?.host === 'grok' ? props.items.findLast(row => row.kind === 'message')?.id : undefined)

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
              <MessageScrollerItem v-for="row in items" :key="row.id" :message-id="String(row.id)" class="conversation-entry">
                <ConversationMessage
                  v-if="row.kind === 'message' || row.kind === 'user'"
                  :row="row"
                  :job-id="jobId"
                  :assistant-label="assistantLabel"
                  assistant-ui
                  :round-prompt="page.prompt"
                  :citation-streaming="row.kind === 'message' && !row.status"
                  :streaming="row.kind === 'message' && !row.status && !terminal && (page.host !== 'grok' || row.id === grokMessage)"
                />
                <ConversationQuestion
                  v-else-if="row.question"
                  :row="row"
                  :question="row.question"
                  :terminal="terminal || !!readOnly"
                  :busy="busy"
                  :submitting="answeringRequest === row.question.requestId"
                  :submit="submit"
                />
                <ConversationReasoning
                  v-else-if="row.kind === 'reasoning'"
                  :row="row"
                  :terminal="terminal"
                />
                <ConversationTool
                  v-else-if="row.kind === 'tool' || row.kind === 'command' || row.kind === 'files'"
                  :job-id="jobId"
                  :row="row"
                  :terminal="terminal"
                />
                <GrokProgress v-else-if="row.kind === 'progress'" :row="row" :terminal="terminal" />
                <Alert v-else-if="row.kind === 'error'" variant="destructive" role="note" class="notice error preserve-lines">
                  <AlertDescription class="text-current">{{ row.text }}</AlertDescription>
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

<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { getAgentSpecView } from '@/services/workbench-agent'
import { errorMessage, contentStatuses, healthLabels, type SpecView } from '@/services/workbench'
import { SourcePreview } from '@/features/document-viewer'
import { ResourceViewer } from '@/features/document-viewer'
import { currentQuestionResponse, questionHistory, questionStateLabel, responseText, responseUse } from '@/services/workbench-content'
import { QuestionHistory } from '@/features/document-viewer'
const props = defineProps<{ runId: string; specId: string; running: boolean; jobId?: string; direct?: boolean }>()
const view = shallowRef<SpecView>()
const error = shallowRef('')
const loading = shallowRef(false)
const refreshing = shallowRef(false)
const resource = shallowRef<{ path: string; fragment: string } | null>(null)
const version = computed(
  () => `${view.value?.sourceModifiedAt}:${view.value?.content.artifactDigest}`
)
const questions = computed(() => (view.value?.content.questions ?? []).map((item) => ({
  item, response: currentQuestionResponse(item), history: questionHistory(item)
})))
let generation = 0
onBeforeUnmount(() => {
  generation++
})
async function refresh(explicit = false) {
  if (explicit) refreshing.value = true
  if (loading.value) return
  const own = ++generation
  loading.value = true
  try {
    const result = await getAgentSpecView(props.runId, props.specId, props.jobId)
    if (own === generation) {
      view.value = result
      error.value = ''
    }
  } catch (cause) {
    if (own === generation) error.value = errorMessage(cause)
  } finally {
    if (own === generation) {
      loading.value = false
      refreshing.value = false
    }
  }
}
watch(() => [props.runId, props.specId, props.jobId, props.running], () => {
  generation++
  view.value = undefined
  resource.value = null
  error.value = ''
  loading.value = false
  refreshing.value = false
  void refresh()
}, { immediate: true })
useRealtimeTopic(
  () => {
    if (!props.running) return null
    return props.jobId && /^[0-9a-f]{32}$/.test(props.jobId)
      ? [`job:${props.jobId}`, `spec:${props.specId}`]
      : ['queue', `spec:${props.specId}`]
  },
  () => {
    if (props.running && !loading.value && !document.hidden) void refresh()
  },
)
function navigate(path: string, fragment = '') {
  resource.value = { path, fragment }
}
function safeWeb(value: string) {
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
  } catch {
    return false
  }
}
</script>
<template>
  <section class="platform-section">
    <div class="section-heading">
      <h2>{{ direct ? '本轮材料与产物' : '隔离工作区产物' }}</h2>
      <Button type="button" variant="outline" :aria-disabled="refreshing" @click="!refreshing && refresh(true)">
        <LoadingIndicator :active="refreshing && !!view" />
        {{ refreshing ? '正在读取…' : '重新读取' }}
      </Button>
    </div>
    <Alert v-if="error" class="notice warning">
      <AlertDescription class="text-current">{{ error }}</AlertDescription>
    </Alert>
    <p v-if="direct && running" class="muted">当前显示原工程材料，轮次结束后可查看快照。</p>
    <LoadingSkeleton v-if="loading && !view" variant="detail" label="正在读取本次产物" />
    <template v-if="view">
      <div class="artifact-status">
        <Badge variant="secondary">{{ contentStatuses[view.content.status] }}</Badge>
        <span class="muted">{{ view.content.scope }}</span>
      </div>
      <ul v-if="view.resources.length" class="inline-actions resource-shortcuts" aria-label="关联材料">
        <li v-for="(item, index) in view.resources" :key="index">
          <Button v-if="item.record.targetType === 'web' && safeWeb(item.record.target)" variant="outline" class="artifact-link" as-child>
            <a :href="item.record.target" target="_blank" rel="noopener noreferrer">
              {{ item.record.label }} <span aria-hidden="true">↗</span>
            </a>
          </Button>
          <Button v-else type="button" variant="outline" class="artifact-link" @click="navigate(item.record.target)">
            {{ item.record.label }}
          </Button>
          <template v-if="direct">
            <code class="path-text">{{ item.record.target }}</code>
            <p class="muted">{{ healthLabels[item.health] }}<template v-if="item.message"> · {{ item.message }}</template></p>
            <p v-if="item.record.kind === 'prototype' && item.record.targetType === 'local' && item.health !== 'available'" class="muted">浏览器交互待验证。</p>
          </template>
        </li>
      </ul>
      <SourcePreview
        :run-id="runId"
        :job-id="jobId"
        :spec-id="specId"
        :source-path="view.record.sourcePath"
        :refresh-key="version"
        embedded
        @navigate="navigate"
      />
      <div v-if="view.content.questions.length" class="run-questions">
        <h3>本次运行的问题</h3>
        <Card
          v-for="{ item: question, response, history } in questions"
          :key="question.question.id"
          class="run-question gap-2 py-3 shadow-none"
        >
          <CardHeader class="px-4">
            <CardTitle class="text-sm leading-snug">{{ question.question.id }} · <MarkdownReading mode="summary" :source="question.question.title" /></CardTitle>
            <Badge variant="outline">{{ questionStateLabel(question) }}</Badge>
          </CardHeader>
          <CardContent class="grid gap-2 px-4">
            <div v-if="response">
              {{ responseUse(question, response) }} · {{ response.id }}
              <MarkdownReading :source="responseText(response)" />
            </div>
            <p v-if="question.question.resolution" class="preserve-lines">
              {{ question.state === 'resolved' || question.state === 'deferred' ? '已回写结论' : '来源中的既有记录，供复查' }} · <MarkdownReading mode="summary" :source="question.question.resolution" />
            </p>
            <QuestionHistory :entries="history" />
          </CardContent>
        </Card>
      </div>
      <ResourceViewer
        v-model="resource"
        :run-id="runId"
        :job-id="jobId"
        :spec-id="specId"
        :source-path="view.record.sourcePath"
        :refresh-key="version"
      />
    </template>
  </section>
</template>

<style scoped>
.section-heading button[aria-disabled='true'] {
  opacity: 0.65;
}
.artifact-status {
  display: flex;
  gap: 8px;
  align-items: baseline;
  flex-wrap: wrap;
  margin-bottom: 12px;
  overflow-wrap: anywhere;
}
.resource-shortcuts .path-text {
  display: block;
  overflow-wrap: anywhere;
}
.artifact-link {
  max-width: 100%;
  height: auto;
  white-space: normal;
  text-align: start;
  overflow-wrap: anywhere;
}
.run-questions {
  margin-top: 16px;
  display: grid;
  gap: 10px;
}
.run-question {
  overflow-wrap: anywhere;
}
</style>

<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { decidedCheck, proposalDecisions, recommendationText } from '@yss/protocol/contracts/bot-matter.js'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/services/workbench'
import type { ChannelMatter, MatterCommand } from '@/services/workbench-matters'
import { isClosedMatter } from '../schemas/channel-matter'

const props = defineProps<{
  item: ChannelMatter
  busy: boolean
  submit: (command: MatterCommand) => Promise<ChannelMatter>
}>()
const draft = computed(() => props.item.preparation)
const proposal = computed(() => draft.value?.proposal)
const document = computed(() => proposal.value?.document)
const decisions = computed(() => proposalDecisions(props.item))
const openQuestions = computed(() => document.value?.questions.filter(q => !decisions.value.some(d => d.checkId === q.checkId)))
const screenId = shallowRef('')
const screen = computed(() => document.value?.prototype?.find(s => s.id === screenId.value) ?? document.value?.prototype?.[0])
const sending = shallowRef(false)
const error = shallowRef('')
const ready = computed(() => {
  const m = props.item
  return !props.busy && !sending.value && !!proposal.value && !draft.value?.adopted &&
    m.plan?.confirmation === 'required' && m.plan.revision === proposal.value.revision && !isClosedMatter(m) &&
    m.status !== 'stopping' && !m.takenOver && !m.deferred && !m.writeHolds?.length && !m.hostUnavailable &&
    !m.rounds.some(r => !r.endedAt) && !m.tasks.some(t => !t.endedAt) &&
    m.rounds.some(r => r.jobId === proposal.value?.jobId && r.status === 'completed')
})
const independent = computed(() => {
  const d = document.value
  if (!d?.questions.length) return false
  const pending = new Set(d.questions.map(q => q.checkId))
  const held = new Set(d.acceptance.filter(ac => pending.has(ac.id)).flatMap(ac => ac.areas))
  return d.acceptance.some(ac => ac.areas.every(area => !held.has(area) && (d.dependsOn === 'parallel' || d.dependsOn === area)))
})
async function adopt(partial = false) {
  const p = proposal.value
  if (!ready.value || !p) return
  sending.value = true
  error.value = ''
  try {
    await props.submit({
      action: 'confirmRules', matterId: props.item.id, version: props.item.version, requestId: crypto.randomUUID(),
      revision: p.revision, proposalDigest: p.digest,
      ...(partial ? { pendingChecks: p.document.questions.map(q => q.checkId) } : {}),
    })
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    sending.value = false
  }
}
</script>
<template>
  <details v-if="draft && proposal && document" :key="proposal.digest" :open="!draft.adopted" class="mt-3 rounded-lg border p-3 text-sm">
    <summary class="cursor-pointer font-medium">
      {{ document.title }} · 第 {{ proposal.revision }} 版{{ draft.adopted ? ' · 已采用' : ' · 待核对' }}
    </summary>
    <div class="mt-3 space-y-3">
      <p v-for="decision in decisions" :key="decision.checkId" class="border-l-2 border-primary pl-3">
        <strong>{{ decision.checkId }} · 已确认</strong> {{ decision.outcome }}
      </p>
      <p class="whitespace-pre-line">{{ document.rules }}</p>
      <details v-if="screen" :open="!decisions.length" class="rounded-md bg-muted/60 p-3">
        <summary class="cursor-pointer text-xs font-medium text-muted-foreground">
          {{ decisions.length ? '原交互预览 · 以已确认的决定为准' : '交互预览' }}
        </summary>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted-foreground">点击按钮切换示意状态</span>
          <Button type="button" size="sm" variant="ghost" @click="screenId = ''">重新体验</Button>
        </div>
        <p class="whitespace-pre-line py-2" aria-live="polite">{{ screen.screen }}</p>
        <div class="flex flex-wrap gap-2">
          <Button v-for="(action, i) in screen.actions" :key="i" type="button" size="sm" variant="outline"
            class="h-auto max-w-full whitespace-normal" @click="screenId = action.to">{{ action.label }}</Button>
        </div>
        <p class="mt-2 whitespace-pre-line text-xs text-muted-foreground">{{ document.interaction }}</p>
      </details>
      <div>
        <h4 class="font-medium">验收标准</h4>
        <ul class="mt-1 space-y-1">
          <li v-for="check in document.acceptance" :key="check.id">
            <span class="text-xs text-muted-foreground">{{ check.id }}</span> {{ decidedCheck(item, check) }}
          </li>
        </ul>
      </div>
      <div v-for="q in openQuestions" :key="q.checkId" class="border-l-2 border-primary pl-3">
        <p>{{ q.checkId }} · {{ q.question }}</p>
        <p class="mt-1 text-muted-foreground">建议采用「{{ recommendationText(q.recommendation) }}」</p>
      </div>
      <details v-if="draft.replies.length" class="text-xs text-muted-foreground">
        <summary class="cursor-pointer">本版参考了 {{ draft.replies.length }} 条补充</summary>
        <p v-for="reply in draft.replies" :key="reply.requestId" class="mt-1 whitespace-pre-line">{{ reply.text }}</p>
      </details>
      <template v-if="!draft.adopted && !isClosedMatter(item)">
        <p class="text-xs text-muted-foreground">需要调整时，在原事项补充说明。采用本版只确认业务范围，写入和后台运行需另行授权。</p>
        <div class="flex flex-wrap gap-2">
          <Button size="sm" type="button" :disabled="!ready" @click="adopt()">{{ document.questions.length ? '采用本版及全部建议' : '采用本版' }}</Button>
          <Button v-if="independent" size="sm" variant="outline" type="button" :disabled="!ready" @click="adopt(true)">先采用无争议部分</Button>
        </div>
        <p v-if="error" class="text-destructive" role="alert">{{ error }}</p>
      </template>
      <p v-else-if="draft.adopted" class="text-xs text-muted-foreground">{{ draft.adopted.operator }} · {{ new Date(draft.adopted.at).toLocaleString('zh-CN') }} 采用</p>
    </div>
  </details>
</template>

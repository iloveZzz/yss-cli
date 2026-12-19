<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { Download } from '@lucide/vue'
import { isolatedProof } from '@yss/protocol/contracts/bot-channel-plan.js'
import { experienceItems } from '@yss/protocol/contracts/bot-matter-experience.js'
import { decidedCheck } from '@yss/protocol/contracts/bot-matter.js'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { trialPatch } from '../schemas/matter-trial'
import { errorMessage } from '@/services/workbench'
import { inspectIsolation, type ChannelMatter, type IsolationArtifacts, type MatterCommand } from '@/services/workbench-matters'

const props = defineProps<{
  item: ChannelMatter
  busy: boolean
  submit: (command: MatterCommand) => Promise<ChannelMatter>
}>()
const active = computed(() => isolatedProof(props.item) && !['completed','terminated','stopping'].includes(props.item.status))
const pending = computed(() => active.value ? experienceItems(props.item).filter(row => !row.observation) : [])
const selected = ref('')
const row = computed(() => pending.value.find(item => item.check.id === selected.value))
// The panel only needs the version labels. Fetch the actual bytes again
// at download time, after the service revalidates the exact proof and rights.
type TrialVersion = Pick<IsolationArtifacts['candidates'][number], 'id' | 'projectId' | 'baseline' | 'sourceKind'>
const material = shallowRef<TrialVersion[]>()
const note = ref('')
const working = ref(false)
const error = ref('')
const disabled = computed(() => props.busy || working.value || !!props.item.isolation?.suspended)
function reset() {
  material.value = undefined
  selected.value = note.value = error.value = ''
}
watch(() => [props.item.version, props.item.id] as const, (next, prev) => {
  if (next[0] !== prev[0] || next[1] !== prev[1]) reset()
})

onScopeDispose(reset)

async function readTrial(id: string) {
  const item = props.item
  const proof = row.value?.proof
  if (!proof) return
  const result = await inspectIsolation(item,'experience')
  if (id !== selected.value || item.id !== props.item.id || item.version !== props.item.version ||
      row.value?.proof?.id !== proof.id || props.busy || props.item.isolation?.suspended) return
  if (result.matterId !== item.id || result.spec.version !== item.specSource?.version ||
      !result.evidence.some(e => e.id === proof.id && e.combination?.digest === proof.combination?.digest))
    throw new Error('受测版本已变化，请刷新回执。')
  return result
}

async function openTrial(id: string) {
  if (disabled.value) return
  reset()
  selected.value = id
  if (props.item.isolation?.application) {
    material.value = []
    return
  }
  working.value = true
  try {
    const result = await readTrial(id)
    material.value = result?.candidates.map(({ id, projectId, baseline, sourceKind }) => ({ id, projectId, baseline, sourceKind }))
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    working.value = false
  }
}

async function download(candidate?: TrialVersion) {
  if (disabled.value || !material.value) return
  const id = selected.value
  working.value = true
  error.value = ''
  try {
    const result = await readTrial(id)
    if (!result) return
    const fresh = candidate && result.candidates.find(c => c.id === candidate.id && c.projectId === candidate.projectId)
    if (candidate && !fresh) throw new Error('受测工程已变化，请刷新回执。')
    const value = fresh ? trialPatch(fresh) : JSON.stringify(result,null,2)
    if (!value) {
      error.value = '此版本不适合生成文本补丁，请下载完整体验材料核对。'
      return
    }
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([value], { type: fresh ? 'text/x-diff' : 'application/json' }))
    link.download = 'YSS-体验-' + (fresh ? fresh.id.slice(0,10) + '.patch' : row.value?.proof?.combination?.digest.slice(0,10) + '.json')
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10000)
  } catch (cause) {
    if (id !== selected.value) return
    material.value = undefined
    error.value = errorMessage(cause)
  } finally { working.value = false }
}

async function respond(outcome: 'issue' | 'passed') {
  const proof = row.value?.proof
  if (disabled.value || !proof || !material.value || !note.value.trim()) return
  working.value = true
  error.value = ''
  try {
    await props.submit({ action: 'observe', requestId: crypto.randomUUID(), matterId: props.item.id,
      version: props.item.version, checkId: proof.checkId, evidenceId: proof.id, outcome, note: note.value.trim() })
    reset()
  } catch (cause) {
    error.value = errorMessage(cause)
  } finally {
    working.value = false
  }
}
</script>

<template>
  <section v-if="pending.length || item.observations?.length" class="mt-3 space-y-2 border-t pt-3 text-xs" aria-label="体验验收">
    <div v-for="entry in pending" :key="entry.check.id" class="space-y-2">
      <p class="leading-5">{{ entry.check.id }} · {{ decidedCheck(item, entry.check) }}</p>
      <p v-if="entry.who === 'named'" class="text-muted-foreground">待指定人员的可核验体验记录，不能代签。</p>
      <Button v-else-if="entry.check.id !== selected || !material" type="button" size="sm" variant="outline"
        :disabled="disabled" @click="openTrial(entry.check.id)">{{ item.isolation?.application ? '填写体验结果' : '查看体验材料' }}</Button>
      <div v-else class="space-y-2 rounded-md bg-muted/60 p-3">
        <p class="font-medium">受测组合 {{ entry.proof?.combination?.digest.slice(0,10) }} · {{ entry.proof?.environment }}</p>
        <div v-for="candidate in material" :key="candidate.id" class="flex flex-wrap items-center gap-2">
          <span>{{ candidate.projectId }} · 基线 <code :title="candidate.baseline">{{ candidate.baseline.slice(0,10) }}</code> · 受测版本 {{ candidate.id.slice(0,10) }}</span>
          <span v-if="candidate.sourceKind === 'baseline'">沿用原版</span>
          <Button v-else type="button" size="sm" variant="link" :disabled="disabled" @click="download(candidate)">下载体验补丁</Button>
        </div>
        <p class="whitespace-pre-wrap">实测步骤　{{ entry.proof?.steps }}</p>
        <p class="whitespace-pre-wrap">自动结果　{{ entry.proof?.actual }}</p>
        <p v-if="item.isolation?.application" class="text-muted-foreground">请先运行受测版，按步骤实际操作后填写。打开应用不会自动签收。</p>
        <template v-else>
          <Button type="button" size="sm" variant="outline" :disabled="disabled" @click="download()"><Download />下载体验材料</Button>
          <p class="text-muted-foreground">本版没有可启动的应用原件。可在对应基线的隔离副本应用体验补丁，沿用原版的工程无需补丁。</p>
        </template>
        <Textarea v-model="note" aria-label="本人实际体验" :maxlength="2048" :rows="2" :disabled="disabled"
          placeholder="填写你实际观察到的结果，或说明问题和复现步骤" />
        <div class="flex flex-wrap gap-2">
          <Button type="button" size="sm" :disabled="disabled || !note.trim()" @click="respond('passed')">本人体验通过</Button>
          <Button type="button" size="sm" variant="outline" :disabled="disabled || !note.trim()" @click="respond('issue')">反馈问题</Button>
          <Button type="button" size="sm" variant="ghost" :disabled="working" @click="reset">取消</Button>
        </div>
      </div>
    </div>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <details v-if="item.observations?.length">
      <summary class="cursor-pointer text-muted-foreground">体验记录 · {{ item.observations.length }}</summary>
      <div v-for="record in item.observations" :key="record.evidenceId" class="mt-2 leading-5">
        <p>{{ record.checkId }} · {{ record.combination.slice(0,10) }} · {{ record.operator }} · {{ new Date(record.at).toLocaleString('zh-CN') }}</p>
        <p class="whitespace-pre-wrap">{{ record.outcome === 'passed' ? '通过' : '反馈问题' }} · {{ record.note }}</p>
      </div>
    </details>
  </section>
</template>

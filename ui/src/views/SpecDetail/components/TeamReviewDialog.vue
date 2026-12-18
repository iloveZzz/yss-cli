<script lang="ts">
export type ReviewRequest = { kind: 'hold' } | { kind: 'resolveHold'; holdId: string }
  | { kind: 'reverify' | 'accept' | 'return'; item: string }
</script>
<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, ref, watch } from 'vue'
import ModalDialog from '@/components/ModalDialog.vue'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import TeamEvidenceBasis from './TeamEvidenceBasis.vue'
import TeamChangeScope from './TeamChangeScope.vue'
import { canSignItem, evidenceBasis, type EvidenceBasis, type Evidence, type TeamDetail, type TeamRound } from '@/services/workbench-team'

const props = defineProps<{
  request: ReviewRequest; round: TeamRound; detail: TeamDetail; busy: boolean; error: string
  manage: boolean; report: boolean; decide: boolean; accept: boolean
}>()
const emit = defineEmits<{ close: []; submit: [payload: object] }>()
const dialogOpen = ref(true)
const action = props.request
const item = computed(() => 'item' in action ? props.round.progress.items.find(row => row.id === action.item) : undefined)
const hold = computed(() => action.kind === 'resolveHold' ? props.round.holds?.find(row => row.id === action.holdId) : undefined)
const title = { accept: '签收', return: '退回', hold: '记录待定变更', resolveHold: '维持原要求', reverify: '补核原候选凭证' }[action.kind]
const isDecision = action.kind === 'accept' || action.kind === 'return'
const permitted = computed(() => {
  if (action.kind === 'resolveHold' && hold.value?.declaration) return props.decide && props.round.active && !hold.value.resolution
  if (isDecision) return props.accept && !!item.value && canSignItem(props.detail, item.value)
  if (!props.manage) return false
  if (action.kind === 'reverify') return !props.round.active && props.report && item.value?.state === 'review'
  return props.round.active && (action.kind === 'hold' || (!!hold.value && !hold.value.resolution))
})
const basis = () => ({
  roundId: props.round.id, goalVersion: props.round.goal.version, revision: props.round.revision,
  itemVersion: item.value?.itemVersion,
})
const reviewed = ref(basis())
const stale = computed(() => reviewed.value.roundId !== props.round.id ||
  reviewed.value.goalVersion !== props.round.goal.version ||
  (isDecision ? reviewed.value.itemVersion !== item.value?.itemVersion : reviewed.value.revision !== props.round.revision))
const reason = ref('')
const source = ref('')
const original = ref('')
const originProject = ref('')
const check = ref('')
const environment = ref('')
const observation = ref('')
const checked = ref<string[]>([])
const steps = ref<string[]>([])
const items = ref<string[]>([])
const repository = computed(() => props.round.goal.value.steps.find(step => step.id === item.value?.step)?.repository ?? '')
const measured = ref<EvidenceBasis>({ repository: repository.value, version: '', inputs: [] })
const needsBasis = computed(() => action.kind === 'reverify' && props.round.basisPolicy === 'delivery')
const emptyInputs = ref(false)
const missingInputs = computed(() => needsBasis.value && !emptyInputs.value && !measured.value.inputs.length)
const originals = computed(() => item.value?.evidence.filter(e => e.result === 'pass' && (e.originalUrl || e.managedArtifacts?.length)) ?? [])
const needsOriginal = computed(() => action.kind === 'accept' && item.value?.originalRequired)
const invalid = ref(false)
watch(reason, () => { invalid.value = false })

function toggle(values: string[], id: string, selected: boolean | 'indeterminate') {
  return selected === true ? [...values, id] : values.filter(value => value !== id)
}
const focusFallback = () => document.getElementById('team-acceptance-' + item.value?.id)
function reviewLatest() {
  reviewed.value = basis()
  checked.value = []
}
function submit() {
  if (props.busy || !permitted.value || stale.value || missingInputs.value) return
  const { roundId, goalVersion, revision, itemVersion } = reviewed.value
  if (action.kind === 'reverify') {
    if (!item.value) return
    const evidence: Evidence = {
      item: item.value.id, kind: item.value.evidenceKind, result: 'pass', check: check.value.trim(),
      observation: observation.value.trim(), reference: source.value.trim(), environment: environment.value.trim() || undefined,
      originalUrl: original.value.trim() || undefined, originProjectId: originProject.value.trim() || undefined,
    }
    emit('submit', { kind: action.kind, roundId, goalVersion, revision, candidate: props.round.goal.value.candidate, evidence,
      basis: needsBasis.value ? evidenceBasis(measured.value, repository.value) : undefined })
    return
  }
  if (action.kind !== 'accept' && !reason.value.trim()) {
    invalid.value = true
    document.getElementById('team-decision-reason')?.focus()
    return
  }
  if (action.kind === 'accept' || action.kind === 'return') {
    if (needsOriginal.value && !checked.value.length) return
    emit('submit', { kind: 'decision', decision: action.kind, roundId, goalVersion, itemVersion,
      item: action.item, reason: reason.value.trim() || '签收 ' + action.item,
      source: '工作台逐项验收 · ' + props.detail.spec.id + ' / ' + roundId + ' / ' + action.item,
      checkedOriginals: checked.value })
    return
  }
  emit('submit', { ...action, roundId, goalVersion, revision, source: source.value.trim(), reason: reason.value.trim(),
    ...(action.kind === 'hold' ? { steps: steps.value, items: items.value.length ? items.value : undefined } : {}) })
}
</script>

<template>
  <ModalDialog v-model="dialogOpen" :title="[title, item?.id].join(' ')" :busy="busy"
    :focus-fallback="focusFallback" @after-leave="!dialogOpen && emit('close')">
    <form class="form-stack [overflow-wrap:anywhere]" @submit.prevent="submit">
      <MarkdownReading v-if="item" :source="item.rule" />
      <div v-if="hold"><MarkdownReading :source="hold.reason" /><span>{{ hold.source }}</span></div>
      <p v-if="action.kind === 'return'" class="muted">退回后需按原操作复验，由获准验收人复签。</p>
      <p v-if="action.kind === 'resolveHold'" class="muted">如需改变本轮要求，请在调整目标时一并纳入。此处只解除等待，沿用原规则。</p>
      <template v-if="action.kind === 'hold'">
        <p>仅对本轮确需核对的变化暂停收尾。未选择步骤时，其他工作照常进行。</p>
        <TeamChangeScope v-model:steps="steps" v-model:items="items" :previous="round.goal.value" />
      </template>
      <template v-if="action.kind === 'reverify'">
        <p>仅补核原候选验收时已满足条件的独立凭证。不会恢复写入或再次结案。</p>
        <code>{{ round.goal.value.candidate }}</code>
        <TeamEvidenceBasis v-if="needsBasis" v-model="measured" v-model:empty-inputs="emptyInputs" :round="round" :repository="repository" />
        <label class="grid gap-1">实测操作<Textarea v-model="check" required maxlength="4000" /></label>
        <label class="grid gap-1">观察结果<Textarea v-model="observation" required maxlength="4000" /></label>
        <label class="grid gap-1">实测环境<Input v-model="environment" :placeholder="item?.environment || round.goal.value.target.reference" /></label>
        <label class="grid gap-1">原件网址<Input v-model="original" type="url" :required="item?.originalRequired" /></label>
        <label class="grid gap-1">原件所属项目<Input v-model="originProject" /></label>
      </template>
      <template v-else>
        <Label for="team-decision-reason">{{ action.kind === 'return' ? '实际未达到的结果' : action.kind === 'accept' ? '签收说明（选填）' : '原因与影响' }}</Label>
        <Textarea id="team-decision-reason" v-model="reason" autofocus maxlength="4000" :aria-invalid="invalid"
          :aria-describedby="invalid ? 'team-decision-error' : undefined" />
        <p v-if="invalid" id="team-decision-error" role="alert" class="text-destructive">请填写可复验的具体原因。</p>
      </template>
      <label v-if="!isDecision" class="grid gap-1">可核对的出处<Input v-model="source" required maxlength="4000" /></label>
      <template v-if="needsOriginal">
        <label v-for="entry in originals" :key="entry.reportId" class="flex items-center gap-2">
          <Checkbox :model-value="checked.includes(entry.reportId)" @update:model-value="checked = toggle(checked, entry.reportId, $event)" />已核对原件 {{ entry.reference }}
        </label>
        <p v-if="!originals.length">无法读取必要原件，暂不能签收。</p>
      </template>
      <p v-if="!permitted" role="alert">当前权限或办理条件已变化，请核对团队结果。</p>
      <p v-else-if="stale" role="alert">当前依据已变化，输入已保留。请重新核对。</p>
      <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
      <div class="form-actions">
        <Button type="button" variant="outline" :disabled="busy" @click="dialogOpen = false">取消</Button>
        <Button v-if="isDecision && stale && permitted" type="button" @click="reviewLatest">按最新依据复核</Button>
        <Button v-else type="submit" :disabled="busy || stale || !permitted || missingInputs || (needsOriginal && !checked.length)">
          <LoadingIndicator :active="busy" />确认{{ title }}
        </Button>
      </div>
    </form>
  </ModalDialog>
</template>

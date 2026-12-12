<script setup lang="ts">
import { Alert } from '@/components/ui/alert'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import { computed, reactive, shallowRef, watch, useId, toRaw } from 'vue'
import ModalDialog from '@/components/ModalDialog.vue'
import SingleSelect from '@/components/SingleSelect.vue'
import { Button } from '@/components/ui/button'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Input } from '@/components/ui/input'
import { useWorkbench } from '@/hooks/useWorkbench'
import {
  ApiError,
  errorMessage,
  lifecycleStages,
  loadLifecycle,
  roleLabels,
  stages,
  targetLabel,
  type LifecycleGoalInput,
  type GoalRecord,
  type ParticipantRole,
  type ProgressSummary
} from '@/services/workbench'
import type { useLifecycleGoalChange } from '../hooks/useLifecycleGoalChange'
import LifecycleGoalRecovery from './LifecycleGoalRecovery.vue'
const props = defineProps<{
  specId: string
  projectId: string
  specDigest: string | null
  progress?: ProgressSummary
  defaultScope?: string
  suggestedAcceptanceRefs?: string[]
  round?: { change: ReturnType<typeof useLifecycleGoalChange>; canReopen: boolean }
  recoverInput?: boolean
  focusFallback: () => HTMLElement | null
  confirmLeave: (dirty: boolean) => boolean | Promise<boolean>
}>()
const open = defineModel<boolean>({ required: true })
const emit = defineEmits<{ dirty: [value: boolean]; saved: [] }>()
const { snapshot, submit, saving, refresh } = useWorkbench()
const id = useId()
const error = shallowRef('')
const stale = shallowRef(false)
const notice = shallowRef('')
const conflictingGoal = shallowRef<LifecycleGoalInput>()
const acceptanceText = shallowRef('')
const basisVersion = shallowRef<string>()
const basisRound = shallowRef<string>()
let editingBase: LifecycleGoalInput | undefined
const previousScope = shallowRef('')
const pending = computed(() => props.round?.change.pending.value.find(({ body }) => body.action.kind === 'reopenLifecycleGoal'))
const busy = computed(() => saving.value || !!props.round?.change.busy.value || pending.value?.status === 'sending')
const changedRound = computed(() => !!props.round &&
  (!props.round.canReopen || basisVersion.value !== props.progress?.goalVersion))
const changedDigest = computed(() => !!props.round && !!draft.specDigest && draft.specDigest !== props.specDigest)
const canReviewRound = computed(() => !!props.round && !changedRound.value && !!props.specDigest &&
  (props.round.change.conflict.value || changedDigest.value))
const draft = reactive<LifecycleGoalInput>({
  specId: props.specId,
  scope: '',
  target: { kind: 'local', label: '', reference: '' },
  stages: [],
  participants: [],
  acceptanceRefs: [],
  specDigest: ''
})
let revision = 0
const baseline = shallowRef('')
const dirty = computed(
  () =>
    open.value &&
    JSON.stringify([draft, acceptanceText.value]) !== baseline.value
)
function goalInput(goal: GoalRecord): LifecycleGoalInput {
  return {
    specId: props.specId,
    scope: goal.scope,
    target: structuredClone(goal.target),
    stages: lifecycleStages.map((stage) => structuredClone(
      goal.stages.find((entry) => entry.stage === stage) ?? {
        stage, applicable: false, reason: '未纳入当前目标'
      }
    )),
    participants: structuredClone(goal.participants),
    acceptanceRefs: [...goal.acceptanceRefs],
    acceptanceExclusions: structuredClone(goal.acceptanceExclusions ?? []),
    acceptanceSignoffs: [...(goal.acceptanceSignoffs ?? [])],
    steps: structuredClone(goal.steps ?? []),
    specDigest: props.round ? props.specDigest ?? '' : goal.specDigest
  }
}
const parseReferences = (text: string) => text.split('\n').map((value) => value.trim()).filter(Boolean)
const removedAcceptanceConflicts = computed(() => {
  const current = conflictingGoal.value
  const base = editingBase
  if (!current || !base) return []
  const draftRefs = parseReferences(acceptanceText.value)
  return current.acceptanceRefs
    .filter((reference) => base.acceptanceRefs.includes(reference) && !draftRefs.includes(reference))
    .map((reference) => ({
      reference,
      steps: (current.steps ?? []).filter((step) => step.acceptanceRefs?.includes(reference))
    }))
})
function reload(goal = props.progress?.goal) {
  const previous = pending.value?.body ?? (props.recoverInput ? props.round?.change.rejected.value?.body : undefined)
  const original = previous?.action
  basisVersion.value = original?.kind === 'reopenLifecycleGoal' ? original.input.goalVersion : props.progress?.goalVersion ?? undefined
  previousScope.value = basisVersion.value === goal?.goalVersion ? goal?.scope ?? '' : ''
  Object.assign(
    draft,
    original?.kind === 'reopenLifecycleGoal'
      ? structuredClone(original.input.goal)
      : goal
      ? goalInput(goal)
      : {
          specId: props.specId,
          scope: props.defaultScope?.trim() || '',
          target: { kind: 'local', label: '本地完成实现并自测', reference: '' },
          stages: lifecycleStages.map((stage) => ({
            stage,
            applicable: true,
            reason: ''
          })),
          participants: [
            { projectId: props.projectId, role: 'spec', label: '' }
          ],
          acceptanceRefs: [],
          acceptanceExclusions: [],
          steps: [],
          specDigest: props.specDigest ?? ''
        }
  )
  acceptanceText.value = draft.acceptanceRefs.join('\n')
  revision = previous?.expectedRevision ?? snapshot.value?.revision ?? 0
  baseline.value = JSON.stringify([draft, acceptanceText.value])
  editingBase = structuredClone(toRaw(draft))
  basisRound.value = props.progress?.roundId ?? undefined
  error.value = ''
  notice.value = ''
  stale.value = false
  conflictingGoal.value = undefined
  props.round?.change.reset(props.recoverInput && !pending.value)
}
watch(open, (value) => {
  if (value) reload()
})
watch(dirty, (value) => emit('dirty', value), { flush: 'sync' })
async function save() {
  if (stale.value || busy.value || pending.value || changedRound.value || canReviewRound.value) return
  notice.value = ''
  error.value = ''
  if (!draft.stages.some((stage) => stage.applicable)) {
    error.value = '请至少选择一个适用阶段。'
    return
  }
  if (!draft.specDigest) {
    error.value = '当前规格内容尚未读取，请刷新后重试。'
    return
  }
  try {
    const input: LifecycleGoalInput = {
      ...structuredClone(toRaw(draft)),
      acceptanceRefs: parseReferences(acceptanceText.value)
    }
    input.participants = input.participants.map((participant) => ({
      ...participant,
      label:
        participant.label.trim() ||
        snapshot.value?.projects.find(
          (project) => project.record.id === participant.projectId
        )?.record.name ||
        participant.projectId
    }))
    const submitted = JSON.stringify([draft, acceptanceText.value])
    if (props.round && basisVersion.value) {
      if (await props.round.change.submit({
        kind: 'reopenLifecycleGoal',
        input: { specId: props.specId, goalVersion: basisVersion.value, goal: input }
      }, revision)) {
        baseline.value = submitted
        closeSaved()
      }
      return
    }
    const result = await submit({ kind: 'setLifecycleGoal', input, baseGoalVersion: basisVersion.value }, revision)
    revision = result.revision
    baseline.value = submitted
    if (JSON.stringify([draft, acceptanceText.value]) === submitted) {
      const actual = await loadLifecycle(props.specId).then(
        (value) => value.progress?.goal,
        () => undefined,
      )
      if (actual && actual.goalVersion === result.goalVersion
        && JSON.stringify(actual.acceptanceRefs) !== JSON.stringify(input.acceptanceRefs)) {
        reload(actual)
        notice.value = `已保存「${actual.target.label}」，并保留当前验收引用 ${actual.acceptanceRefs.join('、')}。`
      } else {
        open.value = false
      }
    } else notice.value = '目标已保存，新增输入已保留。'
    emit('saved')
  } catch (cause) {
    error.value = errorMessage(cause)
    stale.value = cause instanceof ApiError && cause.status === 409
    if (cause instanceof ApiError && typeof cause.context.currentGoal === 'string') {
      try { conflictingGoal.value = JSON.parse(cause.context.currentGoal) as LifecycleGoalInput }
      catch { conflictingGoal.value = undefined }
    }
  }
}
function unchanged<T>(before: T, edited: T, latest: T): T {
  return JSON.stringify(before) === JSON.stringify(edited) ? latest : edited
}
async function rebaseDraft() {
  const base = editingBase
  if (!base || busy.value || !await refresh()) return
  const goal = props.progress?.goal
  if (!goal || (props.progress?.roundId ?? undefined) !== basisRound.value || props.progress?.status === 'done' || props.progress?.status === 'canceled') {
    error.value = '当前轮次已变化，请保留草稿并核对当前目标。'
    return
  }
  const latest = goalInput(goal)
  const refs = parseReferences(acceptanceText.value)
  const retained = latest.acceptanceRefs.filter((id) => !base.acceptanceRefs.includes(id) || refs.includes(id))
  const merged = [...new Set([...retained, ...refs.filter((id) => !base.acceptanceRefs.includes(id))])]
  const edited = structuredClone(toRaw(draft))
  Object.assign(draft, {
    ...latest,
    scope: unchanged(base.scope, edited.scope, latest.scope),
    target: {
      kind: unchanged(base.target.kind, edited.target.kind, latest.target.kind),
      label: unchanged(base.target.label, edited.target.label, latest.target.label),
      reference: unchanged(base.target.reference, edited.target.reference, latest.target.reference)
    },
    stages: unchanged(base.stages, edited.stages, latest.stages),
    participants: unchanged(base.participants, edited.participants, latest.participants),
    acceptanceRefs: merged
  })
  acceptanceText.value = merged.join('\n')
  editingBase = latest
  basisVersion.value = goal.goalVersion
  revision = snapshot.value?.revision ?? revision
  baseline.value = JSON.stringify([latest, latest.acceptanceRefs.join('\n')])
  stale.value = false
  error.value = ''
  notice.value = '已按当前版本保留本次修改。请核对对照结果后保存。'
}
async function reviewRound() {
  if (busy.value || !await refresh() || changedRound.value || !props.specDigest) return
  draft.specDigest = props.specDigest
  revision = snapshot.value?.revision ?? revision
  props.round?.change.reset()
  notice.value = '已读取当前规格版本，本次输入已保留。请再次核对后提交。'
}
function closeSaved() {
  open.value = false
  emit('saved')
}

function applySuggestedAcceptanceRefs() {
  const suggested = props.suggestedAcceptanceRefs ?? []
  if (!suggested.length) return
  const existing = parseReferences(acceptanceText.value)
  const merged = [...new Set([...existing, ...suggested])]
  acceptanceText.value = merged.join('\n')
}
function discard() {
  const rejected = props.round?.change.rejected.value?.body
  if (rejected?.action.kind !== 'reopenLifecycleGoal') return
  props.round?.change.discard(rejected.requestId)
  open.value = false
}
</script>
<template>
  <ModalDialog
    v-model="open"
    :title="round ? '开启新一轮' : '本次交付目标'"
    :busy="busy"
    :before-close="() => round ? true : confirmLeave(dirty)"
    :focus-fallback="focusFallback"
  >
    <form class="form-stack goal-form" @submit.prevent="save">
      <p v-if="round" class="muted break-all" tabindex="-1" autofocus>
        原目标版本 {{ basisVersion }}
        <template v-if="previousScope"> · {{ previousScope }}</template>
        <br />
        本轮采用规格摘要 {{ draft.specDigest || '待核实' }}
      </p>
      <p v-else class="muted">
        目标版本将绑定规格内容、适用阶段、参与工程和验收依据。
      </p>
      <p v-if="!round && specDigest && draft.specDigest && specDigest !== draft.specDigest" class="notice warning">
        当前规格有新版。沿用本轮采用版本保存时，新增验收引用列为待采用。
        <Button type="button" variant="outline" :disabled="busy || stale" @click="draft.specDigest = specDigest">采用当前规格版本</Button>
      </p>
      <p v-if="pending" class="break-all">
        提交范围 · {{ draft.scope }}<br />
        交付终点 · {{ targetLabel(draft.target) }}<br />
        参与工程 · {{ draft.participants.map(({ label, projectId }) => label || projectId).join('、') }}
      </p>
      <fieldset v-else class="goal-fields form-stack" :disabled="busy">
        <label :for="id + '-scope'">
          交付范围
          <Textarea :id="id + '-scope'" v-model="draft.scope" required rows="3" />
        </label>
        <div class="form-grid">
          <label :for="id + '-kind'">
            交付位置
            <SingleSelect
              :id="id + '-kind'"
              :model-value="draft.target.kind"
              :options="[
                { value: 'pending', label: '交付终点待明确' },
                { value: 'local', label: '本地产物' },
                { value: 'merged', label: '合并代码' },
                { value: 'environment', label: '指定环境' }
              ]"
              @update:model-value="
                draft.target.kind = $event as LifecycleGoalInput['target']['kind']
              "
            />
          </label>
          <label :for="id + '-target'">
            目标说明
            <Input :id="id + '-target'" v-model="draft.target.label" required />
          </label>
        </div>
        <label :for="id + '-reference'">
          目标引用
          <Input
            :id="id + '-reference'"
            :model-value="draft.target.reference ?? ''"
            @update:model-value="draft.target.reference = String($event)"
            placeholder="产物路径、目标分支或环境地址"
            :required="draft.target.kind === 'environment'"
          />
        </label>
        <fieldset>
          <legend>适用阶段</legend>
          <div
            v-for="entry in draft.stages"
            :key="entry.stage"
            class="scope-entry"
          >
            <label class="check-label">
              <Checkbox :model-value="entry.applicable" @update:model-value="entry.applicable = $event === true" />
              {{ stages[entry.stage] }}
            </label>
            <Input
              v-if="!entry.applicable"
              v-model="entry.reason"
              required
              :aria-label="stages[entry.stage] + '不适用原因'"
              placeholder="不适用原因"
            />
          </div>
        </fieldset>
        <fieldset>
          <legend>参与工程</legend>
          <div
            v-for="(participant, index) in draft.participants"
            :key="index"
            class="participant-entry"
          >
            <label :for="`${id}-project-${index}`">
              工程
              <SingleSelect
                :id="`${id}-project-${index}`"
                v-model="participant.projectId"
                :options="
                  (snapshot?.projects ?? []).map((project) => ({
                    value: project.record.id,
                    label: project.record.name
                  }))
                "
              />
            </label>
            <label :for="`${id}-role-${index}`">
              角色
              <SingleSelect
                :id="`${id}-role-${index}`"
                :model-value="participant.role"
                :options="
                  Object.entries(roleLabels).map(([value, label]) => ({
                    value,
                    label
                  }))
                "
                @update:model-value="participant.role = $event as ParticipantRole"
              />
            </label>
            <Button
              type="button"
              variant="ghost"
              :aria-label="'移除参与工程' + (index + 1)"
              @click="draft.participants.splice(index, 1)"
            >
              移除
            </Button>
          </div>
          <Button
            type="button"
            variant="outline"
            @click="
              draft.participants.push({ projectId, role: 'backend', label: '' })
            "
          >
            添加参与工程
          </Button>
        </fieldset>
        <label :for="id + '-acceptance'">
          <span class="acceptance-label-row">
            <span>验收引用</span>
            <Button
              v-if="suggestedAcceptanceRefs?.length"
              type="button"
              size="sm"
              variant="link"
              class="h-auto px-0 text-xs"
              :disabled="busy"
              @click="applySuggestedAcceptanceRefs"
            >
              一键导入规格中的 {{ suggestedAcceptanceRefs.length }} 条 AC
            </Button>
          </span>
          <Textarea
            :id="id + '-acceptance'"
            v-model="acceptanceText"
            rows="3"
            placeholder="每行一个验收条目或引用（如 AC-01）"
          />
        </label>
      </fieldset>
      <p v-if="notice" role="status">{{ notice }}</p>
      <p v-if="round" role="status">{{ busy ? '正在核对或提交本次操作…' : '' }}</p>
      <Alert v-if="error" class="notice error" role="alert">{{ error }}</Alert>
      <section v-if="conflictingGoal" class="notice warning" aria-label="当前已保存目标">
        <p>当前已保存{{ targetLabel(conflictingGoal.target) }}</p>
        <p>{{ conflictingGoal.scope }}</p>
        <p>验收引用 {{ conflictingGoal.acceptanceRefs.join('、') || '待核对' }}</p>
        <ul v-if="removedAcceptanceConflicts.length" class="list-disc pl-5">
          <li v-for="{ reference, steps } in removedAcceptanceConflicts" :key="reference">
            {{ reference }} · 草稿移除此项，当前目标保留。
            <span v-for="step in steps" :key="step.id">当前要求 {{ step.title }}。</span>
          </li>
        </ul>
        <p>上方保留本次草稿，可对照当前目标。</p>
      </section>
      <Alert v-if="round?.change.error.value" class="notice error" role="alert">{{ round.change.error.value }}</Alert>
      <p v-if="!pending && changedRound" class="notice warning" role="status">
        当前轮次或可用性已变化，本次输入已保留。
      </p>
      <p v-else-if="!pending && changedDigest" class="notice warning" role="status">
        规格版本已变化，请重新读取并核对采用的版本。
      </p>
      <Button v-if="!pending && canReviewRound" type="button" variant="outline" :disabled="busy" @click="reviewRound">
        重新核对本轮输入
      </Button>
      <LifecycleGoalRecovery v-if="pending?.status === 'uncertain' && round" :change="round.change" kind="reopenLifecycleGoal" :on-accepted="closeSaved" />
      <p v-if="stale" class="notice warning">
        目标或工作台记录已变化，当前输入已保留。
        <Button type="button" variant="outline" :disabled="busy" @click="rebaseDraft">
          保留草稿并按当前版本继续编辑
        </Button>
      </p>
      <div class="form-actions">
        <Button
          type="button"
          variant="outline"
          :disabled="busy"
          @click="
            async () => {
              if (round || await confirmLeave(dirty)) open = false
            }
          "
        >
          取消
        </Button>
        <Button v-if="recoverInput && !pending" type="button" variant="ghost" :disabled="busy" @click="discard">丢弃未保存输入</Button>
        <Button v-if="!pending" type="submit" :disabled="busy || stale || changedRound || canReviewRound">
          <LoadingIndicator :active="busy" />
          {{ busy ? '正在保存…' : round ? '确认开启新一轮' : '保存目标' }}
        </Button>
      </div>
    </form>
  </ModalDialog>
</template>
<style scoped>
fieldset {
  padding: 12px;
  border: 1px solid var(--yss-colors-border);
  border-radius: 6px;
  min-width: 0;
}
.goal-fields {
  padding: 0;
  border: 0;
}
legend {
  padding: 0 4px;
  font-size: 12px;
}
.scope-entry {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.scope-entry > label {
  min-width: 70px;
}
.scope-entry > input {
  flex: 1;
  min-width: 160px;
}
.participant-entry {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 120px auto;
  gap: 8px;
  align-items: end;
  margin-bottom: 12px;
}
.goal-form {
  min-width: 0;
}
.acceptance-label-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
@media (width < 600px) {
  .participant-entry {
    grid-template-columns: minmax(0, 1fr);
  }
  .participant-entry > button {
    justify-self: start;
  }
}
</style>

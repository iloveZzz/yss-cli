<script setup lang="ts">
import { computed, reactive, useId } from 'vue'
import { applyMode, acceptanceMode, compareGoal, modeLabels, type GoalItem } from './team-goal'
import TeamChangeScope from './TeamChangeScope.vue'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { teamStages, teamTargets, type TeamGoal, type TeamHold, type TeamImpact, type AcceptanceMode, type TeamClause } from '@/services/workbench-team'

const props = defineProps<{
  initial: TeamGoal; previous?: TeamGoal; clauses?: TeamClause[]; repositories: string[]; busy: boolean; changing: boolean
  holds?: TeamHold[]; declaring?: boolean; permissionLost?: boolean; reusedGoal?: boolean; receiving?: TeamHold; replacing?: TeamHold; stale?: boolean; error?: string
}>()
const emit = defineEmits<{
  save: [goal: TeamGoal, reason: string, impact?: TeamImpact, resolveHolds?: string[]]
  declare: [input: { reason: string; source: string; steps: string[]; items?: string[]; goal?: TeamGoal; supersedes?: string[] }]
  cancel: []
}>()
const form = reactive(JSON.parse(JSON.stringify(props.initial)) as TeamGoal)
const explanation = reactive({
  reason: props.receiving?.reason ?? '', resolveHolds: [] as string[], source: '', shareGoal: false,
  steps: [...(props.replacing?.steps ?? [])], items: [...(props.replacing?.items ?? [])],
})
const diff = computed(() => compareGoal(props.previous, form))
const oldItems = new Map(props.previous?.items.map(item => [item.id, item]))
const lines = new Map(props.clauses?.map(clause => [clause.id, clause.line]))
const hasGoal = computed(() => !props.declaring || explanation.shareGoal)
const locked = (item: GoalItem) => !!form.coverage?.required.includes(item.id) || !!(props.changing && oldItems.has(item.id))
const modeOptions = (item: GoalItem): SingleSelectOption[] =>
  Object.entries(modeLabels).map(([value, label]) => ({
    value, label, disabled: props.changing && value === 'objective' && oldItems.get(item.id)?.manual === true &&
      acceptanceMode(oldItems.get(item.id)!) !== 'unknown',
  }))
const modeSummary = computed(() => Object.entries(modeLabels).map(([mode, label]) => {
  const count = form.items.filter(item => acceptanceMode(item) === mode && !form.exclusions.some(row => row.id === item.id)).length
  return count ? label + ' ' + count : ''
}).filter(Boolean).join(' · '))
const proofs = reactive<Record<string, { source: string; reason: string; items: string }>>(Object.create(null))
const splitIds = (text: string) => [...new Set(text.trim().split(/\s+/).filter(Boolean))]
const id = useId()
const syntax = '[A-Za-z0-9][A-Za-z0-9_.:\\-]*'
const targetKindOptions: SingleSelectOption[] = Object.entries(teamTargets).map(([key, label]) => ({ value: key, label }))
const stageOptions: SingleSelectOption[] = teamStages.map(([key, label]) => ({ value: key, label }))
const evidenceKindOptions: SingleSelectOption[] = [
  { value: 'actual', label: '实际验证' },
  { value: 'integration', label: '组合联调' },
  { value: 'environment', label: '指定环境' },
]
const repositoryOptions = computed<SingleSelectOption[]>(() =>
  props.repositories.map(repo => ({ value: repo, label: repo })),
)
const stepSelectOptions = computed<SingleSelectOption[]>(() =>
  form.steps.map(step => ({ value: step.id, label: `${step.id} ${step.title}`.trim() })),
)
const itemSelectOptions = computed<SingleSelectOption[]>(() =>
  form.items.map(item => ({ value: item.id, label: item.id })),
)

function save() {
  if (props.busy || props.stale || props.permissionLost) return
  const goal = JSON.parse(JSON.stringify(form)) as TeamGoal
  if (!goal.target.reference) delete goal.target.reference
  for (const item of goal.items) if (!item.environment) delete item.environment
  for (const step of goal.steps) if (!step.assignee) delete step.assignee
  if (props.declaring) {
    emit('declare', {
      steps: explanation.steps, items: explanation.items.length ? explanation.items : undefined,
      reason: explanation.reason.trim(), source: explanation.source.trim(), goal: explanation.shareGoal ? goal : undefined,
      supersedes: props.replacing ? [props.replacing.id] : undefined,
    })
    return
  }
  const independent = goal.steps.flatMap(({ id }) => {
    const proof = proofs[id]
    if (!proof) return []
    const items = splitIds(proof.items)
    return [{ step: id, reason: proof.reason, source: proof.source, items: items.length ? items : undefined }]
  })
  emit('save', props.receiving?.goal ?? goal, explanation.reason, independent.length ? { independent } : undefined,
    props.receiving ? [props.receiving.id] : explanation.resolveHolds.length ? explanation.resolveHolds : undefined)
}
</script>

<template>
  <form class="team-goal min-w-0 space-y-3 rounded-md border p-3 text-xs" @submit.prevent="save">
    <h4 class="text-sm font-semibold">{{ declaring ? '声明本轮变化' : receiving ? '受理业务决定' : changing ? '调整团队目标与范围' : '核对开轮材料' }}</h4>
    <p v-if="receiving">决定人 {{ receiving.actor }} · {{ receiving.reason }} · {{ receiving.source }}。以下目标将原样纳入，可补充独立工作的依据。</p>
    <template v-if="declaring && previous">
      <p>仅向本团队共享本次填写的说明、出处和所选范围。声明受理后按原目标保留已有结果，等待管理员纳入。</p>
      <p v-if="replacing">原声明 · {{ replacing.reason }} · {{ replacing.source }}</p>
      <label class="grid gap-1">要求与影响（必填）
        <textarea v-model="explanation.reason" required maxlength="4000" rows="2" class="team-control" />
      </label>
      <label class="grid gap-1">决定出处（必填）
        <input v-model="explanation.source" required maxlength="4000" class="team-control" />
      </label>
      <TeamChangeScope v-model:steps="explanation.steps" v-model:items="explanation.items" :previous="previous" />
      <label class="flex items-center gap-2">
        <Checkbox v-model="explanation.shareGoal" />随声明共享下方完整目标，提交给管理员原样纳入
      </label>
      <p v-if="!explanation.shareGoal" class="text-muted-foreground">仅记录待定事项，不提交目标、个人草稿或本机文件。</p>
    </template>
    <template v-if="hasGoal">
      <div class="grid gap-1 rounded-md bg-muted/50 p-2" aria-live="polite">
        <p v-if="reusedGoal && !receiving" class="text-amber-700">沿用团队原目标，未取得最新采用材料。请先核对本次共享范围与原版的差异。</p>
        <span v-if="form.coverage">{{ form.coverage.kind === 'spec' ? '采用规格' : '明确委托' }} · {{ form.coverage.source }}</span>
        <span v-else-if="!reusedGoal">尚未核实采用材料。请从登记工程打开规格核对差异。</span>
        <div v-for="(ids, label) in diff" :key="label" class="flex flex-wrap gap-x-2">
          <b>{{ label }} {{ ids.length }}</b><span class="min-w-0 text-muted-foreground">{{ ids.join('、') }}</span>
        </div>
        <p v-if="diff.旧版独有.length" class="text-amber-700">{{ changing ? '旧版独有的必验项仍保留，排除须列明影响和授权出处。' : '旧版独有的条款仅留在历史，未带入新轮。' }}</p>
        <p v-for="problem in form.coverage?.problems" :key="problem" class="text-amber-700">{{ problem }}</p>
        <p v-if="!form.items.length" class="text-amber-700">尚无可核对的交付条件，不能按零项达标结案。</p>
        <span>{{ modeSummary }}</span>
      </div>
      <fieldset class="min-w-0 space-y-3" :disabled="!!receiving">

    <label class="grid gap-1">
      工作范围（必填）
      <textarea v-model="form.scope" required maxlength="4000" rows="2" class="team-control" />
    </label>
    <div class="grid min-w-0 gap-3 md:grid-cols-2">
      <label class="grid gap-1">
        采用材料摘要（必填）
        <input v-model="form.specDigest" required pattern="[a-f0-9]{64}" :readonly="!!form.coverage || !changing" class="team-control font-mono" />
      </label>
      <label class="grid gap-1">
        采用候选摘要（必填）
        <input v-model="form.candidate" required pattern="([a-f0-9]{40}|[a-f0-9]{64})" class="team-control font-mono" />
      </label>
      <div class="grid gap-1">
        <span class="text-xs text-muted-foreground">交付终点</span>
        <SingleSelect
          :model-value="form.target.kind"
          :options="targetKindOptions"
          size="sm"
          aria-label="交付终点"
          class="w-full"
          @update:model-value="value => { form.target.kind = value as typeof form.target.kind }"
        />
      </div>
      <label v-if="form.target.kind !== 'pending'" class="grid gap-1">
        终点条件{{ ['merge', 'environment'].includes(form.target.kind) ? '（必填）' : '' }}
        <input v-model="form.target.reference" :required="['merge', 'environment'].includes(form.target.kind)"
          placeholder="目标分支、指定环境或接手条件" class="team-control" />
      </label>
    </div>
    <fieldset class="space-y-2">
      <legend class="font-medium">参与工程与步骤</legend>
      <div v-for="(step, index) in form.steps" :key="index" class="grid gap-2 rounded border p-3 md:grid-cols-3">
        <label class="grid gap-1">编号 <input v-model="step.id" required :pattern="syntax" class="team-control" /></label>
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">工程</span>
          <SingleSelect v-model="step.repository" :options="repositoryOptions" size="sm" aria-label="工程" required class="w-full" />
        </div>
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">阶段</span>
          <SingleSelect
            :model-value="step.stage"
            :options="stageOptions"
            size="sm"
            aria-label="阶段"
            required
            class="w-full"
            @update:model-value="value => { step.stage = value as typeof step.stage }"
          />
        </div>
        <label class="grid gap-1">步骤 <input v-model="step.title" required maxlength="4000" class="team-control" /></label>
        <label class="grid gap-1">负责人账号 <input v-model="step.assignee" :pattern="syntax" class="team-control" /></label>
        <div class="flex flex-wrap items-end gap-3">
          <label class="inline-flex items-center gap-2"><input v-model="step.required" type="checkbox" />必须完成</label>
          <Button v-if="form.steps.length > 1" type="button" variant="ghost" size="sm" @click="form.steps.splice(index, 1)">移除此步骤</Button>
        </div>
        <label class="grid gap-1 md:col-span-3">依赖的上游步骤
          <input :value="step.dependsOn?.join(' ')" placeholder="步骤编号，多个用空格分隔" class="team-control"
            @change="step.dependsOn = splitIds(($event.target as HTMLInputElement).value)" />
        </label>
        <span v-if="step.dependsOn?.length" class="text-muted-foreground md:col-span-3">上游步骤 · {{ step.dependsOn.join('、') }}</span>
      </div>
      <Button type="button" size="sm" variant="outline"
        @click="form.steps.push({ id: '', repository: repositories[0] ?? '', stage: 'implementation', title: '', required: true })">添加步骤</Button>
    </fieldset>
    <fieldset class="space-y-2">
      <legend class="font-medium">验收项</legend>
      <p class="text-xs text-muted-foreground">混合项先实测、再体验，只计一个必验项。方式待核对时暂不计入通过。</p>
      <div v-for="(item, index) in form.items" :key="index" class="grid gap-2 rounded border p-3 md:grid-cols-3">
        <label class="grid gap-1">条款编号 <input v-model="item.id" required :pattern="syntax" :readonly="locked(item)" class="team-control" /></label>
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">归属步骤</span>
          <SingleSelect v-model="item.step" :options="stepSelectOptions" size="sm" aria-label="归属步骤" required class="w-full" />
        </div>
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">要求的凭证</span>
          <SingleSelect
            :model-value="item.evidenceKind"
            :options="evidenceKindOptions"
            size="sm"
            aria-label="要求的凭证"
            class="w-full"
            @update:model-value="value => { item.evidenceKind = value as typeof item.evidenceKind }"
          />
        </div>
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">验收方式</span>
          <SingleSelect :model-value="acceptanceMode(item)" :options="modeOptions(item)" size="sm"
            :aria-label="item.id + ' 验收方式'" class="w-full" @update:model-value="applyMode(item, $event as AcceptanceMode)" />
        </div>
        <label class="grid gap-1 md:col-span-2">适用环境
          <input v-model.trim="item.environment" class="team-control" placeholder="未单独指定时，沿用交付终点约定的环境" />
        </label>
        <p v-if="item.frRefs?.length || lines.get(item.id)" class="text-muted-foreground md:col-span-3">
          {{ item.frRefs?.join('、') }} {{ lines.get(item.id) ? ' · 原文第 ' + lines.get(item.id) + ' 行' : '' }}
        </p>
        <p v-if="oldItems.has(item.id) && oldItems.get(item.id)?.rule !== item.rule" class="text-muted-foreground md:col-span-3">
          原条件 · {{ oldItems.get(item.id)?.rule }}
        </p>
        <label class="grid gap-1 md:col-span-3">通过条件 <textarea v-model="item.rule" required :readonly="!changing && locked(item)" rows="2" maxlength="4000" class="team-control" /></label>
        <label class="grid gap-1">依赖条款
          <input :value="item.dependsOn?.join(' ')" class="team-control" placeholder="AC 编号，空格分隔"
            @change="item.dependsOn = splitIds(($event.target as HTMLInputElement).value)" />
        </label>
        <label class="grid gap-1 md:col-span-2">负责的文件或行范围
          <textarea :value="item.paths?.join('\n')" rows="1" class="team-control" placeholder="每行一个相对路径，如 src/app.ts#L1-L24"
            @change="item.paths = ($event.target as HTMLTextAreaElement).value.split('\n').map(line => line.trim()).filter(Boolean)" />
        </label>
        <div class="flex flex-wrap items-center gap-4 md:col-span-3">
          <label class="inline-flex items-center gap-2"><input v-model="item.required" :disabled="locked(item) && item.required" type="checkbox" />必验项</label>
          <label class="inline-flex items-center gap-2"><input v-model="item.originalRequired" type="checkbox" />验收时须读原件</label>
          <Button v-if="!locked(item)" type="button" variant="ghost" size="sm" @click="form.items.splice(index, 1)">移除此项</Button>
          <Button v-else-if="!form.exclusions.some(row => row.id === item.id)" type="button" size="sm" variant="outline"
            @click="form.exclusions.push({ id: item.id, reason: '', source: '' })">申请排除</Button>
        </div>
      </div>
      <Button type="button" size="sm" variant="outline" @click="form.items.push({
        id: '', step: form.steps[0]?.id ?? '', rule: '', required: true, manual: true, mode: 'unknown', uncertain: true, originalRequired: false, evidenceKind: 'actual',
      })">添加验收项</Button>
    </fieldset>
    <fieldset v-if="form.items.length" class="space-y-2">
      <legend class="font-medium">经授权排除的条款</legend>
      <div v-for="(entry, index) in form.exclusions" :key="index" class="grid gap-2 rounded border p-3 md:grid-cols-3">
        <div class="grid gap-1">
          <span class="text-xs text-muted-foreground">条款</span>
          <SingleSelect v-model="entry.id" :options="itemSelectOptions" size="sm" aria-label="条款" required class="w-full" />
        </div>
        <label class="grid gap-1">排除原因 <input v-model="entry.reason" required class="team-control" /></label>
        <label class="grid gap-1">授权出处 <input v-model="entry.source" required class="team-control" /></label>
        <Button type="button" variant="ghost" size="sm" class="justify-self-start" @click="form.exclusions.splice(index, 1)">移除此排除</Button>
      </div>
      <Button type="button" size="sm" variant="outline" @click="form.exclusions.push({ id: '', reason: '', source: '' })">添加排除</Button>
    </fieldset>
    </fieldset>
    <fieldset v-if="changing && !declaring" class="space-y-2">
      <legend class="font-medium">仍可独立继续的范围</legend>
      <div v-for="step in form.steps.filter(row => previous?.steps.some(old => old.id === row.id))" :key="step.id"
        class="grid min-w-0 gap-2 rounded border p-2 md:grid-cols-3">
          <label class="flex items-center gap-2 md:col-span-3">
            <input type="checkbox" :checked="!!proofs[step.id]"
              @change="($event.target as HTMLInputElement).checked ? proofs[step.id] = { reason: '', source: '', items: '' } : delete proofs[step.id]" />
            {{ step.title }} · 依赖与归属已核实，可沿用原版依据
          </label>
          <template v-if="proofs[step.id]">
            <label class="grid gap-1">独立范围
              <input v-model="proofs[step.id]!.items" class="team-control" placeholder="默认整步，或填写条款编号" />
            </label>
            <label class="grid gap-1">依赖、候选与权限核对结果
              <input v-model.trim="proofs[step.id]!.reason" required class="team-control" />
            </label>
            <label class="grid gap-1">依据出处
              <input v-model.trim="proofs[step.id]!.source" required class="team-control" />
            </label>
          </template>
      </div>
    </fieldset>
    <p class="text-xs text-muted-foreground">{{ form.autoClose ? '全部必验、工作和终点均核实且无阻塞后自动结案。' : '本轮沿用原人工结案约定。' }}</p>
    <fieldset v-if="changing && !declaring && !receiving && holds?.some(hold => !hold.declaration)" class="space-y-2">
      <legend>随本次调整一并解决的待定事项</legend>
      <label v-for="hold in holds?.filter(row => !row.declaration)" :key="hold.id" class="flex items-center gap-2">
        <input v-model="explanation.resolveHolds" type="checkbox" :value="hold.id" />
        {{ hold.reason }} · {{ hold.source }}
      </label>
    </fieldset>
    <label v-if="changing && !declaring && !receiving" :for="id + '-reason'" class="grid gap-1">调整理由（必填）
      <textarea :id="id + '-reason'" v-model="explanation.reason" required rows="2" maxlength="4000" class="team-control" />
    </label>
    </template>
    <p v-if="permissionLost" role="alert" class="text-destructive">当前暂不能办理，输入已保留。请核对网络与项目权限。</p>
    <p v-if="stale" role="alert" class="text-destructive">本轮或采用材料已更新，保留当前输入。请核对最新范围后重新编辑。</p>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <div class="flex flex-wrap gap-2">
      <Button type="submit" :disabled="busy || stale || permissionLost">{{ declaring ? '提交本轮变化' : receiving ? '按原决定纳入本轮' : changing ? '采用调整后的目标' : '确认开轮' }}</Button>
      <Button type="button" variant="outline" :disabled="busy" @click="emit('cancel')">返回</Button>
    </div>
  </form>
</template>


<style scoped>
.team-goal { overflow-wrap: anywhere; }
.team-goal :is(fieldset, label, .grid, .team-control) { min-inline-size: 0; }
.team-goal :deep([data-slot="select-trigger"]) { min-inline-size: 0; max-inline-size: 100%; }
</style>

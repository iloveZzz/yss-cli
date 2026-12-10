<script setup lang="ts">
import { computed, reactive, useId } from 'vue'
import { Button } from '@/components/ui/button'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { teamStages, teamTargets, type TeamGoal } from '@/services/workbench-team'

const props = defineProps<{ initial: TeamGoal; repositories: string[]; busy: boolean; changing: boolean }>()
const emit = defineEmits<{ save: [goal: TeamGoal, reason: string]; cancel: [] }>()
const form = reactive(JSON.parse(JSON.stringify(props.initial)) as TeamGoal)
const explanation = reactive({ reason: '' })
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
  const goal = JSON.parse(JSON.stringify(form)) as TeamGoal
  if (!goal.target.reference) delete goal.target.reference
  for (const step of goal.steps) if (!step.assignee) delete step.assignee
  emit('save', goal, explanation.reason)
}
</script>

<template>
  <form class="space-y-4 rounded-md border p-4" @submit.prevent="save">
    <h4 class="font-medium">{{ changing ? '调整团队目标与范围' : '核对开轮材料' }}</h4>
    <label class="grid gap-1">
      工作范围（必填）
      <textarea v-model="form.scope" required maxlength="4000" rows="2" class="team-control" />
    </label>
    <div class="grid gap-3 md:grid-cols-2">
      <label class="grid gap-1">
        采用材料摘要（必填）
        <input v-model="form.specDigest" required pattern="[a-f0-9]{64}" :readonly="!changing" class="team-control font-mono" />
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
      </div>
      <Button type="button" size="sm" variant="outline"
        @click="form.steps.push({ id: '', repository: repositories[0] ?? '', stage: 'implementation', title: '', required: true })">添加步骤</Button>
    </fieldset>
    <fieldset class="space-y-2">
      <legend class="font-medium">验收项</legend>
      <div v-for="(item, index) in form.items" :key="index" class="grid gap-2 rounded border p-3 md:grid-cols-3">
        <label class="grid gap-1">条款编号 <input v-model="item.id" required :pattern="syntax" class="team-control" /></label>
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
        <label class="grid gap-1 md:col-span-3">通过条件 <textarea v-model="item.rule" required rows="2" maxlength="4000" class="team-control" /></label>
        <div class="flex flex-wrap items-center gap-4 md:col-span-3">
          <label class="inline-flex items-center gap-2"><input v-model="item.required" type="checkbox" />必验项</label>
          <label class="inline-flex items-center gap-2"><input v-model="item.manual" type="checkbox" />人工签收</label>
          <label class="inline-flex items-center gap-2"><input v-model="item.originalRequired" type="checkbox" />验收时须读原件</label>
          <Button type="button" variant="ghost" size="sm" @click="form.items.splice(index, 1)">移除此项</Button>
        </div>
      </div>
      <Button type="button" size="sm" variant="outline" @click="form.items.push({
        id: '', step: form.steps[0]?.id ?? '', rule: '', required: true, manual: true, originalRequired: false, evidenceKind: 'actual',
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
    <label class="flex items-center gap-2"><input v-model="form.autoClose" type="checkbox" />全部条件核实时自动结案</label>
    <label v-if="changing" :for="id + '-reason'" class="grid gap-1">调整理由（必填）
      <textarea :id="id + '-reason'" v-model="explanation.reason" required rows="2" maxlength="4000" class="team-control" />
    </label>
    <div class="flex gap-2">
      <Button type="submit" :disabled="busy">{{ changing ? '采用调整后的目标' : '确认开轮' }}</Button>
      <Button type="button" variant="outline" @click="emit('cancel')">返回</Button>
    </div>
  </form>
</template>


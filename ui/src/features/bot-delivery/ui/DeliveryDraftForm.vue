<script setup lang="ts">
import { computed, reactive, shallowRef } from 'vue'
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'
import { assistantLabel, type BotCatalog } from '@/services/workbench-bots'
import type { DeliveryDraft, DeliveryItem, DeliveryTarget } from '@/services/workbench-delivery'

export interface ActiveTeamRoundOption {
  projectId: string
  teamSpecId: string
  roundId: string
  goalVersion: string
  accountId?: string
  steps: { id: string; title: string; repository: string; assignee?: string; items: string[] }[]
}

const props = defineProps<{
  sourceItems: DeliveryItem[]
  catalog: BotCatalog
  initial?: DeliveryDraft
  busy: boolean
  teamRound?: ActiveTeamRoundOption | null
}>()
const emit = defineEmits<{
  save: [draft: DeliveryDraft, teamBinding?: Record<string, unknown>]
  cancel: []
}>()
const assistants = props.catalog.catalog.assistants.filter(bot => !bot.archived)
const emptyTarget = (): DeliveryTarget => ({ projectId: '', assistantId: '', base: null, paths: [] })
const eligibleTeamSteps = computed(() =>
  (props.teamRound?.steps ?? []).filter(step => !step.assignee || step.assignee === props.teamRound?.accountId),
)
const eligibleTeamStepOptions = computed(() =>
  eligibleTeamSteps.value.map(step => ({
    value: step.id,
    label: `${step.id} · ${step.title}（${step.repository}）`,
  })),
)
const localOnly = shallowRef(!props.teamRound || eligibleTeamSteps.value.length === 0)
const selectedStepId = shallowRef(eligibleTeamSteps.value[0]?.id ?? '')
const draft = reactive({
  goal: props.initial?.goal ?? '', deliverable: props.initial?.deliverable ?? '',
  items: props.sourceItems.filter(item => item.mandatory || props.initial?.items.includes(item.id)).map(item => item.id),
  implement: { ...(props.initial?.implement ?? emptyTarget()) },
  review: { ...(props.initial?.review ?? emptyTarget()) },
  reviewQuestion: props.initial?.reviewQuestion ?? '',
})
const implementPaths = shallowRef(draft.implement.paths.join('\n'))
const reviewPaths = shallowRef(draft.review.paths.join('\n'))
const hasReview = shallowRef(Boolean(props.initial?.review) || props.sourceItems.some(item => item.mandatory && item.independentReview))
const lines = (text: string) => text.split('\n').map(line => line.trim()).filter(Boolean)
const assistantOptions = computed(() => assistants.map((bot) => ({
  value: bot.id,
  label: `${assistantLabel(bot, assistants)} · ${bot.settings.runtime.host}`,
})))
const projectOptions = computed(() => props.catalog.projects.map((project) => ({
  value: project.id,
  label: project.name,
  description: project.rootPath,
})))

function save() {
  const teamBinding = props.teamRound && !props.initial
    ? (localOnly.value
        ? { mode: 'localOnly' }
        : {
            mode: 'teamBound',
            projectId: props.teamRound.projectId,
            teamSpecId: props.teamRound.teamSpecId,
            roundId: props.teamRound.roundId,
            goalVersion: props.teamRound.goalVersion,
            stepId: selectedStepId.value,
          })
    : undefined
  emit('save', {
    goal: draft.goal, deliverable: draft.deliverable, items: draft.items,
    implement: { ...draft.implement, paths: lines(implementPaths.value) },
    review: hasReview.value ? { ...draft.review, paths: lines(reviewPaths.value) } : null,
    reviewQuestion: hasReview.value ? draft.reviewQuestion : null,
  }, teamBinding)
}
</script>

<template>
  <form class="delivery-form" @submit.prevent="save">
    <fieldset v-if="teamRound && !initial" class="space-y-2">
      <legend>团队共享轮次绑定</legend>
      <label class="delivery-check">
        <input v-model="localOnly" type="checkbox" />
        仅本机演练（不关联团队轮次，不计入团队进度）
      </label>
      <template v-if="!localOnly">
        <div class="grid gap-1">
          <span>绑定团队步骤（默认锁定轮次 {{ teamRound.roundId.slice(0, 8) }} · {{ teamRound.goalVersion.slice(0, 8) }}）</span>
          <SingleSelect
            v-model="selectedStepId"
            :options="eligibleTeamStepOptions"
            size="sm"
            placeholder="选择绑定团队步骤"
            aria-label="绑定团队步骤"
            required
            class="w-full"
          />
        </div>
        <p v-if="!eligibleTeamSteps.length" class="text-sm text-muted-foreground">当前团队轮次暂无可由你绑定的步骤，可勾选「仅本机演练」。</p>
      </template>
    </fieldset>
    <label>任务目标<textarea v-model="draft.goal" required rows="2" maxlength="4000" /></label>
    <label>预期交付<textarea v-model="draft.deliverable" required rows="2" maxlength="4000" /></label>
    <fieldset>
      <legend>原 Spec 验收项</legend>
      <div v-for="item in sourceItems" :key="item.id" class="delivery-check">
        <label><input v-model="draft.items" type="checkbox" :value="item.id" :disabled="item.mandatory" />
          {{ item.id }}<span v-if="item.mandatory"> · 必验</span><span v-if="item.independentReview"> · 独立核对</span>
        </label>
        <p>{{ item.text }}</p>
      </div>
    </fieldset>
    <fieldset>
      <legend>实现子任务</legend>
      <label>实现 Bot<SingleSelect v-model="draft.implement.assistantId" :options="assistantOptions" placeholder="选择 Bot" required /></label>
      <label>实现工程<SingleSelect v-model="draft.implement.projectId" :options="projectOptions" placeholder="选择登记工程" required /></label>
      <label>候选基线提交<input v-model="draft.implement.base" placeholder="留空使用登记检出的当前提交" /></label>
      <label>候选允许路径<textarea v-model="implementPaths" required rows="2" placeholder="每行一个工程相对文件或目录，例如 src/components" /></label>
    </fieldset>
    <label class="delivery-check"><input v-model="hasReview" type="checkbox" /> 添加一层只读核对</label>
    <fieldset v-if="hasReview">
      <legend>只读核对子任务</legend>
      <label>核对 Bot<SingleSelect v-model="draft.review.assistantId" :options="assistantOptions" placeholder="选择 Bot" required /></label>
      <label>核对工程<SingleSelect v-model="draft.review.projectId" :options="projectOptions" placeholder="选择登记工程" required /></label>
      <label>可选入的核对工程资料<textarea v-model="reviewPaths" rows="2" placeholder="每行一个可读文件或目录" /></label>
      <label>核对问题<textarea v-model="draft.reviewQuestion" required rows="2" maxlength="4000" /></label>
    </fieldset>
    <div class="inline-actions">
      <Button type="submit" :disabled="busy || !draft.items.length">{{ initial ? '确认新修订' : '保存任务草稿' }}</Button>
      <Button type="button" variant="outline" :disabled="busy" @click="emit('cancel')">取消</Button>
    </div>
  </form>
</template>

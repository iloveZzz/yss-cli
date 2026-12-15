<script setup lang="ts">
import { computed, reactive, shallowRef } from 'vue'
import { RefreshCw } from '@lucide/vue'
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
  refreshOptions: []
  cancel: []
}>()
const assistants = computed(() => props.catalog.catalog.assistants.filter(bot => !bot.archived))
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
const assistantOptions = computed(() => assistants.value.map((bot) => ({
  value: bot.id,
  label: `${assistantLabel(bot, assistants.value)} · ${bot.settings.runtime.host}`,
})))
const projectOptions = computed(() => props.catalog.projects.map((project) => ({
  value: project.id,
  label: project.name,
  description: project.rootPath,
})))

const implementRoot = computed(() => projectOptions.value.find(option => option.value === draft.implement.projectId)?.description)

// 只整理展示文本，保存时仍使用原始验收项编号。
const acceptanceRows = computed(() => props.sourceItems.map(item => {
  const text = item.text.trim().replace(/<br\s*\/?\s*>/gi, '\n')
  const cells = text.startsWith('|') ? text.slice(1).replace(/\|$/, '').split(/(?<!\\)\s*\|\s*/).map(cell => cell.trim()) : []
  const first = cells[0] ?? text
  const heading = first === item.id || first.startsWith(item.id + ' ') ? first.slice(item.id.length).trim() : first
  const [title, ...rest] = heading.split('\n')
  return { ...item, title, lines: [...rest, ...cells.slice(1)].filter(Boolean) }
}))

const query = shallowRef('')
const onlySelected = shallowRef(false)
const visibleIds = computed(() => {
  const needle = query.value.trim().toLowerCase()
  return new Set(acceptanceRows.value.filter(item =>
    (!onlySelected.value || draft.items.includes(item.id)) &&
    (!needle || `${item.id} ${item.text}`.toLowerCase().includes(needle)),
  ).map(item => item.id))
})

const selectionHint = computed(() => {
  if (!assistantOptions.value.length) return '请先添加可用 Bot，再刷新列表。'
  if (!projectOptions.value.length) return '请先登记工程，再刷新列表。'
  if (!draft.items.length) return '请至少选择一项验收项。'
  const targets = hasReview.value ? [draft.implement, draft.review] : [draft.implement]
  for (const target of targets) {
    if (target.assistantId && !assistantOptions.value.some(bot => bot.value === target.assistantId)) return '原 Bot 已不可用，请重新选择。'
    if (target.projectId && !projectOptions.value.some(project => project.value === target.projectId)) return '原工程已不可用，请重新选择。'
  }
  return ''
})

function save() {
  if (props.busy || selectionHint.value) return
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
    <div class="delivery-fields">
      <label>任务目标<textarea v-model="draft.goal" placeholder="描述要解决的问题和目标" required rows="2" maxlength="4000" /></label>
      <label>预期交付<textarea v-model="draft.deliverable" placeholder="列出需要交付的成果" required rows="2" maxlength="4000" /></label>
    </div>
    <fieldset class="delivery-acceptance">
      <legend>原 Spec 验收项</legend>
      <div class="delivery-filter">
        <input v-model="query" type="search" aria-label="搜索验收项" placeholder="搜索编号或内容" @keydown.enter.prevent />
        <label><input v-model="onlySelected" type="checkbox" />只看已选</label>
        <span role="status">已选 {{ draft.items.length }} / {{ sourceItems.length }}</span>
      </div>
      <div class="delivery-rows">
        <div v-for="item in acceptanceRows" v-show="visibleIds.has(item.id)" :key="item.id" class="delivery-row">
          <label>
            <input v-model="draft.items" type="checkbox" :value="item.id" :disabled="item.mandatory" />
            <b>{{ item.id }}</b>
            <span>{{ item.title }}</span>
            <strong v-if="item.mandatory">必验</strong>
            <strong v-if="item.independentReview">独立核对</strong>
          </label>
          <details v-if="item.lines.length">
            <summary :aria-label="item.id + ' 验收详情'">详情</summary>
            <div class="delivery-detail">
              <p v-for="(line, index) in item.lines" :key="index">{{ line }}</p>
              <details>
                <summary>查看原文</summary>
                <p>{{ item.text }}</p>
              </details>
            </div>
          </details>
        </div>
        <div v-if="!visibleIds.size" class="delivery-empty">
          {{ onlySelected && !draft.items.length ? '尚未选择验收项' : '没有匹配的验收项' }}
          <Button type="button" variant="outline" @click="query = ''; onlySelected = false">重置筛选</Button>
        </div>
      </div>
    </fieldset>
    <fieldset class="delivery-fields delivery-implement" aria-label="实现子任务">
      <div class="delivery-implement-heading">
        <strong>实现子任务</strong>
        <Button type="button" variant="ghost" class="delivery-refresh" :disabled="busy" @click="emit('refreshOptions')">
          <RefreshCw aria-hidden="true" />刷新 Bot 和工程
        </Button>
      </div>
      <label>实现 Bot
        <SingleSelect v-model="draft.implement.assistantId" aria-label="实现 Bot" :options="assistantOptions"
          :disabled="!assistantOptions.length" :placeholder="assistantOptions.length ? '选择 Bot' : '暂无可用 Bot'" required />
      </label>
      <label>实现工程
        <SingleSelect v-model="draft.implement.projectId" aria-label="实现工程" :options="projectOptions" content-class="delivery-project-menu"
          :disabled="!projectOptions.length" :placeholder="projectOptions.length ? '选择登记工程' : '暂无登记工程'" required />
      </label>
      <label class="delivery-base">候选基线提交
        <input v-model="draft.implement.base" placeholder="留空使用登记检出的当前提交" />
      </label>
      <label class="delivery-paths">候选允许路径
        <small v-if="implementRoot">工程根目录　{{ implementRoot }}</small>
        <textarea v-model="implementPaths" required rows="2" placeholder="每行一个工程相对文件或目录，例如 src/components" />
      </label>
    </fieldset>
    <label class="delivery-check"><input v-model="hasReview" type="checkbox" /> 添加一层只读核对</label>
    <fieldset v-if="hasReview" class="delivery-fields">
      <legend>只读核对子任务</legend>
      <label>核对 Bot<SingleSelect v-model="draft.review.assistantId" aria-label="核对 Bot" :options="assistantOptions"
        :disabled="!assistantOptions.length" :placeholder="assistantOptions.length ? '选择 Bot' : '暂无可用 Bot'" required /></label>
      <label>核对工程<SingleSelect v-model="draft.review.projectId" aria-label="核对工程" :options="projectOptions" content-class="delivery-project-menu"
        :disabled="!projectOptions.length" :placeholder="projectOptions.length ? '选择登记工程' : '暂无登记工程'" required />
        <small v-if="draft.review.projectId">{{ projectOptions.find(option => option.value === draft.review.projectId)?.description }}</small>
      </label>
      <label>可选入的核对工程资料<textarea v-model="reviewPaths" rows="2" placeholder="每行一个可读文件或目录" /></label>
      <label>核对问题<textarea v-model="draft.reviewQuestion" required rows="2" maxlength="4000" /></label>
    </fieldset>
    <div class="inline-actions">
      <small v-if="selectionHint" role="status">{{ selectionHint }}</small>
      <Button type="submit" :disabled="busy || !!selectionHint">{{ initial ? '确认新修订' : '保存任务草稿' }}</Button>
      <Button type="button" variant="outline" :disabled="busy" @click="emit('cancel')">取消</Button>
    </div>
  </form>
</template>

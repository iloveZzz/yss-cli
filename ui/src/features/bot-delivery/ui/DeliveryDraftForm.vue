<script setup lang="ts">
import { computed, reactive, shallowRef, toRef, watch } from 'vue'
import { CodeXml, ListChecks, RefreshCw, Search, Wrench } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'
import { assistantLabel, type BotCatalog } from '@/services/workbench-bots'
import DeliveryItemPicker from './DeliveryItemPicker.vue'
import { useDeliveryChecks } from '../hooks/useDeliveryChecks'
import { suggestedRepair, suggestedTask, type RepairItem } from './delivery-acceptance'
import { deliveryPurposes, type DeliveryDraft, type DeliveryItem, type DeliveryTarget, type DeliveryPurpose } from '@/services/workbench-delivery'

export interface ActiveTeamRoundOption {
  projectId: string
  teamSpecId: string
  roundId: string
  goalVersion: string
  accountId?: string
  steps: { id: string; title: string; repository: string; assignee?: string; items: string[] }[]
}

const props = defineProps<{
  title: string
  sourceItems: DeliveryItem[]
  inspectionItems?: string[]
  lockedItems?: string[]
  repair?: RepairItem[]
  catalog: BotCatalog
  initial?: DeliveryDraft
  copy?: boolean
  requireTeam?: boolean
  previousVersion?: string
  targetVersion?: string
  busy: boolean
  teamRound?: ActiveTeamRoundOption | null
}>()
const emit = defineEmits<{
  save: [draft: DeliveryDraft, teamBinding?: Record<string, unknown>, start?: boolean]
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
const localOnly = shallowRef((props.copy && !props.requireTeam) || !props.teamRound || eligibleTeamSteps.value.length === 0)
const requestedItems = props.repair?.map(item => item.id) ?? props.inspectionItems ?? props.initial?.items ?? []
const selectedStepId = shallowRef((eligibleTeamSteps.value.find(step => requestedItems.length && requestedItems.every(id => step.items.includes(id)))
  ?? eligibleTeamSteps.value[0])?.id ?? '')
const purpose = defineModel<DeliveryPurpose>('purpose', { required: true })
const purposeIcons = { verify: ListChecks, implement: CodeXml, fix: Wrench, analyze: Search }
const canStart = computed(() => !props.copy && (!props.initial || !!props.repair || !!props.inspectionItems))
const repairing = shallowRef(props.initial?.repairAfterCheck ?? false)
const defaults = computed(() => suggestedTask(props.title, purpose.value))
const readOnly = computed(() => purpose.value === 'verify' || purpose.value === 'analyze')
const allPaths = shallowRef(!props.initial?.implement.paths.length)
const scopeItems = computed(() => {
  const step = !localOnly.value && eligibleTeamSteps.value.find(s => s.id === selectedStepId.value)
  const ids = props.lockedItems ?? (step ? step.items : undefined)
  return ids ? props.sourceItems.filter(item => ids.includes(item.id)) : props.sourceItems
})
const initialItems = requestedItems.length ? requestedItems : props.inspectionItems ? scopeItems.value.map(i => i.id) : []
const selectedByScope = new Map<string, string[]>()
const selectionScope = computed(() => localOnly.value ? '' : selectedStepId.value)
const initialText = props.repair ? undefined : props.initial
const draft = reactive({
  goal: initialText?.goal ?? defaults.value.goal, deliverable: initialText?.deliverable ?? defaults.value.deliverable,
  items: scopeItems.value.filter(item => item.mandatory || initialItems.includes(item.id) || props.lockedItems).map(item => item.id),
  implement: { ...(props.initial?.implement ?? emptyTarget()) },
  review: { ...(props.initial?.review ?? emptyTarget()) },
  reviewQuestion: props.initial?.reviewQuestion ?? '',
})
if (!props.initial) {
  if (assistants.value.length === 1) draft.implement.assistantId = assistants.value[0]!.id
  if (props.catalog.projects.length === 1) draft.implement.projectId = props.catalog.projects[0]!.id
}
const repairTargets = computed(() => purpose.value === 'fix'
  ? props.repair?.filter(item => draft.items.includes(item.id)) ?? [] : [])
const defaultNote = computed(() => props.repair ? suggestedRepair(repairTargets.value) : props.initial?.note ?? '')
const note = shallowRef(defaultNote.value)
watch(defaultNote, (next, prev) => {
  if (note.value === prev) note.value = next
})
watch(defaults, (next, prev) => {
  if (draft.goal === prev.goal) draft.goal = next.goal
  if (draft.deliverable === prev.deliverable) draft.deliverable = next.deliverable
})
watch(selectionScope, (next, prev) => {
  selectedByScope.set(prev, draft.items)
  const saved = selectedByScope.get(next) ?? initialItems
  draft.items = scopeItems.value.filter(item => item.mandatory || saved.includes(item.id)).map(item => item.id)
})
const implementPaths = shallowRef(draft.implement.paths.join('\n'))
const reviewPaths = shallowRef(draft.review.paths.join('\n'))
const reviewRequired = computed(() => scopeItems.value.some(item => item.independentReview && draft.items.includes(item.id)))
const optionalReview = shallowRef(Boolean(props.initial?.review))
const hasReview = computed(() => reviewRequired.value || optionalReview.value)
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

const { verifiers, checkedIds, checking, checkError, botScope, botWarning, readOnlyBot, scopeKnown, supportsChecks, busyOptions, checks } =
  useDeliveryChecks(toRef(draft.implement, 'assistantId'), toRef(draft.implement, 'projectId'), toRef(props, 'catalog'),
    computed(() => purpose.value !== 'analyze' && allPaths.value), props.initial)

const additionalRequired = computed(() => scopeItems.value.filter(item =>
  (item.mandatory || props.lockedItems) && !requestedItems.includes(item.id)))
const excludedIds = computed(() => requestedItems.filter(id => !scopeItems.value.some(item => item.id === id)))
const selectionHint = computed(() => {
  if (props.requireTeam && (localOnly.value || !selectedStepId.value)) return '请选择有权限接续的团队步骤。'
  if (botWarning.value) return botWarning.value
  if (readOnlyBot.value && !readOnly.value) return '当前 Bot 仅可读取，请更换执行 Bot 或选择验收检查。'
  if (!draft.goal.trim() || !draft.deliverable.trim()) return '请填写任务目标和预期交付。'
  if (draft.items.length > 48) return '一次最多选择 48 项，请缩小验收范围。'
  if (props.lockedItems && excludedIds.value.length) return '绑定范围已变化，请回到原团队轮次核对。'
  if (!allPaths.value && !lines(implementPaths.value).length) return '请填写至少一条路径，或切回全部允许路径。'
  if (!allPaths.value && lines(implementPaths.value).some(path => ['*', '**', '.'].includes(path))) return '请填写具体文件或目录，全部范围请直接选择「全部允许路径」。'
  if (!assistantOptions.value.length) return '请先添加可用 Bot，再刷新列表。'
  if (!projectOptions.value.length) return '请先登记工程，再刷新列表。'
  if (!draft.items.length) return '请至少选择一项验收项。'
  if (!draft.implement.assistantId) return '请选择执行 Bot。'
  if (!draft.implement.projectId) return '请选择目标工程。'
  if (hasReview.value && (!draft.review.assistantId || !draft.review.projectId)) return '请选择核对 Bot 和核对工程。'
  if (hasReview.value && !draft.reviewQuestion.trim()) return '请填写核对问题。'
  const targets = hasReview.value ? [draft.implement, draft.review] : [draft.implement]
  for (const target of targets) {
    if (target.assistantId && !assistantOptions.value.some(bot => bot.value === target.assistantId)) return '原 Bot 已不可用，请重新选择。'
    if (target.projectId && !projectOptions.value.some(project => project.value === target.projectId)) return '原工程已不可用，请重新选择。'
  }
  return ''
})

const disabled = computed(() => props.busy || busyOptions.value || !!selectionHint.value)
const checkNames = computed(() => verifiers.value.filter(v => checkedIds.value.includes(v.id)).map(v => v.name).join('、'))
const startLabel = computed(() => ({ verify: '开始验收', analyze: '开始分析', fix: '预览修复', implement: '预览实现' }[purpose.value]))

watch(() => draft.implement.projectId, () => { draft.implement.base = null })
watch(() => draft.review.projectId, () => { draft.review.base = null })
const summary = computed(() => {
  const old = props.initial
  if (!old) return []
  const changes: string[] = []
  const name = (id: string) => projectOptions.value.find(option => option.value === id)?.label || id
  if (props.previousVersion !== props.targetVersion) changes.push('采用版 ' + props.previousVersion?.slice(0,10) + ' → ' + props.targetVersion?.slice(0,10))
  if (draft.implement.projectId !== old.implement.projectId) changes.push('工程 ' + name(old.implement.projectId) + ' → ' + name(draft.implement.projectId))
  const added = draft.items.filter(id => !old.items.includes(id))
  const removed = old.items.filter(id => !draft.items.includes(id))
  if (added.length) changes.push('新增 ' + added.join('、'))
  if (removed.length) changes.push('移除 ' + removed.join('、'))
  if (purpose.value !== old.purpose) changes.push('用途')
  if (draft.goal !== old.goal || draft.deliverable !== old.deliverable || note.value !== (old.note ?? '')) changes.push('目标或要求')
  if (draft.implement.assistantId !== old.implement.assistantId) changes.push('实施 Bot')
  if ((readOnly.value ? null : draft.implement.base) !== old.implement.base) changes.push('基线')
  if (JSON.stringify(allPaths.value ? [] : lines(implementPaths.value)) !== JSON.stringify(old.implement.paths)) changes.push('允许路径')
  if (JSON.stringify(checks.value ?? []) !== JSON.stringify(old.checks ?? []) || repairing.value !== !!old.repairAfterCheck) changes.push('验证设置')
  if (JSON.stringify(hasReview.value ? { ...draft.review, paths: lines(reviewPaths.value) } : null) !== JSON.stringify(old.review)
      || draft.reviewQuestion !== (old.reviewQuestion ?? '')) changes.push('独立核对')
  return changes
})

function save(event: SubmitEvent) {
  if (disabled.value) return
  const teamBinding = props.teamRound && (!props.initial || props.copy)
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
    purpose: purpose.value, note: note.value.trim(),
    repairAfterCheck: purpose.value === 'verify' && repairing.value,
    checks: checks.value,
    goal: draft.goal.trim(), deliverable: draft.deliverable.trim(),
    items: scopeItems.value.filter(item => draft.items.includes(item.id)).map(item => item.id),
    implement: { ...draft.implement, base: readOnly.value ? null : draft.implement.base, paths: allPaths.value ? [] : lines(implementPaths.value) },
    review: hasReview.value ? { ...draft.review, paths: lines(reviewPaths.value) } : null,
    reviewQuestion: hasReview.value ? draft.reviewQuestion : null,
  }, teamBinding, event.submitter?.getAttribute('value') === 'start')
}
</script>

<template>
  <form class="delivery-form delivery-draft" :aria-busy="busy || busyOptions" @submit.prevent="save">
    <p v-if="initial && inspectionItems && purpose === 'verify'" class="notice">将创建新修订，检查工程当前提交。历史轮次与候选改动仍保留，未提交改动不纳入此次验收。</p>
    <p v-if="repair && purpose === 'fix'" class="notice">
      <template v-if="repairTargets.length">本次修复 {{ repairTargets.length }} 项问题。</template>
      <template v-if="repairTargets.length && additionalRequired.length">另有 {{ additionalRequired.length }} 项{{ lockedItems ? '团队锁定项' : '必验项' }}随同复验。</template>
      原验收记录保留，确认预览后才可编辑。
    </p>
    <div class="draft-types" role="group" aria-label="任务类型">
      <Button v-for="(label, key) in deliveryPurposes" :key="key" type="button" size="sm"
        variant="ghost" :aria-pressed="purpose === key" @click="purpose = key">
        <component :is="purposeIcons[key]" aria-hidden="true" />{{ label }}
      </Button>
    </div>
    <fieldset v-if="teamRound && (!initial || copy)" class="space-y-2">
      <legend>团队共享轮次绑定</legend>
      <label class="delivery-check">
        <input v-model="localOnly" :disabled="requireTeam" type="checkbox" />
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
    <div class="draft-layout">
      <div class="draft-content">
        <div class="delivery-fields">
          <label>任务目标<textarea v-model="draft.goal" required rows="2" maxlength="4000" :placeholder="defaults.goal" /></label>
          <label>预期交付<textarea v-model="draft.deliverable" required rows="2" maxlength="4000" :placeholder="defaults.deliverable" /></label>
        </div>
        <p v-if="excludedIds.length" class="muted">当前采用版本或步骤不含 {{ excludedIds.join('、') }}，本次未选入。</p>
        <p v-if="inspectionItems?.length && additionalRequired.length" class="muted">
          已带入 {{ additionalRequired.length }} 项{{ lockedItems ? '团队锁定项' : '必验项' }}，与所选项一同验收。
        </p>
        <DeliveryItemPicker v-model="draft.items" :items="scopeItems" :repair-items="repair && purpose === 'fix' ? requestedItems : undefined" :locked="!!lockedItems"
          :compact="!!inspectionItems && !excludedIds.length && !!initialItems.length && initialItems.length <= 48" />
        <details :open="!!repair || !!initial?.note" class="draft-note">
          <summary>{{ repairTargets.length ? '修复要求' : '补充要求' }} <small v-if="!repairTargets.length">选填</small></summary>
          <textarea aria-label="补充要求" v-model="note" rows="3" maxlength="8000" placeholder="本轮关注的问题或复验要求" />
        </details>
      </div>
      <section class="draft-options" aria-label="执行设置">
        <div class="delivery-heading">
          <h3>执行设置</h3>
          <Button type="button" variant="ghost" size="sm" class="delivery-refresh" :disabled="busy" @click="emit('refreshOptions')">
            <RefreshCw aria-hidden="true" />刷新 Bot 和工程
          </Button>
        </div>
        <div class="delivery-fields">
          <label>执行 Bot
            <SingleSelect v-model="draft.implement.assistantId" aria-label="执行 Bot" :options="assistantOptions"
              :disabled="!assistantOptions.length" :placeholder="assistantOptions.length ? '选择 Bot' : '暂无可用 Bot'" required />
          </label>
          <label :title="implementRoot">目标工程
            <SingleSelect v-model="draft.implement.projectId" aria-label="目标工程" :disabled="!!lockedItems || !projectOptions.length" :options="projectOptions" content-class="delivery-project-menu"
              :placeholder="projectOptions.length ? '选择登记工程' : '暂无登记工程'" required />
          </label>
        </div>
        <div v-if="purpose === 'verify'" class="option-group">
          <div class="delivery-modes" role="group" aria-label="验收方式">
            <label><input v-model="repairing" name="repairing" type="radio" :value="false" />仅验收</label>
            <label><input v-model="repairing" name="repairing" type="radio" :value="true" />验收并修复</label>
          </div>
          <small>验收当前提交，不含未提交改动。{{ repairing ? '发现问题后准备修复建议，修改前由你确认。' : '使用隔离副本，不修改源码。' }}</small>
        </div>
        <small v-else-if="readOnly">只读核对当前工程，不修改源码。</small>
        <label v-else>候选基线提交
          <input v-model="draft.implement.base" :title="draft.implement.base ?? undefined" placeholder="留空使用当前提交" @keydown.enter.prevent />
        </label>
        <div class="option-group">
          <strong>{{ readOnly ? '读取范围' : '候选允许路径' }}</strong>
          <div class="delivery-modes" role="group" :aria-label="readOnly ? '读取范围' : '候选允许路径'">
            <label><input v-model="allPaths" name="paths" type="radio" :value="true" />全部允许路径</label>
            <label><input v-model="allPaths" name="paths" type="radio" :value="false" />指定路径</label>
          </div>
          <small v-if="allPaths">{{ botScope.length ? '限于 ' + botScope.join('、') : '仅限 Bot 获准范围' }}，受保护文件除外。</small>
          <label v-else>
            <small v-if="implementRoot">工程根目录　{{ implementRoot }}</small>
            <textarea v-model="implementPaths" required rows="2" aria-label="指定路径" placeholder="每行一个工程相对文件或目录，例如 src/components" />
          </label>
        </div>
        <p v-if="purpose !== 'analyze' && (botScope.length || !allPaths)" class="muted">已限制访问目录，本轮不运行全工程验证命令。</p>
        <small v-else-if="!scopeKnown && checkError">{{ checkError }}</small>
        <div v-if="supportsChecks && draft.implement.projectId" class="draft-checks">
          <small v-if="checking">正在匹配验证命令…</small>
          <small v-else-if="checkError">{{ checkError }}</small>
          <small v-else-if="!verifiers.length">未配置验证命令，Bot 可核对实现，实测结果需另行补充。</small>
          <details v-if="verifiers.length">
            <summary>工程验证 <small>{{ checkNames || '未选验证命令' }}</small></summary>
            <label v-for="v in verifiers" :key="v.id">
              <input v-model="checkedIds" type="checkbox" :value="v.id" />
              <span>{{ v.name }} <small>{{ v.reportsAcceptance ? '可上报逐项实测' : '仅命令结果' }}</small>
                <code>{{ v.command.join(' ') }}</code>
              </span>
            </label>
          </details>
        </div>
        <label class="delivery-check"><input :checked="hasReview" :disabled="reviewRequired" type="checkbox"
          @change="optionalReview = !optionalReview" /> {{ reviewRequired ? '所选验收项要求独立只读核对' : '添加一层只读核对' }}</label>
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
        <p v-if="purpose === 'verify' && supportsChecks && !checking && verifiers.length && !checkedIds.length" class="muted">本轮只核对实现，不执行工程验证命令。</p>
      </section>
    </div>
    <footer class="draft-actions">
      <div v-if="initial" class="w-full max-h-24 overflow-auto break-words" aria-live="polite">
        <strong>变更摘要 · {{ summary.join(' · ') || '沿用原配置，重新核对基线与权限' }}</strong>
        <p>{{ copy ? '新任务关联原任务，原任务保持不变。' : '保留原链接和修订历史。' }}原候选成果、证据和回执归属原修订。保存不继承通过状态或执行授权，也不会派发。</p>
      </div>
      <span role="status" :class="{ 'draft-warning': selectionHint }">
        {{ selectionHint || (busyOptions ? '正在核对执行设置…' : '已选 ' + draft.items.length + ' 项' + (readOnly ? ' · 只读执行' : ' · 确认预览后才可编辑')) }}
      </span>
      <div class="inline-actions">
        <Button type="button" variant="ghost" :disabled="busy" @click="emit('cancel')">取消</Button>
        <Button type="submit" value="save" :variant="canStart ? 'outline' : 'default'" :disabled="disabled">{{ copy ? '保存关联草稿' : initial ? '保存新修订' : '保存任务草稿' }}</Button>
        <Button v-if="canStart" type="submit" value="start" :disabled="disabled">{{ startLabel }}</Button>
      </div>
    </footer>
  </form>
</template>

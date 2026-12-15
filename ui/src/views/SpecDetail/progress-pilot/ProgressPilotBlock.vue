<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, inject, ref, useId } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { dateLabel, stages, progressLabels, validityLabels, type Validity } from '@/services/workbench'
import type { PilotSection, PilotStage } from '@/services/workbench-progress-pilot'
import {
  driftLabels,
  evidenceLabels,
  itemLabels,
  pilotView,
  sectionLabels,
  sourceLabels,
  type PilotSectionPreset,
  type PilotViewAction,
} from './progress-pilot-view'

const props = defineProps<{
  section: PilotSection
  preset?: PilotSectionPreset
  dispatch?: (action: PilotViewAction) => void
}>()
const context = inject(pilotView)!
const {
  facts, project, blocked, frFilter, expanded, compareIndex, onlyDiff,
  userOverrides, highlightAcIds, focusLinkId, prioritizedProjects, executingActionId,
} = context
const dispatch = (action: PilotViewAction) => (props.dispatch ?? context.action)(action)

// Layered filters (FR-04.2): user explicit override wins; otherwise streaming/committed OpenUI preset takes effect immediately.
const effectiveProject = computed(() =>
  userOverrides.value.project ? project.value : (props.preset?.project ?? project.value),
)
const effectiveBlocked = computed(() =>
  userOverrides.value.blocked ? blocked.value : (props.preset?.onlyBlocked ?? blocked.value),
)
const effectiveFrFilter = computed(() =>
  userOverrides.value.frFilter ? frFilter.value : (props.preset?.frId ?? frFilter.value),
)
const effectiveOnlyDiff = computed(() =>
  userOverrides.value.onlyDiff ? onlyDiff.value : (props.preset?.onlyDiff ?? onlyDiff.value),
)
const effectiveHighlightAcIds = computed(() => {
  const merged = new Set(highlightAcIds.value)
  for (const id of props.preset?.highlightAcIds ?? []) merged.add(id)
  for (const id of props.preset?.expandAcIds ?? []) merged.add(id)
  return merged
})
const effectiveExpanded = computed(() => {
  if (!props.preset?.expandAcIds?.length) return expanded.value
  const merged = new Set(expanded.value)
  for (const id of props.preset.expandAcIds) merged.add(id)
  return merged
})
const effectiveFocusLinkId = computed(() => props.preset?.focusLinkId || focusLinkId.value)
const effectivePrioritizedProjects = computed(() =>
  props.preset?.projects?.length ? props.preset.projects : prioritizedProjects.value,
)

const localOnlyUncovered = ref<boolean | undefined>(undefined)
const localOnlyDrifted = ref<boolean | undefined>(undefined)
const localOnlyOqBlocked = ref<boolean | undefined>(undefined)
const showUncovered = computed(() => localOnlyUncovered.value ?? props.preset?.onlyUncovered ?? false)
const showDrifted = computed(() => localOnlyDrifted.value ?? props.preset?.onlyDrifted ?? false)
const showOqBlocked = computed(() => localOnlyOqBlocked.value ?? props.preset?.onlyOqBlocked ?? false)

const clauseSnapshot = computed(() => facts.value?.clauses)
const shownFrs = computed(() => {
  const all = clauseSnapshot.value?.hasSourceDocument ? clauseSnapshot.value.frs : []
  const focusedSet = props.preset?.frIds?.length ? new Set(props.preset.frIds) : null
  return all.filter(fr => {
    if (focusedSet && !localOnlyUncovered.value && !localOnlyDrifted.value && !localOnlyOqBlocked.value && !focusedSet.has(fr.id)) {
      return false
    }
    if (showUncovered.value && !fr.uncovered) return false
    if (showDrifted.value && fr.drift === 'none') return false
    if (showOqBlocked.value && !fr.oqIds.length) return false
    return true
  })
})

const shown = computed(() => facts.value?.items.filter(item =>
  (!effectiveProject.value || item.projects.includes(effectiveProject.value)) &&
  (!effectiveBlocked.value || item.state !== 'passed') &&
  (!effectiveFrFilter.value || item.frIds?.includes(effectiveFrFilter.value)),
) ?? [])

const projectName = (id: string) => facts.value?.projects.find(item => item.id === id)?.label ?? id
const stageName = (stage: PilotStage) => stage.label ?? stages[stage.id as keyof typeof stages] ?? stage.id
const stageState = (state: string) => state === 'historical' ? '原范围' : progressLabels[state as keyof typeof progressLabels] ?? state
const ids = useId()
const safeCompareIndex = computed(() => {
  const length = facts.value?.comparisons.length ?? 0
  if (!length) return 0
  const idx = userOverrides.value.compareIndex ? compareIndex.value : (props.preset?.compareIndex ?? compareIndex.value)
  return idx >= 0 && idx < length ? idx : 0
})
const prior = computed(() => facts.value?.comparisons[safeCompareIndex.value])
const compareSelectOptions = computed<SingleSelectOption[]>(() =>
  (facts.value?.comparisons ?? []).map((side, index) => ({
    value: String(index),
    label: side.basis.candidate[0] || side.basis.round,
  })),
)
const previous = computed(() => new Map(prior.value?.items.map(item => [item.id, item])))
const current = computed(() => new Map(facts.value?.items.map(item => [item.id, item])))
const comparedItems = computed(() => [...new Set([...current.value.keys(), ...previous.value.keys()])])
function difference(id: string) {
  const now = current.value.get(id)
  const old = previous.value.get(id)
  if (!now) return '仅原范围'
  if (!old) return '本轮纳入'
  if ([now.state, old.state].includes('restricted')) return '原件权限待核对'
  const a = now.evidence.filter(proof => proof.state === 'available').map(proof => proof.id)
  const b = old.evidence.filter(proof => proof.state === 'available').map(proof => proof.id)
  if (a.length !== b.length || a.some(entry => !b.includes(entry))) return '凭证变化'
  return now.state === old.state && now.rule === old.rule ? '相同' : '规则或状态有变化'
}
const shownComparedItems = computed(() =>
  effectiveOnlyDiff.value ? comparedItems.value.filter(id => difference(id) !== '相同') : comparedItems.value,
)
const orderedProjects = computed(() => {
  const list = (facts.value?.projects ?? []).filter(item => !effectiveProject.value || item.id === effectiveProject.value)
  const priority = effectivePrioritizedProjects.value
  if (!priority.length) return list
  const rank = new Map(priority.map((id, idx) => [id, idx]))
  return [...list].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999))
})
const orderedDelivery = computed(() => {
  const list = (facts.value?.delivery ?? []).filter(entry => !effectiveProject.value || !entry.project || entry.project === effectiveProject.value)
  if (!effectiveFocusLinkId.value) return list
  return [...list].sort((a, b) => Number(b.link?.id === effectiveFocusLinkId.value) - Number(a.link?.id === effectiveFocusLinkId.value))
})

const confirmingLinkId = ref('')
function requestLocalAction(linkId: string, actionType: 'resume_delivery' | 'open_delivery', requiresConfirm?: boolean) {
  if (requiresConfirm && confirmingLinkId.value !== linkId) {
    confirmingLinkId.value = linkId
    return
  }
  confirmingLinkId.value = ''
  dispatch({ kind: 'execute_local_handoff', id: linkId, actionType })
}
</script>

<template>
  <section v-if="facts" class="pilot-block" :data-pilot-section="section">
    <h3 tabindex="-1">{{ sectionLabels[section] }}</h3>

    <template v-if="section === 'clauses'">
      <p v-if="!clauseSnapshot?.hasSourceDocument" class="muted">
        {{ clauseSnapshot?.notice || '当前记录无本机主规格正文，按验收矩阵与生命周期口径核对。' }}
      </p>
      <p v-else-if="!clauseSnapshot.frs.length" class="muted">
        {{ clauseSnapshot.notice || '本篇主规格未提取到标准 FR 编号。' }}
      </p>
      <template v-else>
        <div class="pilot-controls">
          <span class="muted">
            共 {{ clauseSnapshot.standardFrCount }} 条 FR · 孤立 {{ clauseSnapshot.uncoveredFrCount }} · 漂移 {{ clauseSnapshot.driftedFrCount }} · OQ 阻塞 {{ clauseSnapshot.oqBlockedFrCount }}
          </span>
          <label class="pilot-check">
            <input type="checkbox" :checked="showUncovered" @change="localOnlyUncovered = ($event.target as HTMLInputElement).checked" />
            仅看孤立 FR
          </label>
          <label class="pilot-check">
            <input type="checkbox" :checked="showDrifted" @change="localOnlyDrifted = ($event.target as HTMLInputElement).checked" />
            仅看漂移条款
          </label>
          <label class="pilot-check">
            <input type="checkbox" :checked="showOqBlocked" @change="localOnlyOqBlocked = ($event.target as HTMLInputElement).checked" />
            仅看 OQ 阻塞
          </label>
        </div>
        <p v-if="!shownFrs.length" class="muted">当前筛选条件下没有匹配的 FR 条款。</p>
        <div v-else class="pilot-table" tabindex="0" role="region" :aria-labelledby="ids + '-clauses'">
          <table>
            <caption :id="ids + '-clauses'" class="sr-only">规则条款与验收覆盖</caption>
            <thead>
              <tr>
                <th scope="col">规则</th>
                <th scope="col">覆盖与状态</th>
                <th scope="col">漂移 / OQ</th>
                <th scope="col">定位</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="fr in shownFrs" :key="fr.id" :data-highlighted="(fr.uncovered || fr.drift !== 'none' || fr.oqIds.length) ? 'true' : undefined">
                <th scope="row">
                  <code>{{ fr.id }}</code>
                  <p class="muted font-normal">{{ fr.title }}</p>
                </th>
                <td>
                  <span v-if="fr.uncovered" class="pilot-item-state" data-state="missing">无 AC 覆盖</span>
                  <span v-else>{{ fr.passedAcCount }} / {{ fr.totalAcCount }} 通过（{{ fr.acIds.join('、') }}）</span>
                </td>
                <td>
                  <span v-if="fr.drift !== 'none'" class="pilot-item-state" data-state="review">{{ driftLabels[fr.drift] }}</span>
                  <div v-if="fr.oqIds.length" class="pilot-actions">
                    <Button
                      v-for="oqId in fr.oqIds"
                      :key="oqId"
                      size="sm"
                      variant="link"
                      type="button"
                      @click="dispatch({ kind: 'open_question', id: oqId })"
                    >
                      定位 {{ oqId }}
                    </Button>
                  </div>
                  <span v-if="fr.drift === 'none' && !fr.oqIds.length" class="muted">正常</span>
                </td>
                <td>
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    @click="dispatch({ kind: 'locate_clause', id: fr.id, sectionHeading: fr.sectionHeading })"
                  >
                    定位正文
                  </Button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </template>

    <template v-else-if="section === 'matrix'">
      <p v-if="effectiveFrFilter" class="muted">
        当前按规则 <code>{{ effectiveFrFilter }}</code> 筛选验收项。
      </p>
      <p v-if="!facts.items.length" class="muted">本轮没有可核对的验收清单。</p>
      <p v-else-if="!shown.length" class="muted">当前筛选没有符合条件的验收项。</p>
      <div v-else class="pilot-table" tabindex="0" role="region" :aria-labelledby="ids + '-matrix'">
        <table>
          <caption :id="ids + '-matrix'" class="sr-only">当前轮验收证据</caption>
          <thead>
            <tr><th scope="col">验收项</th><th scope="col">工程</th><th scope="col">状态</th><th scope="col">依据</th></tr>
          </thead>
          <tbody>
            <tr
              v-for="item in shown"
              :key="item.id"
              :data-pilot-ac-row="item.id"
              :data-highlighted="effectiveHighlightAcIds.has(item.id) ? 'true' : undefined"
            >
              <th scope="row">
                <code>{{ item.id }}</code>
                <span v-if="item.frIds?.length" class="muted block font-normal">{{ item.frIds.join('、') }}</span>
              </th>
              <td>{{ item.projects.map(projectName).join('、') || '归属待核对' }}</td>
              <td><span class="pilot-item-state" :data-state="item.state">{{ itemLabels[item.state] }}</span></td>
              <td>
                <div class="pilot-actions">
                  <Button
                    size="sm" variant="ghost" type="button" :aria-expanded="effectiveExpanded.has(item.id)"
                    :aria-controls="ids + '-' + item.id" :aria-label="(effectiveExpanded.has(item.id) ? '收起' : '查看依据') + ' ' + item.id"
                    :data-pilot-focus="item.id" @click="dispatch({ kind: 'evidence', id: item.id })"
                  >{{ effectiveExpanded.has(item.id) ? '收起' : '查看依据' }}</Button>
                  <Button
                    v-if="clauseSnapshot?.hasSourceDocument && item.state !== 'restricted'"
                    size="sm"
                    variant="link"
                    type="button"
                    @click="dispatch({ kind: 'locate_clause', id: item.id, sectionHeading: item.sectionHeading })"
                  >定位正文</Button>
                </div>
                <div v-show="effectiveExpanded.has(item.id)" :id="ids + '-' + item.id" class="pilot-item-body">
                  <MarkdownReading v-if="item.rule" mode="disclosure" :source="item.rule" label="验收规则" />
                  <p class="pilot-candidate">候选 {{ facts.basis?.candidate.join('、') || '待核对' }}</p>
                  <ul v-if="item.evidence.length" class="pilot-proof-list">
                    <li v-for="proof in item.evidence" :key="proof.id">
                      <span>{{ proof.label }} · {{ evidenceLabels[proof.state] }}</span>
                      <Button v-if="proof.link" size="sm" variant="link" type="button"
                        @click="dispatch({ kind: 'open', id: proof.link!.id })">{{ proof.link.label }}</Button>
                    </li>
                  </ul>
                  <p v-else class="muted">没有当前可打开的凭证。</p>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-else-if="section === 'comparison'">
      <p v-if="facts.comparisonProblem" class="muted">{{ facts.comparisonProblem }}</p>
      <p v-if="!prior && !facts.comparisonProblem" class="muted">没有同一来源下可核对的上一轮或候选。</p>
      <p v-if="!prior && facts.comparisonProblem" class="muted">当前轮仍可查阅。</p>
      <template v-if="prior">
        <div class="pilot-controls">
          <div v-if="facts.comparisons.length > 1" class="pilot-control">
            <span>对照记录</span>
            <SingleSelect
              :model-value="String(safeCompareIndex)"
              :options="compareSelectOptions"
              size="sm"
              aria-label="对照记录"
              class="h-8 min-w-[132px] text-xs"
              @update:model-value="value => dispatch({ kind: 'compare', index: Number(value) })"
            />
          </div>
          <label class="pilot-check inline-flex items-center gap-1.5 cursor-pointer select-none">
            <Checkbox :model-value="effectiveOnlyDiff" @update:model-value="dispatch({ kind: 'toggle_diff', value: $event === true })" />
            <span>仅看差异项</span>
          </label>
          <Button v-if="effectiveOnlyDiff && shownComparedItems.length < comparedItems.length" size="sm" variant="ghost" type="button"
            @click="dispatch({ kind: 'toggle_diff', value: false })">显示全部对比项（{{ comparedItems.length }}）</Button>
        </div>
        <div class="pilot-comparison">
          <div v-if="facts.basis">
            <h4>当前轮</h4>
            <p>{{ sourceLabels[facts.basis.source] }} · {{ stageState(facts.basis.status) }}</p>
            <p>轮次 <code>{{ facts.basis.round }}</code></p>
            <p>目标版 <code>{{ facts.basis.target }}</code></p>
            <p>采用版 <code>{{ facts.basis.adopted }}</code></p>
            <p>候选 <code>{{ facts.basis.candidate.join('、') || '待核对' }}</code></p>
            <p>阶段 {{ facts.stages.map(stageName).join('、') || '待核对' }}</p>
          </div>
          <div>
            <h4>对照轮或候选</h4>
            <p>{{ sourceLabels[prior.basis.source] }} · {{ stageState(prior.basis.status) }}</p>
            <p>轮次 <code>{{ prior.basis.round }}</code></p>
            <p>目标版 <code>{{ prior.basis.target }}</code></p>
            <p>采用版 <code>{{ prior.basis.adopted }}</code></p>
            <p>候选 <code>{{ prior.basis.candidate.join('、') || '待核对' }}</code></p>
            <p>阶段 {{ prior.stages.map(stageName).join('、') || '待核对' }}</p>
            <p v-if="prior.problem" class="muted">{{ prior.problem }}</p>
            <Button v-if="prior.origin" size="sm" variant="link" type="button"
              @click="dispatch({ kind: 'open', id: prior.origin!.id })">{{ prior.origin.label }}</Button>
          </div>
        </div>
        <p v-if="comparedItems.length && !shownComparedItems.length" class="muted">当前对照范围内没有差异项，可切换查看全部对比项。</p>
        <div v-else-if="shownComparedItems.length" class="pilot-table" tabindex="0" role="region" :aria-labelledby="ids + '-compare'">
          <table>
            <caption :id="ids + '-compare'" class="sr-only">当前与原轮的验收差异</caption>
            <thead><tr><th scope="col">验收项</th><th scope="col">当前</th><th scope="col">原轮或原候选</th><th scope="col">差异</th></tr></thead>
            <tbody>
              <tr v-for="id in shownComparedItems" :key="id" :data-highlighted="difference(id) !== '相同' ? 'true' : undefined">
                <th scope="row"><code>{{ id }}</code></th>
                <td>{{ current.has(id) ? itemLabels[current.get(id)!.state] : '未纳入' }}</td>
                <td>
                  <span>{{ previous.has(id) ? itemLabels[previous.get(id)!.state] : '未纳入' }}</span>
                  <ul v-if="previous.get(id)?.evidence.length" class="pilot-proof-list">
                    <li v-for="proof in previous.get(id)?.evidence" :key="proof.id">
                      {{ proof.label }}
                      <Button v-if="proof.link" size="sm" variant="link" type="button"
                        @click="dispatch({ kind: 'open', id: proof.link!.id })">{{ proof.link.label }}</Button>
                    </li>
                  </ul>
                </td>
                <td>{{ difference(id) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </template>

    <template v-else>
      <ul v-if="facts.stages.length" class="pilot-stages">
        <li v-for="stage in facts.stages" :key="stage.id">
          <span>{{ stageName(stage) }}</span>
          <span class="muted">{{ stageState(stage.state) }}{{ stage.validity ? ' · ' + (validityLabels[stage.validity as Validity] ?? stage.validity) : '' }}</span>
        </li>
      </ul>
      <p v-if="!facts.projects.length" class="muted">参与工程待核对。</p>
      <div v-for="item in orderedProjects" :key="item.id" class="pilot-engineering">
        <div>
          <h4>{{ item.label }}</h4>
          <p v-if="shown.some(ac => ac.projects.includes(item.id))">
            {{ shown.filter(ac => ac.projects.includes(item.id)).map(ac => ac.id + ' ' + itemLabels[ac.state]).join('、') }}
          </p>
          <p v-else class="muted">当前筛选没有可归属的验收项。</p>
        </div>
        <Button v-if="!effectiveProject" size="sm" variant="outline" type="button"
          @click="dispatch({ kind: 'project', id: item.id })">聚焦 {{ item.label }}</Button>
      </div>
      <ul v-if="orderedDelivery.length" class="pilot-delivery-list">
        <li
          v-for="entry in orderedDelivery"
          :key="entry.link?.id ?? entry.label"
          :data-primary="entry.link?.id && entry.link.id === effectiveFocusLinkId ? 'true' : undefined"
        >
          <div>
            <strong>{{ entry.label }}</strong>
            <p v-if="entry.state || entry.assignee" class="muted">{{ [entry.state, entry.assignee].filter(Boolean).join(' · ') }}</p>
            <p v-if="entry.receipt" class="muted">{{ entry.receipt }}</p>
            <p v-if="entry.link && confirmingLinkId === entry.link.id && entry.localAction?.confirmSummary" class="muted">
              {{ entry.localAction.confirmSummary }}
            </p>
          </div>
          <div class="pilot-actions">
            <Button
              v-if="entry.link && entry.localAction"
              size="sm"
              variant="default"
              type="button"
              :disabled="executingActionId === entry.link.id"
              @click="requestLocalAction(entry.link.id, entry.localAction.type, entry.localAction.requiresConfirm)"
            >
              {{
                executingActionId === entry.link.id
                  ? '执行中…'
                  : confirmingLinkId === entry.link.id
                    ? '确认执行'
                    : entry.localAction.label
              }}
            </Button>
            <Button
              v-if="entry.link && confirmingLinkId === entry.link.id"
              size="sm"
              variant="ghost"
              type="button"
              @click="confirmingLinkId = ''"
            >取消</Button>
            <Button
              v-if="entry.link"
              size="sm"
              :variant="entry.link.id === effectiveFocusLinkId && !entry.localAction ? 'default' : 'outline'"
              type="button"
              @click="dispatch({ kind: 'open', id: entry.link!.id })"
            >{{ entry.link.label }}</Button>
          </div>
        </li>
      </ul>
      <p v-else class="muted">当前没有可定位的同轮 Bot 任务。</p>
      <ul v-if="facts.recommendations.length" class="pilot-proof-list">
        <li v-for="recommendation in facts.recommendations.filter(recommendation => !effectiveProject ||
          !recommendation.projects.length || recommendation.projects.includes(effectiveProject))" :key="recommendation.label + recommendation.items.join(',')">
          {{ recommendation.label }} <span v-if="recommendation.items.length" class="muted">· {{ recommendation.items.join('、') }}</span>
        </li>
      </ul>
      <p v-if="facts.basis?.readAt" class="muted">核对时间 {{ dateLabel(facts.basis.readAt) }}</p>
    </template>
  </section>
</template>

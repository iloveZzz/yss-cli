<script setup lang="ts">
import { computed, inject, useId } from 'vue'
import { Button } from '@/components/ui/button'
import { dateLabel, stages, progressLabels, validityLabels, type Validity } from '@/services/workbench'
import type { PilotSection, PilotStage } from '@/services/workbench-progress-pilot'
import { evidenceLabels, itemLabels, pilotView, sectionLabels, sourceLabels, type PilotViewAction } from './progress-pilot-view'

const props = defineProps<{ section: PilotSection; dispatch?: (action: PilotViewAction) => void }>()
const context = inject(pilotView)!
const { facts, project, blocked, expanded, compareIndex, onlyDiff, highlightAcIds, focusLinkId, prioritizedProjects } = context
const dispatch = (action: PilotViewAction) => (props.dispatch ?? context.action)(action)
const shown = computed(() => facts.value?.items.filter(item =>
  (!project.value || item.projects.includes(project.value)) && (!blocked.value || item.state !== 'passed')) ?? [])
const projectName = (id: string) => facts.value?.projects.find(item => item.id === id)?.label ?? id
const stageName = (stage: PilotStage) => stage.label ?? stages[stage.id as keyof typeof stages] ?? stage.id
const stageState = (state: string) => state === 'historical' ? '原范围' : progressLabels[state as keyof typeof progressLabels] ?? state
const ids = useId()
const safeCompareIndex = computed(() => {
  const length = facts.value?.comparisons.length ?? 0
  if (!length) return 0
  return compareIndex.value >= 0 && compareIndex.value < length ? compareIndex.value : 0
})
const prior = computed(() => facts.value?.comparisons[safeCompareIndex.value])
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
  onlyDiff.value ? comparedItems.value.filter(id => difference(id) !== '相同') : comparedItems.value,
)
const orderedProjects = computed(() => {
  const list = (facts.value?.projects ?? []).filter(item => !project.value || item.id === project.value)
  const priority = prioritizedProjects.value
  if (!priority.length) return list
  const rank = new Map(priority.map((id, idx) => [id, idx]))
  return [...list].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999))
})
const orderedDelivery = computed(() => {
  const list = (facts.value?.delivery ?? []).filter(entry => !project.value || !entry.project || entry.project === project.value)
  if (!focusLinkId.value) return list
  return [...list].sort((a, b) => Number(b.link?.id === focusLinkId.value) - Number(a.link?.id === focusLinkId.value))
})
</script>

<template>
  <section v-if="facts" class="pilot-block" :data-pilot-section="section">
    <h3 tabindex="-1">{{ sectionLabels[section] }}</h3>

    <template v-if="section === 'matrix'">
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
              :data-highlighted="highlightAcIds.has(item.id) ? 'true' : undefined"
            >
              <th scope="row"><code>{{ item.id }}</code></th>
              <td>{{ item.projects.map(projectName).join('、') || '归属待核对' }}</td>
              <td><span class="pilot-item-state" :data-state="item.state">{{ itemLabels[item.state] }}</span></td>
              <td>
                <Button
                  size="sm" variant="ghost" type="button" :aria-expanded="expanded.has(item.id)"
                  :aria-controls="ids + '-' + item.id" :aria-label="(expanded.has(item.id) ? '收起' : '查看依据') + ' ' + item.id"
                  :data-pilot-focus="item.id" @click="dispatch({ kind: 'evidence', id: item.id })"
                >{{ expanded.has(item.id) ? '收起' : '查看依据' }}</Button>
                <div v-show="expanded.has(item.id)" :id="ids + '-' + item.id" class="pilot-item-body">
                  <p v-if="item.rule">{{ item.rule }}</p>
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
          <label v-if="facts.comparisons.length > 1" class="pilot-control">
            对照记录
            <select :value="safeCompareIndex" @change="dispatch({ kind: 'compare', index: Number(($event.target as HTMLSelectElement).value) })">
              <option v-for="(side, index) in facts.comparisons" :key="index" :value="index">
                {{ side.basis.candidate[0] || side.basis.round }}
              </option>
            </select>
          </label>
          <label class="pilot-check">
            <input type="checkbox" :checked="onlyDiff" @change="dispatch({ kind: 'toggle_diff', value: ($event.target as HTMLInputElement).checked })" />
            仅看差异项
          </label>
          <Button v-if="onlyDiff && shownComparedItems.length < comparedItems.length" size="sm" variant="ghost" type="button"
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
        <Button v-if="!project" size="sm" variant="outline" type="button"
          @click="dispatch({ kind: 'project', id: item.id })">聚焦 {{ item.label }}</Button>
      </div>
      <ul v-if="orderedDelivery.length" class="pilot-delivery-list">
        <li
          v-for="entry in orderedDelivery"
          :key="entry.link?.id ?? entry.label"
          :data-primary="entry.link?.id && entry.link.id === focusLinkId ? 'true' : undefined"
        >
          <div>
            <strong>{{ entry.label }}</strong>
            <p v-if="entry.state || entry.assignee" class="muted">{{ [entry.state, entry.assignee].filter(Boolean).join(' · ') }}</p>
            <p v-if="entry.receipt" class="muted">{{ entry.receipt }}</p>
          </div>
          <Button
            v-if="entry.link"
            size="sm"
            :variant="entry.link.id === focusLinkId ? 'default' : 'outline'"
            type="button"
            @click="dispatch({ kind: 'open', id: entry.link!.id })"
          >{{ entry.link.label }}</Button>
        </li>
      </ul>
      <p v-else class="muted">当前没有可定位的同轮 Bot 任务。</p>
      <ul v-if="facts.recommendations.length" class="pilot-proof-list">
        <li v-for="recommendation in facts.recommendations.filter(recommendation => !project ||
          !recommendation.projects.length || recommendation.projects.includes(project))" :key="recommendation.label + recommendation.items.join(',')">
          {{ recommendation.label }} <span v-if="recommendation.items.length" class="muted">· {{ recommendation.items.join('、') }}</span>
        </li>
      </ul>
      <p v-if="facts.basis?.readAt" class="muted">核对时间 {{ dateLabel(facts.basis.readAt) }}</p>
    </template>
  </section>
</template>

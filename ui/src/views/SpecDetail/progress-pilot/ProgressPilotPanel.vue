<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onErrorCaptured, provide, ref, shallowRef, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { dateLabel, errorMessage, ApiError } from '@/services/workbench'
import { teamStatus } from '@/services/workbench-team'
import type { PilotLink, PilotMode, PilotResult, PilotSection, PilotSource } from '@/services/workbench-progress-pilot'
import ProgressPilotBlock from './ProgressPilotBlock.vue'
import { pilotSections, pilotView, sectionLabels, sourceLabels, type PilotViewAction } from './progress-pilot-view'
import { useProgressPilot } from './useProgressPilot'

const props = defineProps<{ source: PilotSource; specId: string }>()
const router = useRouter()
const route = useRoute()
const openUi = defineAsyncComponent(() => import('./ProgressPilotOpenUi.vue'))
const modelLabels: Record<'vue' | 'openui', string> = { vue: '固定 Vue', openui: '深化 OpenUI' }
const mode = shallowRef<PilotMode>('vue')
const project = shallowRef('')
const blocked = shallowRef(false)
const expanded = shallowRef(new Set<string>())
const compareIndex = shallowRef(0)
const onlyDiff = shallowRef(false)
const question = shallowRef('')
const ids = useId()
const main = ref<HTMLElement>()
const questionField = ref<HTMLTextAreaElement>()
const notice = shallowRef('')
const crashedResultId = shallowRef('')
const verifyingLink = shallowRef(false)
const external = shallowRef('')
const {
  api, signal, facts, current, preview, recent, lastMetrics, failureSeq,
  lastRead, error, runError, historyLoading, historyError,
  pendingId, busy, loading, historyOpen, basisUpdated, oldRequest,
  refresh, submit, checkOriginal, cancelActive, clearPrivate,
} = useProgressPilot(props.source, props.specId)

const activeBasis = computed(() => facts.value?.basis)
const roundStatus = computed(() => teamStatus[activeBasis.value?.status ?? ''] ??
  ({ unverified: '待核实', canceled: '已取消', historical: '原轮', unmarked: '未记录' } as Record<string, string>)[activeBasis.value?.status ?? ''] ?? '待核对')
const currentPlan = computed(() => current.value?.basisKey === facts.value?.basisKey && current.value?.mode === mode.value
  ? current.value?.plan : undefined)
const establishedOpenUi = computed(() =>
  current.value?.mode === 'openui' && current.value.basisKey === facts.value?.basisKey &&
  !!current.value.plan?.openui && current.value.id !== crashedResultId.value
    ? current.value : undefined,
)
const navSections = computed<PilotSection[]>(() => {
  if (mode.value === 'vue') return pilotSections
  return establishedOpenUi.value?.plan?.sections ?? pilotSections
})
const highlightAcIds = computed(() => {
  const blocks = establishedOpenUi.value?.plan?.blocks ?? []
  const idsSet = new Set<string>()
  for (const block of blocks) {
    if (block.type === 'AcEvidenceMatrix') {
      for (const id of block.highlightAcIds ?? []) idsSet.add(id)
      for (const id of block.expandAcIds ?? []) idsSet.add(id)
    } else if (block.type === 'SummaryCallout') {
      for (const id of block.acIds ?? []) idsSet.add(id)
    }
  }
  return idsSet
})
const focusLinkId = computed(() => {
  const block = establishedOpenUi.value?.plan?.blocks?.find(entry => entry.type === 'EngineeringHandoff')
  return block?.focusLinkId ?? ''
})
const prioritizedProjects = computed(() => {
  const block = establishedOpenUi.value?.plan?.blocks?.find(entry => entry.type === 'EngineeringHandoff')
  return block?.projects ?? []
})
const allowSuggestions = computed(() =>
  !busy.value &&
  !basisUpdated.value &&
  !current.value?.hidden &&
  facts.value?.state === 'ready' &&
  !facts.value.items.some(item => item.state === 'restricted'),
)
const activeHistory = computed(() => typeof route.query.analysis === 'string' ? route.query.analysis : '')
const directHistory = shallowRef<PilotResult>()
const historical = computed(() => recent.value.find(item => item.id === activeHistory.value) ?? directHistory.value)
const historyGroups = computed(() => [...new Set(recent.value.map(item => item.basis.round))].map(round => ({
  round, items: recent.value.filter(item => item.basis.round === round)
})))
const generationStatus = computed(() => notice.value || runError.value ||
  (oldRequest.value ? '依据已更新。原请求的结果归原轮，可按更新后的事实重新研判。'
    : basisUpdated.value ? '依据已更新。可以按当前事实重新研判。' : ''))

function selectMode(value: PilotMode) {
  if (mode.value !== value && busy.value) {
    cancelActive()
  }
  mode.value = value
  notice.value = ''
}

function goHistory(value: string | undefined) {
  historyOpen.value = value !== undefined
  void router.replace({ query: { ...route.query, analysis: value || undefined } })
}

watch(activeHistory, value => { if (value) historyOpen.value = true }, { immediate: true })
watch([activeHistory, () => facts.value?.basisKey, historyLoading], async ([id, basis, waiting], _previous, cleanup) => {
  directHistory.value = undefined
  if (waiting || !id || !basis || recent.value.some(item => item.id === id) || !/^[0-9a-f]{32}$/.test(id)) return
  const read = new AbortController()
  cleanup(() => read.abort())
  try {
    const record = await api.run(id, AbortSignal.any([signal, read.signal]))
    if (!read.signal.aborted && record.state === 'complete') directHistory.value = record.result
  } catch { /* A direct link follows the same visible scope as the list. */ }
}, { immediate: true })

function rendererFailure() {
  if (mode.value === 'vue') return
  if (current.value?.id) crashedResultId.value = current.value.id
  mode.value = 'vue'
  notice.value = '生成视图渲染异常，已返回本轮固定视图。可以继续查看依据或重试。'
}

onErrorCaptured(() => {
  if (mode.value === 'vue') return
  rendererFailure()
  return false
})

// Terminal generation failure recovery strictly follows OQ-5:
// keep established OpenUI view on follow-up failure; auto-fallback to fixed Vue if no established view exists yet.
watch(failureSeq, () => {
  if (mode.value !== 'openui') return
  if (establishedOpenUi.value) {
    notice.value = '本次研判未完成，已保留当前视图。可以重试或切回固定 Vue。'
  } else {
    mode.value = 'vue'
    notice.value = '本次研判未完成，已返回本轮固定视图。可以查看当前事实或切回深化 OpenUI 重试。'
  }
})

async function open(link: PilotLink, result?: PilotResult) {
  if (!facts.value || verifyingLink.value) return
  const basis = result?.basisKey ?? facts.value.basisKey
  verifyingLink.value = true
  notice.value = ''
  external.value = ''
  try {
    const target = await api.open(link.id, basis, result?.id, signal)
    if (signal.aborted) return
    if ('url' in target) {
      const url = new URL(target.url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('原件地址无法核对。')
      external.value = url.href
      await nextTick()
      main.value?.querySelector<HTMLAnchorElement>('[data-pilot-original-link]')?.click()
      return
    }
    if (!/^\/(?:specs(?:\/team)?\/[^/]+|jobs)$/.test(target.path)) throw new Error('原入口无法核对。')
    await router.push({ path: target.path, query: target.query })
  } catch (cause) {
    if (!signal.aborted) {
      notice.value = errorMessage(cause)
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) clearPrivate()
      void refresh()
    }
  } finally { verifyingLink.value = false }
}

async function focusAcItem(id: string) {
  const item = facts.value?.items.find(entry => entry.id === id)
  if (!item || item.state === 'restricted') return
  if (project.value && !item.projects.includes(project.value)) project.value = ''
  if (blocked.value && item.state === 'passed') blocked.value = false
  if (!expanded.value.has(id)) {
    const next = new Set(expanded.value)
    next.add(id)
    expanded.value = next
  }
  await nextTick()
  const button = Array.from(main.value?.querySelectorAll<HTMLElement>('[data-pilot-focus]') ?? [])
    .find(el => el.dataset.pilotFocus === id)
  button?.scrollIntoView({ block: 'nearest' })
  button?.focus({ preventScroll: true })
}

function action(value: PilotViewAction) {
  if (value.kind === 'open') {
    void open({ id: value.id, label: '' })
  } else if (value.kind === 'project' && facts.value?.projects.some(item => item.id === value.id)) {
    project.value = value.id
    questionField.value?.focus({ preventScroll: true })
  } else if (value.kind === 'evidence' && facts.value?.items.some(item => item.id === value.id)) {
    const next = new Set(expanded.value)
    if (next.has(value.id)) next.delete(value.id)
    else next.add(value.id)
    expanded.value = next
  } else if (value.kind === 'focus_ac') {
    void focusAcItem(value.id)
  } else if (value.kind === 'compare') {
    const max = facts.value?.comparisons.length ?? 0
    if (value.index >= 0 && value.index < max) compareIndex.value = value.index
  } else if (value.kind === 'toggle_diff') {
    onlyDiff.value = value.value
  } else if (value.kind === 'suggestion') {
    question.value = value.text
    notice.value = '已将追问建议填入问题输入框，请核对后手动提交。'
    void nextTick(() => questionField.value?.focus({ preventScroll: true }))
  }
}

provide(pilotView, {
  facts, project, blocked, expanded, compareIndex, onlyDiff,
  highlightAcIds, focusLinkId, prioritizedProjects, allowSuggestions, action,
})

function ask() {
  notice.value = ''
  void submit(question.value, mode.value)
}

function rerun() {
  question.value ||= current.value?.question ?? ''
  ask()
}

function resetAllFacts() {
  project.value = ''
  blocked.value = false
  onlyDiff.value = false
  selectMode('vue')
}

watch(() => facts.value?.basisKey, (next, prev) => {
  if (prev && next && next !== prev) notice.value = ''
  external.value = ''
  if (!facts.value?.projects.some(item => item.id === project.value)) project.value = ''
  const compareLen = facts.value?.comparisons.length ?? 0
  if (!compareLen || compareIndex.value >= compareLen) compareIndex.value = 0
})
watch(() => facts.value?.basis?.round, (round, previous) => {
  if (previous && round !== previous) {
    expanded.value = new Set()
    onlyDiff.value = false
    compareIndex.value = 0
  }
})

// Conflict precedence on follow-up commit (FR-E04.2):
// explicit new presets apply once; unspecified user controls remain intact; expandAcIds union with visible expanded ACs.
watch(() => current.value?.id, async () => {
  const plan = currentPlan.value
  if (!plan) return
  if (plan.project && facts.value?.projects.some(item => item.id === plan.project)) {
    project.value = plan.project
  }
  const blocks = plan.blocks ?? []
  const matrixBlock = blocks.find(block => block.type === 'AcEvidenceMatrix')
  if (matrixBlock?.onlyBlocked !== undefined) blocked.value = matrixBlock.onlyBlocked
  const compareBlock = blocks.find(block => block.type === 'RoundDiffPanel')
  const summaryBlock = blocks.find(block => block.type === 'SummaryCallout')
  const nextCompare = compareBlock?.compareIndex ?? summaryBlock?.compareIndex
  if (nextCompare !== undefined && nextCompare >= 0 && nextCompare < (facts.value?.comparisons.length ?? 0)) {
    compareIndex.value = nextCompare
  }
  if (compareBlock?.onlyDiff !== undefined) onlyDiff.value = compareBlock.onlyDiff

  const expandTargets = matrixBlock?.expandAcIds ?? []
  if (expandTargets.length) {
    const next = new Set(expanded.value)
    for (const id of expandTargets) {
      if (facts.value?.items.some(item => item.id === id && item.state !== 'restricted')) next.add(id)
    }
    expanded.value = next
    const firstTarget = expandTargets[0]
    if (firstTarget && document.activeElement !== questionField.value) {
      await nextTick()
      const row = Array.from(main.value?.querySelectorAll<HTMLElement>('[data-pilot-ac-row]') ?? [])
        .find(el => el.dataset.pilotAcRow === firstTarget)
      row?.scrollIntoView({ block: 'nearest' })
    }
  }
})

watch(navSections, async (_next, _previous, cleanup) => {
  const selected = document.activeElement
  const focused = selected instanceof HTMLElement && main.value?.contains(selected) && selected.dataset.pilotFocus ? selected : undefined
  const anchor = focused ?? Array.from(main.value?.querySelectorAll<HTMLElement>('[data-pilot-focus][aria-expanded=true]') ?? [])
    .find(element => element.getBoundingClientRect().top >= 0 && element.getBoundingClientRect().bottom <= window.innerHeight)
  if (!anchor) return
  const id = anchor.dataset.pilotFocus
  const top = anchor.getBoundingClientRect().top
  const basis = facts.value?.basisKey
  let stale = false
  cleanup(() => { stale = true })
  await nextTick()
  if (stale || basis !== facts.value?.basisKey) return
  const restored = Array.from(main.value?.querySelectorAll<HTMLElement>('[data-pilot-focus]') ?? [])
    .find(element => element.dataset.pilotFocus === id)
  if (focused) restored?.focus({ preventScroll: true })
  if (restored) window.scrollBy({ top: restored.getBoundingClientRect().top - top, behavior: 'instant' })
}, { flush: 'pre' })
</script>

<template>
  <section ref="main" class="pilot-panel" :data-mode="mode" :data-basis="facts?.basisKey">
    <header class="pilot-header">
      <div>
        <h2>下一步与依据</h2>
        <p v-if="facts" class="muted">{{ facts.title }}</p>
      </div>
      <div class="pilot-actions">
        <Button v-if="facts" size="sm" type="button" variant="outline" @click="goHistory(historyOpen ? undefined : '')">
          {{ historyOpen ? '返回当前事实' : '个人研判历史' }}
        </Button>
        <Button size="sm" type="button" variant="outline" :disabled="loading" @click="refresh">刷新事实</Button>
      </div>
    </header>

    <p v-if="loading" class="muted">正在读取当前轮…</p>
    <p v-if="error" role="status" class="pilot-notice">{{ error }}<span v-if="lastRead"> 上次核对 {{ dateLabel(lastRead) }}。</span></p>
    <template v-if="facts">
      <div v-if="activeBasis" class="pilot-context">
        <dl>
          <div><dt>权威来源</dt><dd>{{ sourceLabels[activeBasis.source] }}</dd></div>
          <div><dt>轮次</dt><dd><code>{{ activeBasis.round }}</code></dd></div>
          <div><dt>目标版</dt><dd><code>{{ activeBasis.target || '待核对' }}</code></dd></div>
          <div><dt>采用版</dt><dd><code>{{ activeBasis.adopted || '待核对' }}</code></dd></div>
          <div><dt>执行终点</dt><dd>{{ activeBasis.endpoint || '待明确' }}</dd></div>
          <div><dt>轮次状态</dt><dd>{{ roundStatus }}</dd></div>
          <div><dt>相关候选</dt><dd><code>{{ activeBasis.candidate.join('、') || '待核对' }}</code></dd></div>
          <div><dt>验收覆盖</dt><dd>{{ facts.coverage ? facts.coverage.passed + ' / ' + facts.coverage.total : '覆盖待核对' }}</dd></div>
          <div><dt>核对时间</dt><dd>{{ dateLabel(facts.readAt) }}</dd></div>
          <div v-if="activeBasis.revision"><dt>原修订</dt><dd><code>{{ activeBasis.revision }}</code></dd></div>
        </dl>
      </div>
      <p v-if="facts.state === 'unopened'" class="pilot-notice">尚未开轮。可以查看原生命周期。</p>
      <p v-else-if="facts.state !== 'ready' || facts.problem" class="pilot-notice">
        {{ facts.problem || (facts.state === 'conflict' ? '本轮范围有冲突。' : '当前无法确认有效轮次。') }}
      </p>
      <div v-if="facts.original || external" class="pilot-actions">
        <Button v-if="facts.original" size="sm" type="button" variant="link" :disabled="verifyingLink" @click="open(facts.original)">{{ facts.original.label }}</Button>
        <a v-if="external" :href="external" data-pilot-original-link target="_blank" rel="noopener noreferrer" class="underline">打开已核对的凭证原件</a>
      </div>
      <p role="status" class="pilot-status" :class="{ 'pilot-notice': generationStatus }">{{ generationStatus }}</p>

      <section v-if="historyOpen" class="pilot-block" aria-label="个人研判历史">
        <h3>个人研判历史</h3>
        <p v-if="historyLoading && !recent.length" class="muted">正在核对可读记录…</p>
        <p v-if="historyError" class="pilot-notice">{{ historyError }}</p>
        <template v-if="historical">
          <Button size="sm" variant="ghost" @click="goHistory('')">返回轮次列表</Button>
          <h4>{{ historical.question || '本轮个人研判' }}</h4>
          <p>{{ sourceLabels[historical.basis.source] }} · {{ dateLabel(historical.basis.readAt) }}</p>
          <p>原轮 <code>{{ historical.basis.round }}</code></p>
          <p>采用版 <code>{{ historical.basis.adopted }}</code></p>
          <p>候选 <code>{{ historical.basis.candidate.join('、') || '待核对' }}</code></p>
          <p v-if="historical.hidden" class="pilot-notice">部分结论或原凭证因访问范围变化已收起。</p>
          <ul class="pilot-proof-list">
            <li v-for="(finding, index) in historical.findings" :key="index">
              {{ finding.text }}
              <Button v-for="proof in finding.evidence.filter(item => item.link)" :key="proof.id" size="sm" variant="link"
                @click="open(proof.link!, historical)">{{ proof.label }}</Button>
            </li>
          </ul>
        </template>
        <template v-else>
          <p v-if="activeHistory && !historyLoading && !historyError" class="muted">当前无法查阅该研判记录。</p>
          <p v-else-if="!recent.length && !historyLoading && !historyError" class="muted">暂无可读的个人研判。</p>
          <div v-for="group in historyGroups" :key="group.round" class="pilot-history-group">
            <h4>轮次 <code>{{ group.round }}</code></h4>
            <ul class="pilot-proof-list">
              <li v-for="item in group.items" :key="item.id">
                <Button size="sm" variant="link" @click="goHistory(item.id)">{{ item.question || '本轮个人研判' }}</Button>
                <span class="muted">{{ dateLabel(item.createdAt) }}</span>
              </li>
            </ul>
          </div>
        </template>
      </section>

      <template v-else-if="activeBasis && facts.state !== 'unopened'">
        <form v-if="facts.generation" class="pilot-form" @submit.prevent="ask">
          <div class="pilot-controls">
            <div class="pilot-control">
              <label :for="ids + '-mode'">研判视图</label>
              <select :id="ids + '-mode'" :value="mode" @change="selectMode(($event.target as HTMLSelectElement).value as PilotMode)">
                <option v-for="(label, key) in modelLabels" :key="key" :value="key">{{ label }}</option>
              </select>
            </div>
            <div class="pilot-control">
              <label :for="ids + '-project'">工程</label>
              <select :id="ids + '-project'" v-model="project"><option value="">全部工程</option>
                <option v-for="item in facts.projects" :key="item.id" :value="item.id">{{ item.label }}</option>
              </select>
            </div>
            <label class="pilot-check"><input v-model="blocked" type="checkbox" /> 只看待处理</label>
            <Button v-if="project || blocked || onlyDiff || currentPlan" size="sm" variant="ghost" type="button"
              @click="resetAllFacts">查看全部本轮事实</Button>
          </div>
          <label :for="ids + '-question'" class="font-medium">研判问题</label>
          <textarea :id="ids + '-question'" ref="questionField" v-model="question" rows="2" maxlength="600" required
            :aria-describedby="ids + '-hint'" placeholder="为什么还不能验收？" />
          <p :id="ids + '-hint'" class="muted">提交后，已配置只读模型按问题编排视图与受控参数；正文事实与原入口均由工作台实时核验。</p>
          <div class="pilot-actions">
            <Button type="submit" size="sm" :disabled="busy || !question.trim()" :aria-busy="busy">
              {{ busy ? '研判中…' : current ? '继续追问' : '开始研判' }}
            </Button>
            <Button v-if="basisUpdated || oldRequest || (runError && !busy)" type="button" size="sm" variant="outline"
              :disabled="!question.trim() && !current?.question" @click="rerun">{{ runError && !basisUpdated && !oldRequest ? '重试' : '重新研判' }}</Button>
            <Button v-if="mode === 'openui' && runError && !busy" type="button" size="sm" variant="ghost" @click="selectMode('vue')">切回固定 Vue</Button>
            <Button v-if="mode === 'vue' && notice.includes('已返回本轮固定视图')" type="button" size="sm" variant="ghost" @click="selectMode('openui')">切回深化 OpenUI</Button>
            <Button v-if="pendingId && !busy && !oldRequest" type="button" size="sm" variant="outline" @click="checkOriginal">核对原请求</Button>
          </div>
        </form>

        <details v-if="lastMetrics" class="pilot-metrics">
          <summary>研判观测指标</summary>
          <dl>
            <div><dt>模型</dt><dd><code>{{ lastMetrics.provider }} / {{ lastMetrics.id }}</code></dd></div>
            <div><dt>累计总耗时</dt><dd>{{ lastMetrics.durationMs }} ms</dd></div>
            <div><dt>首个可读时点</dt><dd>{{ lastMetrics.firstReadableMs != null ? lastMetrics.firstReadableMs + ' ms' : '未确立' }}</dd></div>
            <div>
              <dt>累计输出 Token</dt>
              <dd>{{ lastMetrics.outputTokens != null ? lastMetrics.outputTokens : (lastMetrics.outputTokensReason || '未返回') }}</dd>
            </div>
            <div><dt>调用次数 / 自纠错</dt><dd>{{ lastMetrics.attempts ?? 1 }} 次 · {{ lastMetrics.selfCorrected ? '已自纠错' : '首次通过或未纠错' }}</dd></div>
            <div><dt>降级回退</dt><dd>{{ lastMetrics.fallback ? '是' : '否' }}</dd></div>
          </dl>
        </details>

        <div v-if="current" class="pilot-result">
          <h3>{{ basisUpdated ? '原研判结论' : '研判结论' }}</h3>
          <p v-if="current.question">{{ current.question }}</p>
          <p v-if="basisUpdated" class="muted">原采用版 <code>{{ current.basis.adopted }}</code> · {{ dateLabel(current.basis.readAt) }}</p>
          <p v-if="current.hidden" class="pilot-notice">访问范围已变化，部分结论和引用已收起。</p>
          <ul class="pilot-proof-list">
            <li v-for="(finding, index) in current.findings" :key="index">
              {{ finding.text }}
              <Button v-for="proof in finding.evidence.filter(item => item.link)" :key="proof.id" size="sm" variant="link"
                @click="open(proof.link!, current)">{{ proof.label }}</Button>
            </li>
          </ul>
        </div>

        <nav class="pilot-actions pilot-section-links" aria-label="研判区块">
          <Button v-for="section in navSections" :key="section" type="button" size="sm" variant="ghost"
            @click="main?.querySelector<HTMLElement>('[data-pilot-section=' + section + '] h3')?.focus()">{{ sectionLabels[section] }}</Button>
        </nav>

        <template v-if="mode === 'openui'">
          <component
            v-if="establishedOpenUi"
            :is="openUi"
            :program="establishedOpenUi.plan!.openui!"
            :basis-key="facts.basisKey"
            :streaming="false"
            :can-merge="true"
            @failure="rendererFailure"
            @action="action"
          />
          <template v-else>
            <div v-if="busy && preview?.openui" class="pilot-preview" aria-live="polite">
              <p class="muted">正在逐步核验并生成视图，下列基础事实保持可读…</p>
              <component
                :is="openUi"
                :program="preview.openui"
                :basis-key="facts.basisKey"
                :streaming="true"
                :can-merge="false"
                @failure="() => {}"
                @action="action"
              />
            </div>
            <div class="pilot-blocks">
              <ProgressPilotBlock v-for="section in pilotSections" :key="section" :section="section" />
            </div>
          </template>
        </template>
        <div v-else class="pilot-blocks">
          <ProgressPilotBlock v-for="section in pilotSections" :key="section" :section="section" />
        </div>
      </template>
    </template>
  </section>
</template>

<style src="./progress-pilot.css"></style>

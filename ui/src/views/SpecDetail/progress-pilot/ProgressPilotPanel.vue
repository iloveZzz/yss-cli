<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onErrorCaptured, provide, ref, shallowRef, useId, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Button } from '@/components/ui/button'
import { dateLabel, errorMessage, ApiError } from '@/services/workbench'
import { teamStatus } from '@/services/workbench-team'
import type { PilotLink, PilotMode, PilotResult, PilotSource } from '@/services/workbench-progress-pilot'
import ProgressPilotBlock from './ProgressPilotBlock.vue'
import { pilotSections, pilotView, sectionLabels, sourceLabels, type PilotViewAction } from './progress-pilot-view'
import { useProgressPilot } from './useProgressPilot'

const props = defineProps<{ source: PilotSource; specId: string }>()
const router = useRouter()
const route = useRoute()
const openUi = defineAsyncComponent(() => import('./ProgressPilotOpenUi.vue'))
const a2ui = defineAsyncComponent(() => import('./ProgressPilotA2ui.vue'))
const modelLabels = { vue: '固定 Vue', openui: 'OpenUI 试点', a2ui: 'A2UI 对照' }
const mode = shallowRef<PilotMode>('vue')
const project = shallowRef('')
const blocked = shallowRef(false)
const expanded = shallowRef(new Set<string>())
const question = shallowRef('')
const ids = useId()
const main = ref<HTMLElement>()
const questionField = ref<HTMLTextAreaElement>()
const notice = shallowRef('')
const verifyingLink = shallowRef(false)
const external = shallowRef('')
const {
  api, signal, facts, current, preview, recent, lastRead, error, runError, historyLoading, historyError,
  pendingId, busy, loading, historyOpen, basisUpdated, oldRequest, refresh, submit, checkOriginal, clearPrivate
} = useProgressPilot(props.source, props.specId)
const activeBasis = computed(() => facts.value?.basis)
const roundStatus = computed(() => teamStatus[activeBasis.value?.status ?? ''] ??
  ({ unverified: '待核实', canceled: '已取消', historical: '原轮', unmarked: '未记录' } as Record<string, string>)[activeBasis.value?.status ?? ''] ?? '待核对')
const currentPlan = computed(() => current.value?.basisKey === facts.value?.basisKey && current.value?.mode === mode.value
  ? current.value?.plan : undefined)
const layout = computed(() => currentPlan.value?.sections ?? (busy.value ? preview.value?.sections : undefined) ?? pilotSections)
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
  mode.value = 'vue'
  notice.value = '生成视图未完成，已返回本轮固定视图。可以继续查看依据或重试。'
}
onErrorCaptured(() => {
  if (mode.value === 'vue') return
  rendererFailure()
  return false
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
      // The authorization check precedes external navigation in each renderer.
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

function action(value: PilotViewAction) {
  if (value.kind === 'open') {
    // The service validates this exact link against the current authorized basis.
    void open({ id: value.id, label: '' })
  } else if (value.kind === 'project' && facts.value?.projects.some(item => item.id === value.id)) {
    project.value = value.id
    questionField.value?.focus({ preventScroll: true })
  } else if (value.kind === 'evidence' && facts.value?.items.some(item => item.id === value.id)) {
    const next = new Set(expanded.value)
    if (next.has(value.id)) next.delete(value.id)
    else next.add(value.id)
    expanded.value = next
  }
}
provide(pilotView, { facts, project, blocked, expanded, action })

function ask() {
  notice.value = ''
  void submit(question.value, mode.value)
}
function rerun() {
  question.value ||= current.value?.question ?? ''
  ask()
}

watch(() => facts.value?.basisKey, () => {
  external.value = ''
  if (!facts.value?.projects.some(item => item.id === project.value)) project.value = ''
})
watch(() => facts.value?.basis?.round, (round, previous) => {
  if (previous && round !== previous) expanded.value = new Set()
})
watch(() => current.value?.id, () => {
  const plan = currentPlan.value
  if (plan?.project) project.value = plan.project
})
watch(layout, async (_next, _previous, cleanup) => {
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
              <select :id="ids + '-mode'" :value="mode" :disabled="busy" @change="selectMode(($event.target as HTMLSelectElement).value as PilotMode)">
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
            <Button v-if="project || blocked || currentPlan" size="sm" variant="ghost" type="button"
              @click="project = ''; blocked = false; selectMode('vue')">查看全部本轮事实</Button>
          </div>
          <label :for="ids + '-question'" class="font-medium">研判问题</label>
          <textarea :id="ids + '-question'" ref="questionField" v-model="question" rows="2" maxlength="600" required
            :aria-describedby="ids + '-hint'" placeholder="为什么还不能验收？" />
          <p :id="ids + '-hint'" class="muted">提交后，已配置模型依据问题和可见范围安排视图。原件在工作台内查阅。</p>
          <div class="pilot-actions">
            <Button type="submit" size="sm" :disabled="busy || !question.trim()" :aria-busy="busy">
              {{ busy ? '研判中…' : current ? '继续追问' : '开始研判' }}
            </Button>
            <Button v-if="basisUpdated || oldRequest" type="button" size="sm" variant="outline"
              :disabled="!question.trim() && !current?.question" @click="rerun">重新研判</Button>
            <Button v-if="pendingId && !busy && !oldRequest" type="button" size="sm" variant="outline" @click="checkOriginal">核对原请求</Button>
          </div>
        </form>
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
          <Button v-for="section in layout" :key="section" type="button" size="sm" variant="ghost"
            @click="main?.querySelector<HTMLElement>('[data-pilot-section=' + section + '] h3')?.focus()">{{ sectionLabels[section] }}</Button>
        </nav>
        <component v-if="mode !== 'vue'" :is="mode === 'openui' ? openUi : a2ui" :sections="layout" :basis-key="facts.basisKey"
          :streaming="busy && !!preview && !currentPlan" @failure="rendererFailure" @action="action" />
        <div v-else class="pilot-blocks">
          <ProgressPilotBlock v-for="section in pilotSections" :key="section" :section="section" />
        </div>
      </template>
    </template>
  </section>
</template>

<style src="./progress-pilot.css"></style>

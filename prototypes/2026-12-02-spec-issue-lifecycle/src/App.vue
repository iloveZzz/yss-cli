<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import {
  Archive, CircleCheck, CircleDot, ClipboardList, History,
  LayoutDashboard, Link2, RefreshCw, ShieldCheck, Sparkles, TriangleAlert, UserRoundPen,
} from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import FeltIcon from './FeltIcon.vue'
import OriginalIssueLink from './OriginalIssueLink.vue'
import LegacyBranchSync from './LegacyBranchSync.vue'
import StageEvidencePanel from './StageEvidencePanel.vue'
import WorkbenchEntries, { type EntryPage } from './WorkbenchEntries.vue'
import IssueDialog, { type DialogMode } from './IssueDialog.vue'
import { findIssueSourceByKey } from './issueSources'
import { stageEvidence, stageStatusLabels } from './stageEvidence'
import {
  authorizeWork, bindIssue, canStartSharedRound, createDemo, evidenceDisplay, evidenceInputs, hasDrift, logLateResult,
  phaseNames, publishBranchProgress, pullBranchProgress, reconcile, recordDecision, recordLocalProgress,
  refresh, scenarios, setEnvironmentTarget, specVersions, startNextRound, targetLabels,
  type Decision, type Scenario,
} from './model'

const scene = shallowRef<Scenario>('initialize')
const state = ref(createDemo(scene.value))
const unknownScene = shallowRef(false)
const dialogMode = shallowRef<DialogMode>('issue')
const dialogOpen = shallowRef(false)
type WorkbenchPage = EntryPage | 'detail'

const specPath = 'docs/spec/contact-export.md'
const detailTabs = [
  { id: 'overview', label: '规格' }, { id: 'content', label: '待确认事项' },
  { id: 'lifecycle', label: '生命周期' }, { id: 'resources', label: '关联资源' },
  { id: 'development', label: '研发关联' }, { id: 'history', label: '变更历史' },
  { id: 'settings', label: '设置' },
] as const
type DetailTab = typeof detailTabs[number]['id']

const page = shallowRef<WorkbenchPage>('detail')
const detailTab = shallowRef<DetailTab>('lifecycle')
const selectedStage = shallowRef('specification')
const copyNotice = shallowRef('')
const inspectingHistoricalSpec = shallowRef(false)
const originalKey = new URLSearchParams(window.location.search).get('original')
const originalIssue = findIssueSourceByKey(originalKey)
const navigation = [
  { page: 'home', label: '工作台', icon: LayoutDashboard },
  { page: 'projects', label: '产品与工程', icon: UserRoundPen },
  { page: 'specs', label: '规格管理', icon: ClipboardList },
  { page: 'issues', label: 'Issues', icon: CircleDot },
  { page: 'agent', label: 'AI Agent', icon: Sparkles },
] as const
const currentNavigation = computed(() => page.value === 'detail' ? 'specs' : page.value)
let trigger: HTMLElement | null = null

const round = computed(() => state.value.current)
const specRound = computed(() => (inspectingHistoricalSpec.value && state.value.previous) || round.value)
const firstStart = computed(() => canStartSharedRound(round.value))
const contentStatus = computed(() => scene.value === 'initialize' || scene.value === 'handoff' ? '已确认' : '草稿')
const targetLabel = computed(() => firstStart.value && round.value.target === 'pending' ? '未设置本轮目标' : targetLabels[round.value.target])
const drift = computed(() => hasDrift(state.value))
const currentPhase = computed(() => phaseNames[round.value.phase])
const terminal = computed(() => round.value.phase === 'done' || round.value.phase === 'canceled')
const evidence = computed(() => evidenceDisplay[state.value.observed])
const issueName = computed(() => round.value.issue ? `产品规格 ${round.value.issue}` : '本机进度')
const workbenchTitle = computed(() => round.value.issue ? '远程工单' : firstStart.value ? '尚未开始共享' : '本机进度')
const nextAction = computed(() => {
  if (firstStart.value) return '核对范围并授权推进'
  if (round.value.target === 'pending') return '明确完成终点，核对已授权的步骤'
  if (round.value.target === 'handoff') return '核实规格交接凭据'
  return round.value.phase === 'todo' ? '核对本轮候选和检查凭据' : '核对预发布环境验收'
})
const awaitingTarget = computed(() => !!round.value.issue && !terminal.value && round.value.target === 'pending')
const verifiedStepCount = computed(() => round.value.steps?.filter(step => step.status === 'verified').length ?? 0)
const showHandoffEvidence = computed(() => !!round.value.issue && !terminal.value && round.value.target === 'handoff')
const showEnvironmentEvidence = computed(() =>
  scene.value === 'evidence' || scene.value === 'drift' ||
  (scene.value === 'initialize' && !!round.value.steps && round.value.phase !== 'canceled'),
)
const stages = computed(() => stageEvidence(state.value))
const verifiedStageCount = computed(() => stages.value.filter(stage => stage.status === 'verified').length)
const applicableStageCount = computed(() => stages.value.filter(stage => stage.status !== 'excluded').length)
const completionText = computed(() => `已核实 ${verifiedStageCount.value} / ${applicableStageCount.value} 项`)
const completionPercent = computed(() => (verifiedStageCount.value / applicableStageCount.value) * 100)

const attention = computed(() => {
  if (state.value.receiptPending) return {
    title: '结果待核对',
    detail: '首次写入未返回回执。核对原操作后再继续处理。',
  }
  if (drift.value) return {
    title: '平台状态有变化',
    detail: '工单已在平台关闭，最近核对结果仍为待验收。请核对差异后再更新此范围。',
  }
  if (state.value.hold) return {
    title: '人工退回',
    detail: state.value.hold,
  }
  if (awaitingTarget.value) return {
    title: '完成终点待明确',
    detail: '已授权的步骤可以继续核对，本轮在终点明确后按其要求结案。',
  }
  if (state.value.observed === 'unavailable' || state.value.observed === 'invalid') return {
    title: evidence.value.title,
    detail: evidence.value.detail,
  }
  return null
})

function resetScenario() {
  state.value = createDemo(scene.value)
  const initialStages: Partial<Record<Scenario, string>> = {
    bind: 'research', initialize: 'implementation', handoff: 'handoff',
  }
  selectedStage.value = initialStages[scene.value] ?? 'verification'
  dialogOpen.value = false
  inspectingHistoricalSpec.value = false
}

function readHash() {
  const raw = window.location.hash.slice(1)
  const id = raw ? raw.replace(/^scene=/, '') : 'initialize'
  const found = scenarios.find(item => item.id === id)
  unknownScene.value = !found
  if (found) {
    scene.value = found.id
    resetScenario()
  }
}

function selectScenario(value: unknown) {
  const found = scenarios.find(item => item.id === value)
  if (found) window.location.hash = `scene=${found.id}`
}

function chooseEvidence(value: unknown) {
  const input = evidenceInputs.find(item => item.id === value)
  if (input) state.value.evidence = input.id
}

async function specifyEnvironmentTarget() {
  setEnvironmentTarget(state.value)
  await nextTick()
  document.getElementById('evidence-input')?.focus()
}

function supplyHandoffEvidence() {
  state.value.evidence = 'valid'
  state.value.notice = '已提供规格交接记录，等待核实。'
}

async function copySpecPath() {
  try {
    await navigator.clipboard.writeText(specPath)
    copyNotice.value = '路径已复制'
  } catch {
    copyNotice.value = '复制失败，可选择来源路径复制。'
  }
}

function focusSection(id: string) {
  const section = document.getElementById(id)
  section?.focus({ preventScroll: true })
  section?.scrollIntoView({ block: 'start' })
}

async function navigate(destination: WorkbenchPage) {
  page.value = destination
  await nextTick()
  focusSection('page-title')
}

function openSpec(historical = false) {
  copyNotice.value = ''
  inspectingHistoricalSpec.value = historical
  detailTab.value = 'overview'
  return navigate('detail')
}

async function enterLifecycle(historical = false) {
  detailTab.value = 'lifecycle'
  await navigate('detail')
  if (historical && state.value.previous) {
    trigger = null
    dialogMode.value = 'previous'
    dialogOpen.value = true
  }
}

function openDialog(mode: DialogMode, event: Event) {
  trigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  dialogMode.value = mode
  dialogOpen.value = true
}

async function restoreFocus() {
  await nextTick()
  if (trigger?.isConnected && !trigger.hasAttribute('disabled')) trigger.focus()
  else document.getElementById('page-title')?.focus()
  trigger = null
}

onMounted(() => {
  if (originalKey !== null) {
    document.title = originalIssue ? `${originalIssue.platform} ${originalIssue.id} · ${originalIssue.title}` : '原工单链接不可用'
    return
  }
  readHash()
  window.addEventListener('hashchange', readHash)
})
onUnmounted(() => window.removeEventListener('hashchange', readHash))
</script>

<template>
  <main v-if="originalKey !== null" class="original-issue-page">
    <template v-if="originalIssue">
      <header class="entry-heading">
        <p class="muted">原始工单 · 原型演示</p>
        <h1>{{ originalIssue.title }}</h1>
        <p class="muted">{{ originalIssue.platform }} · 产品规格 {{ originalIssue.id }}</p>
      </header>
      <section class="entry-surface original-issue-body" aria-label="工单正文">
        <h2>正文</h2>
        <p v-for="paragraph in originalIssue.paragraphs" :key="paragraph">{{ paragraph }}</p>
      </section>
    </template>
    <template v-else>
      <h1>原工单链接不可用</h1>
      <Button as-child variant="outline"><a href="?">返回工作台原型</a></Button>
    </template>
  </main>
  <div v-else class="shell">
    <a href="#page-title" class="skip-link" @click.prevent="focusSection('page-title')">跳到当前页面内容</a>
    <nav class="workbench-shell-rail" aria-label="工作台主导航">
      <Button
        v-for="item in navigation"
        :key="item.page"
        variant="ghost"
        class="workbench-shell-link"
        :aria-label="item.label"
        :aria-current="currentNavigation === item.page ? 'page' : undefined"
        :title="item.label"
        @click="navigate(item.page)"
      >
        <component :is="item.icon" :stroke-width="1.7" aria-hidden="true" />
      </Button>
    </nav>
    <aside class="workbench-project-rail" aria-label="当前工程">
      <span>工程</span>
      <Button variant="ghost" class="project-shortcut" aria-label="产品规格" title="产品规格" aria-current="page" @click="navigate('projects')">
        <FeltIcon kind="spec" :size="40" />
      </Button>
    </aside>

    <div class="workspace">
      <main v-if="unknownScene" class="main-content">
        <h1 id="page-title" tabindex="-1">场景不存在</h1>
        <p class="muted">从下方选择一个可用的模拟场景。</p>
      </main>
      <main v-else class="main-content">
        <WorkbenchEntries
          v-if="page !== 'detail'"
          :page="page"
          :state="state"
          @open-spec="openSpec"
          @open-lifecycle="enterLifecycle"
          @resume-agent="authorizeWork(state, scene)"
        />
        <template v-else>
          <header class="spec-page-heading">
            <div>
              <Breadcrumb class="spec-breadcrumb" aria-label="面包屑导航">
                <BreadcrumbList class="breadcrumb-list">
                  <BreadcrumbItem>
                    <BreadcrumbLink as-child><button type="button" @click="navigate('home')">工作台</button></BreadcrumbLink>
                  </BreadcrumbItem>
                  <BreadcrumbSeparator class="breadcrumb-separator"><span class="breadcrumb-slash" /></BreadcrumbSeparator>
                  <BreadcrumbItem>
                    <BreadcrumbLink as-child><button type="button" @click="navigate('specs')">规格管理</button></BreadcrumbLink>
                  </BreadcrumbItem>
                  <BreadcrumbSeparator class="breadcrumb-separator"><span class="breadcrumb-slash" /></BreadcrumbSeparator>
                  <BreadcrumbItem><h1 id="page-title" tabindex="-1" class="breadcrumb-heading"><BreadcrumbPage>联系人导出</BreadcrumbPage></h1></BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
              <div class="spec-header-meta">
                <Badge variant="secondary">{{ contentStatus }}</Badge>
              </div>
              <p class="spec-origin">
                <button type="button" @click="navigate('projects')">产品规格</button>
                <code>{{ specPath }}</code>
                <Button type="button" variant="ghost" @click="copySpecPath">复制路径</Button>
              </p>
              <p v-if="copyNotice" class="muted copy-notice" role="status">{{ copyNotice }}</p>
            </div>
            <Button variant="outline" @click="navigate('agent')">运行 AI Agent</Button>
          </header>

          <section class="spec-progress-summary" aria-label="自动进展摘要" data-glass-surface>
            <div class="spec-progress-heading">
              <Badge v-if="!firstStart" variant="outline" class="phase-chip" :data-phase="round.phase">
                <CircleCheck v-if="round.phase === 'done'" aria-hidden="true" />
                <CircleDot v-else aria-hidden="true" /> {{ currentPhase }}
              </Badge>
              <strong v-if="!firstStart">第 {{ round.number }} 轮</strong>
              <span class="spec-progress-source">{{ workbenchTitle }}<template v-if="round.issue"> · {{ state.platform }} {{ round.issue }}</template></span>
            </div>
            <p class="spec-progress-target">{{ targetLabel }}</p>
            <div v-if="awaitingTarget" class="spec-progress-completion">
              <div class="spec-progress-count"><strong>当前计划</strong><span>已核实 {{ verifiedStepCount }} / {{ round.steps?.length ?? 0 }} 步</span></div>
            </div>
            <div v-else-if="!firstStart && round.phase !== 'canceled'" class="spec-progress-completion">
              <div class="spec-progress-count"><strong>总体进度</strong><span>{{ completionText }}</span></div>
              <Progress :model-value="completionPercent" aria-label="总体进度" :get-value-text="() => completionText" />
            </div>
            <dl class="spec-progress-foot">
              <div>
                <dt>{{ attention ? '待核对' : '阻塞' }}</dt>
                <dd v-if="attention" class="summary-alert">{{ attention.title }}</dd>
                <dd v-else-if="round.branchSync && state.observed === 'waiting'" class="summary-alert">验证阶段 · 本机验收环境未就绪</dd>
                <dd v-else>尚无已核实阻塞</dd>
              </div>
              <div v-if="!terminal"><dt>下一步</dt><dd>{{ nextAction }}</dd></div>
              <div><dt>最近核实</dt><dd>{{ state.verifiedAt ?? '尚未核实' }}</dd></div>
            </dl>
          </section>
          <Tabs v-model="detailTab" class="spec-tabs" activation-mode="manual">
            <TabsList class="spec-tab-list" aria-label="Spec 详情页签">
              <TabsTrigger v-for="item in detailTabs" :key="item.id" :value="item.id">{{ item.label }}</TabsTrigger>
            </TabsList>

            <TabsContent value="overview">
              <section class="entry-surface spec-article">
                <h2>规格正文</h2>
                <p v-if="canStartSharedRound(specRound)" class="muted">当前规格 {{ specRound.specVersion }}</p>
                <p v-else class="muted">第 {{ specRound.number }} 轮采用 {{ specRound.specVersion }}<span v-if="specRound.issue"> · {{ state.platform }} {{ specRound.issue }}</span></p>
                <p>{{ specVersions[specRound.specVersion] }}</p>
                <Button variant="outline" @click="enterLifecycle(inspectingHistoricalSpec)">查看对应轮次</Button>
              </section>
            </TabsContent>

            <TabsContent value="content">
              <section class="entry-surface spec-article">
                <h2>待确认事项</h2>
                <p class="muted">本轮暂无待确认事项。</p>
              </section>
            </TabsContent>

            <TabsContent value="resources">
              <section class="entry-surface spec-article">
                <h2>关联资源</h2>
                <p class="muted">此 Spec 暂无其他关联资源。</p>
              </section>
            </TabsContent>

            <TabsContent value="history">
              <section class="entry-surface spec-article">
                <h2>变更历史</h2>
                <p v-if="firstStart">当前规格 {{ round.specVersion }} · 尚未开始共享</p>
                <p v-else>采用 {{ round.specVersion }} · 第 {{ round.number }} 轮</p>
                <p v-if="state.previous">采用 {{ state.previous.specVersion }} · 第 {{ state.previous.number }} 轮</p>
              </section>
            </TabsContent>

            <TabsContent value="settings">
              <section class="entry-surface spec-article">
                <h2>来源设置</h2>
                <p class="muted">产品规格 · <code>{{ specPath }}</code></p>
                <Button variant="outline" @click="navigate('projects')">查看工程</Button>
              </section>
            </TabsContent>

            <TabsContent value="development">
              <section class="entry-surface spec-article">
                <h2>研发关联</h2>
                <p>前后端 PR/MR 与 CI 为合并和检查提供凭据。主工单在生命周期核对。</p>
                <Button variant="outline" @click="navigate('issues')">浏览 Issues</Button>
              </section>
            </TabsContent>

            <TabsContent value="lifecycle">
              <div class="lifecycle-surface">
                <header class="page-header">
                  <div class="round-heading">
                    <FeltIcon kind="spec" :size="34" />
                    <div>
                      <h2>生命周期</h2>
                      <p v-if="firstStart" class="muted">尚未开始共享</p>
                      <p v-else class="muted">第 {{ round.number }} 轮 · {{ issueName }}</p>
                    </div>
                  </div>
                  <div class="page-actions" :class="{ 'local-actions': !round.issue }">
                    <Button variant="outline" @click="refresh(state)">
                      <RefreshCw aria-hidden="true" /> 只读刷新
                    </Button>
                    <Button v-if="!round.issue && round.branchSync" variant="outline" @click="openDialog('progress', $event)">记录进展</Button>
                    <Button v-if="round.issue && round.phase !== 'canceled'" class="primary-action" @click="reconcile(state, scene)">
                      <ShieldCheck aria-hidden="true" /> {{ state.receiptPending ? '核对原操作' : '重新核实' }}
                    </Button>
                    <Button v-else-if="firstStart" class="primary-action" @click="navigate('agent')">
                      <Sparkles aria-hidden="true" /> 开始本轮推进
                    </Button>
                    <Button v-else-if="!round.issue" class="primary-action" @click="openDialog('bind', $event)">
                      <Link2 aria-hidden="true" /> 绑定 Issue
                    </Button>
                    <Button v-else class="primary-action" @click="openDialog('next', $event)">开启新一轮</Button>
                  </div>
                </header>

                <div class="review-layout" :data-source="round.issue ? 'issue' : 'local'">
                  <div class="main-column">
                    <section class="pane progress-pane">
                      <div class="section-header">
                        <div>
                          <h2>本轮目标</h2>
                          <p v-if="attention?.title !== targetLabel">{{ targetLabel }}</p>
                        </div>
                      </div>
                      <div v-if="attention" class="attention">
                        <TriangleAlert aria-hidden="true" />
                        <div>
                          <strong>{{ attention.title }}</strong>
                          <p>{{ attention.detail }}</p>
                        </div>
                        <Button v-if="drift" variant="outline" @click="openDialog('issue', $event)">核对差异</Button>
                      </div>
                      <dl class="round-summary">
                        <div><dt>采用版本</dt><dd>规格 {{ round.specVersion }}</dd></div>
                        <div v-if="round.target !== 'handoff'"><dt>候选提交</dt><dd><code v-if="round.phase !== 'todo'">9be42af</code><span v-else>待登记</span></dd></div>
                        <div><dt>适用验收</dt><dd>AC-03、AC-04</dd></div>
                      </dl>
                    </section>

                    <section v-if="round.steps?.length" class="pane" aria-labelledby="plan-title">
                      <div class="section-header"><h2 id="plan-title">本轮执行步骤</h2></div>
                      <ol class="history-list" role="list">
                        <li v-for="step in round.steps" :key="step.id">
                          <span class="history-dot" aria-hidden="true" />
                          <div>
                            <strong>{{ step.title }}</strong>
                            <p>{{ step.evidence }}</p>
                            <p v-if="step.after">前置步骤 · {{ round.steps.find(item => item.id === step.after)?.title }}</p>
                          </div>
                          <Badge variant="outline">{{ stageStatusLabels[step.status] }}</Badge>
                        </li>
                      </ol>
                    </section>

                    <StageEvidencePanel v-if="!firstStart" v-model="selectedStage" :stages="stages" :verified-at="state.verifiedAt" @view-spec="openSpec()" />

                    <LegacyBranchSync
                      v-if="!round.issue && round.branchSync"
                      :sync="round.branchSync"
                      :spec-path="specPath"
                      @pull="pullBranchProgress(state)"
                      @publish="openDialog('publish', $event)"
                      @projects="navigate('projects')"
                    />

                    <section v-if="round.entries.length" class="pane history-pane">
                      <div class="section-header"><h2 id="history-title" tabindex="-1">轮次记录</h2></div>
                      <ol class="history-list" role="list">
                        <li v-for="entry in round.entries" :key="entry.id">
                          <span class="history-dot" aria-hidden="true" />
                          <div><strong>{{ entry.title }}</strong><p>{{ entry.detail }}</p></div>
                          <time>{{ entry.at }}</time>
                        </li>
                      </ol>
                    </section>
                  </div>

                  <div v-if="round.issue || state.previous" class="side-column pi-workspace" data-history="false">
                    <section class="pane issue-pane">
                      <div class="section-header">
                        <h2>{{ workbenchTitle }}</h2>
                        <FeltIcon kind="issue" :size="30" />
                      </div>
                      <div class="issue-title">{{ round.issue ? issueName : '工单尚未绑定' }}</div>
                      <dl class="facts">
                        <div><dt>状态来源</dt><dd>{{ round.issue ? state.platform : '当前工作台' }}</dd></div>
                        <div v-if="round.issue"><dt>平台观测</dt><dd>{{ state.receiptPending ? '待核对' : state.remoteState === 'open' ? '已打开' : '已关闭' }}</dd></div>
                        <div><dt>轮次结果</dt><dd>{{ currentPhase }}</dd></div>
                        <div><dt>最近读取</dt><dd>{{ state.readAt }}</dd></div>
                      </dl>
                      <Button v-if="round.issue" variant="outline" class="side-action" @click="openDialog('issue', $event)">
                        查看工单状态
                      </Button>
                      <OriginalIssueLink v-if="round.issue" class="side-action" :platform="state.platform" :issue="round.issue" />
                    </section>

                    <section v-if="round.issue && round.phase !== 'canceled' && !state.receiptPending" class="pane decision-pane">
                      <div class="section-header"><h2>本轮操作</h2></div>
                      <Button v-if="!terminal && !state.receiptPending" variant="outline" class="side-action" @click="openDialog('decision', $event)">
                        记录人工决定
                      </Button>
                      <Button v-else-if="round.phase === 'done'" variant="outline" class="side-action" @click="openDialog('next', $event)">
                        开启新一轮
                      </Button>
                    </section>

                    <section v-if="state.previous || (round.issue && round.branchSync)" class="pane">
                      <div class="section-header"><h2>历史记录</h2></div>
                      <Button v-if="state.previous" variant="ghost" class="side-action" @click="openDialog('previous', $event)">
                        <History aria-hidden="true" /> 第 {{ state.previous.number }} 轮 · {{ state.previous.issue }}
                      </Button>
                      <Button v-if="round.issue && round.branchSync" variant="ghost" class="side-action" @click="openDialog('legacy', $event)">
                        <Archive aria-hidden="true" /> 切换前的本机记录
                      </Button>
                    </section>

                    <section v-if="showEnvironmentEvidence || showHandoffEvidence || (scene === 'round' && state.previous)" class="pane demo-pane">
                      <div class="section-header"><h2>模拟输入</h2></div>
                      <Button v-if="awaitingTarget" variant="outline" class="side-action" @click="specifyEnvironmentTarget">
                        明确终点为预发布验收
                      </Button>
                      <div v-if="showEnvironmentEvidence" class="field">
                        <Label for="evidence-input">环境验收凭据</Label>
                        <Select :model-value="state.evidence" @update:model-value="chooseEvidence">
                          <SelectTrigger id="evidence-input"><SelectValue /></SelectTrigger>
                          <SelectContent class="agent-select-content pi-sheet">
                            <SelectItem v-for="input in evidenceInputs" :key="input.id" :value="input.id">{{ input.name }}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <Button v-else-if="showHandoffEvidence" variant="outline" class="side-action" @click="supplyHandoffEvidence">
                        {{ state.evidence === 'valid' ? '已提供规格交接凭据' : '提供规格交接凭据' }}
                      </Button>
                      <Button v-else variant="outline" class="side-action" @click="logLateResult(state)">发送原轮迟到的 CI</Button>
                    </section>
                  </div>
                </div>

                <p class="feedback" role="status">{{ state.notice }}</p>
              </div>
            </TabsContent>
          </Tabs>
        </template>
      </main>
      <footer class="prototype-controls" aria-label="原型演示">
        <span class="prototype-context">工作台原型</span>
        <div class="scenario-controls">
          <Label for="scenario">模拟场景</Label>
          <Select :model-value="unknownScene ? undefined : scene" @update:model-value="selectScenario">
            <SelectTrigger id="scenario" class="scene-select"><SelectValue placeholder="选择场景" /></SelectTrigger>
            <SelectContent class="agent-select-content pi-sheet">
              <SelectItem v-for="item in scenarios" :key="item.id" :value="item.id">{{ item.name }}</SelectItem>
            </SelectContent>
          </Select>
          <Button v-if="!unknownScene" type="button" variant="ghost" class="reset" @click="resetScenario">重置</Button>
        </div>
      </footer>
    </div>

    <IssueDialog
      :key="scene"
      v-model:open="dialogOpen"
      :mode="dialogMode"
      :state="state"
      :drift="drift"
      @bind="bindIssue(state, $event)"
      @next="startNextRound(state, $event)"
      @decision="(decision: Decision, reason: string) => recordDecision(state, decision, reason)"
      @progress="recordLocalProgress(state, $event)"
      @publish="publishBranchProgress(state)"
      @return-focus="restoreFocus"
    />
  </div>
</template>

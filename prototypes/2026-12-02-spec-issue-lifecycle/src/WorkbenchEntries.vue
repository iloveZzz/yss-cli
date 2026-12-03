<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ArrowRight, BookOpen, CircleDot, CodeXml, Sparkles } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import FeltIcon from './FeltIcon.vue'
import OriginalIssueLink from './OriginalIssueLink.vue'
import { findIssueSource } from './issueSources'
import { canStartSharedRound, phaseNames, targetLabels, type DemoState } from './model'

export type EntryPage = 'home' | 'specs' | 'issues' | 'agent' | 'projects'
type IssuePreview = {
  id: string
  platformState: 'open' | 'closed' | 'unknown'
  round: number | null
  historical: boolean
}

const props = defineProps<{ page: EntryPage; state: DemoState }>()
const emit = defineEmits<{
  'open-spec': [historical?: boolean]
  'open-lifecycle': [historical?: boolean]
  'resume-agent': []
}>()

const issueOpen = shallowRef(false)
const issue = shallowRef<IssuePreview>()
const issueFilter = shallowRef('open')
const issueStates = [
  { value: 'open', label: '打开' },
  { value: 'closed', label: '已关闭' },
  { value: 'all', label: '全部' },
] as const
const issueStateLabels = { open: '已打开', closed: '已关闭', unknown: '待核对' }
let issueTrigger: HTMLElement | null = null
let destinationAfterClose: 'spec' | 'lifecycle' | undefined

const original = computed(() => issue.value && findIssueSource(props.state.platform, issue.value.id))
const markdown = computed(() => original.value && [`# ${original.value.title}`, ...original.value.paragraphs].join('\n\n'))

const issueItems = computed<IssuePreview[]>(() => {
  const { current, previous, remoteState, receiptPending } = props.state
  const items: IssuePreview[] = []
  if (canStartSharedRound(current) && current.target === 'handoff') {
    items.push({ id: '#108', platformState: 'open', round: null, historical: false })
  }
  if (current.issue) {
    items.push({
      id: current.issue,
      platformState: receiptPending ? 'unknown' : remoteState,
      round: current.number,
      historical: false,
    })
  }
  if (previous?.issue) {
    items.push({
      id: previous.issue,
      platformState: previous.phase === 'done' || previous.phase === 'canceled' ? 'closed' : 'open',
      round: previous.number,
      historical: true,
    })
  }
  items.push({ id: '#92', platformState: 'open', round: null, historical: false })
  return items
})
const visibleIssues = computed(() => issueFilter.value === 'all'
  ? issueItems.value
  : issueItems.value.filter(item => item.platformState === issueFilter.value))

function inspectIssue(item: IssuePreview, event: Event) {
  issueTrigger = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  issue.value = item
  issueOpen.value = true
}

function openAssociation(destination: 'spec' | 'lifecycle') {
  if (issue.value?.round) {
    destinationAfterClose = destination
    issueOpen.value = false
  }
}

function onReaderClosed() {
  if (destinationAfterClose === 'spec') emit('open-spec', issue.value?.historical)
  else if (destinationAfterClose === 'lifecycle') emit('open-lifecycle', issue.value?.historical)
  else issueTrigger?.focus()
  destinationAfterClose = undefined
  issue.value = undefined
  issueTrigger = null
}
</script>

<template>
  <section v-if="page === 'home' || page === 'specs'" class="entry-page">
    <header class="entry-heading">
      <h1 id="page-title" tabindex="-1">{{ page === 'home' ? '工作台' : '规格管理' }}</h1>
      <p class="muted">客户管理</p>
    </header>
    <div class="entry-surface">
      <h2 v-if="page === 'home'">Spec 推进</h2>
      <h2 v-else>规格</h2>
      <div class="entry-row">
        <FeltIcon kind="spec" :size="30" />
        <div class="entry-row-copy">
          <Button
            variant="link"
            class="entry-title"
            @click="page === 'home' ? emit('open-lifecycle') : emit('open-spec')"
          >联系人导出</Button>
          <p v-if="canStartSharedRound(state.current)" class="muted">尚未开始共享</p>
          <p v-else class="muted">第 {{ state.current.number }} 轮 · {{ state.current.issue ? state.platform + ' ' + state.current.issue : '本机进度' }}</p>
        </div>
        <Badge v-if="!canStartSharedRound(state.current)" variant="outline">{{ phaseNames[state.current.phase] }}</Badge>
      </div>
    </div>
  </section>

  <section v-else-if="page === 'issues'" class="entry-page">
    <header class="entry-heading">
      <h1 id="page-title" tabindex="-1">Issues</h1>
      <p class="muted">{{ state.platform }} · 产品规格</p>
    </header>
    <Tabs v-model="issueFilter" activation-mode="manual">
      <TabsList class="spec-tab-list issue-tabbar" aria-label="Issue 状态">
        <TabsTrigger v-for="status in issueStates" :key="status.value" :value="status.value">{{ status.label }}</TabsTrigger>
      </TabsList>
      <TabsContent :value="issueFilter" class="entry-surface">
        <ul v-if="visibleIssues.length" role="list" class="issue-preview-list">
          <li v-for="item in visibleIssues" :key="item.id" class="entry-row">
            <CircleDot class="size-4" aria-hidden="true" />
            <div class="entry-row-copy">
              <Button variant="link" class="entry-title" @click="inspectIssue(item, $event)">
                {{ findIssueSource(state.platform, item.id)?.title ?? '标题不可用' }} {{ item.id }}
              </Button>
              <p class="muted">{{ item.round ? 'Spec 第 ' + item.round + ' 轮' : '普通工单' }}<span v-if="item.historical"> · 历史记录</span></p>
            </div>
            <Badge variant="outline">{{ issueStateLabels[item.platformState] }}</Badge>
          </li>
        </ul>
        <p v-else class="muted">当前状态没有匹配的 Issue。</p>
      </TabsContent>
    </Tabs>
    <Sheet v-model:open="issueOpen">
      <SheetContent class="issue-preview-sheet" side="right" @close-auto-focus.prevent="onReaderClosed">
        <SheetHeader class="issue-reader-heading">
          <p class="muted">{{ state.platform }} · 产品规格 {{ issue?.id }}</p>
          <SheetTitle>{{ original?.title ?? '工单详情' }}</SheetTitle>
          <SheetDescription class="sr-only">工单状态与 Markdown 正文</SheetDescription>
          <Badge v-if="issue" variant="outline">{{ issueStateLabels[issue.platformState] }}</Badge>
          <p v-if="issue?.round" class="muted">工单关联「联系人导出」第 {{ issue.round }} 轮。</p>
        </SheetHeader>
        <div v-if="issue" class="sheet-body" role="region" aria-label="工单正文" tabindex="0">
          <Tabs v-if="original" :key="original.key" class="issue-body-tabs" default-value="preview" activation-mode="manual">
            <div class="issue-reader-body-bar">
              <h3>正文</h3>
              <TabsList aria-label="工单正文显示方式">
                <TabsTrigger value="preview"><BookOpen aria-hidden="true" />预览</TabsTrigger>
                <TabsTrigger value="source"><CodeXml aria-hidden="true" />原文</TabsTrigger>
              </TabsList>
            </div>
            <TabsContent value="preview" class="issue-body-copy">
              <p v-for="paragraph in original.paragraphs" :key="paragraph">{{ paragraph }}</p>
            </TabsContent>
            <TabsContent value="source">
              <pre class="issue-markdown-source"><code>{{ markdown }}</code></pre>
            </TabsContent>
          </Tabs>
          <p v-else class="muted">工单正文暂不可用。</p>
        </div>
        <footer v-if="issue" class="sheet-actions">
          <template v-if="issue.round">
            <Button variant="outline" @click="openAssociation('spec')">查看采用的 Spec</Button>
            <Button variant="outline" @click="openAssociation('lifecycle')">
              打开 Spec 生命周期 <ArrowRight aria-hidden="true" />
            </Button>
          </template>
          <OriginalIssueLink v-if="original" primary :platform="state.platform" :issue="issue.id">在 {{ state.platform }} 打开</OriginalIssueLink>
          <span v-else class="muted">原站链接不可用</span>
        </footer>
      </SheetContent>
    </Sheet>
  </section>

  <section v-else-if="page === 'agent'" class="entry-page">
    <header class="entry-heading">
      <h1 id="page-title" tabindex="-1">AI Agent</h1>
      <p class="muted">联系人导出 · 续办演示</p>
    </header>
    <div class="entry-surface agent-context">
      <h2>本轮推进范围</h2>
      <dl class="facts">
        <div><dt>轮次</dt><dd>{{ canStartSharedRound(state.current) ? '尚未开始共享' : `第 ${state.current.number} 轮` }}</dd></div>
        <div><dt>工单</dt><dd>{{ state.current.issue ? state.platform + ' ' + state.current.issue : canStartSharedRound(state.current) ? `${state.platform} · 产品规格` : '本机轮次' }}</dd></div>
        <div><dt>规格版本</dt><dd>{{ state.current.specVersion }}</dd></div>
        <div><dt>完成终点</dt><dd>{{ targetLabels[state.current.target] }}</dd></div>
        <div v-if="canStartSharedRound(state.current)"><dt>授权范围</dt><dd>{{ state.current.target === 'handoff' ? '核对规格、原型和交接凭据' : '核对前后端导出实现及检查' }} · AC-03、AC-04</dd></div>
      </dl>
      <div class="entry-actions">
        <Button variant="outline" @click="emit('open-lifecycle')">返回生命周期</Button>
        <Button
          v-if="canStartSharedRound(state.current) || (state.current.issue && state.current.phase !== 'canceled')"
          class="primary-action"
          @click="emit('resume-agent')"
        ><Sparkles aria-hidden="true" /> {{ canStartSharedRound(state.current) ? '授权并开始' : '授权并续办' }}</Button>
      </div>
      <p class="feedback" role="status">{{ state.notice }}</p>
    </div>
  </section>

  <section v-else class="entry-page">
    <header class="entry-heading">
      <h1 id="page-title" tabindex="-1">产品与工程</h1>
      <p class="muted">客户管理 · 产品规格工程</p>
    </header>
    <div class="entry-surface agent-context">
      <h2>研发关联</h2>
      <dl class="facts">
        <div><dt>工单源</dt><dd>{{ state.platform }} · 产品规格</dd></div>
        <div><dt>工程状态</dt><dd>本机检出可读</dd></div>
      </dl>
      <p class="muted">在 Spec 的生命周期选择本轮主工单。</p>
      <div class="entry-actions">
        <Button variant="outline" @click="emit('open-spec')">打开联系人导出</Button>
      </div>
    </div>
  </section>
</template>

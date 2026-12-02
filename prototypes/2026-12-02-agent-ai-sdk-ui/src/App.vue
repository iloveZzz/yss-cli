<script setup lang="ts">
import { computed, nextTick, onUnmounted, reactive, ref, useTemplateRef, watch } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { ArrowUp, ArrowUpRight, ChevronRight, FileDiff, FileText, FolderOpen, ListChecks, PanelLeft, Plus, Search, SlidersHorizontal, Square } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import PiExecutionStatus from '@/views/PiWorkspace/components/PiExecutionStatus.vue'
import PiFeltAvatar from '@/views/PiWorkspace/components/PiFeltAvatar.vue'
import { avatarHost, draftScene, hostLabel, mainFile, mockDifference, observedDifference, outcomeLabel, permissionLabel, scenes, specTitle, type Scene } from './scenes'

type Round = {
  id: number
  prompt: string
  scene: Scene
  permissionConfirmed: boolean
  stage: 'loading' | 'streaming' | 'completed' | 'stopping' | 'stopped' | 'not-started'
  response: string
}
type Overlay = 'summary' | 'history' | 'settings' | 'result' | 'trace'

const desktop = useMediaQuery('(min-width: 960px)')
const inlineSummary = useMediaQuery('(min-width: 1280px)')
const selected = ref(scenes[0]!)
const sessions = ref([...scenes])
const pendingDraft = ref<Scene>()
const dshUnavailable = new URLSearchParams(location.search).get('dsh') === 'unavailable'
const readOnlyReplay = scenes.find((scene) => scene.id === 'read')!
const previous = Object.fromEntries(scenes.map((scene) => [scene.id, {
  id: 0, prompt: scene.title, scene, permissionConfirmed: true, stage: 'completed', response: scene.response,
}])) as Record<string, Round>
const rounds = reactive<Record<string, Round[]>>(Object.fromEntries(scenes.map((scene) => [scene.id, [previous[scene.id]!]])))
const drafts = reactive<Record<string, string>>({})
const collapse = ref<Record<string, boolean>>({})
const readOnly = ref('edit')
const historyOpen = ref(true)
const historySheet = ref(false)
const summaryOpen = ref(true)
const summarySheet = ref(false)
const settingsOpen = ref(false)
const detail = ref<{ kind: 'result' | 'trace'; round: Round } | null>(null)
const search = ref('')
const pendingOnly = ref(false)
const viewport = ref<HTMLElement>()
const summaryPane = ref<HTMLElement>()
const summaryButton = useTemplateRef<InstanceType<typeof Button>>('summaryButton')
const following = ref(true)
const announce = ref('')
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const openers = new Map<'summary' | 'history' | 'settings' | 'detail', HTMLElement>()
let nextId = 1
let nextDraftId = 1
let summaryJump: string | undefined
let focusDraftAfterHistory = false

const sessionRounds = computed(() => rounds[selected.value.id]!)
const current = computed(() => sessionRounds.value.at(-1))
const currentStage = computed(() => current.value?.stage ?? '')
const active = computed(() => ['loading', 'streaming', 'stopping'].includes(currentStage.value))
const draft = computed({
  get: () => drafts[selected.value.id] ?? '',
  set: (text: string) => { drafts[selected.value.id] = text },
})
const visibleScenes = computed(() => sessions.value.filter((scene) => {
  const latest = rounds[scene.id]!.at(-1)!
  const needsAction = latest.scene.writeRejected || latest.stage === 'not-started'
    || ['isolated', 'unknown'].includes(latest.scene.outcome)
  return scene.title.includes(search.value.trim()) && (!pendingOnly.value || needsAction)
}))
const status = computed(() => current.value ? labelFor(current.value, current.value.scene, false) : '尚未执行')
const permission = computed(() => {
  if (selected.value.host === 'pi') return 'isolated'
  return selected.value.host === 'dsh' || readOnly.value === 'read' ? 'read' : 'edit'
})
const currentPermission = computed(() => permissionLabel[permission.value])
const readinessIssue = computed(() => selected.value.host === 'dsh' && dshUnavailable ? 'DeepSeek Harness 登录尚未就绪。草稿已保留。' : '')
const canSend = computed(() => !!draft.value.trim() && !active.value && !readinessIssue.value)
const outcomeKnown = computed(() => currentStage.value === 'completed')
const detailsRound = computed(() => detail.value?.round ?? current.value)

function labelFor(round: Round, scene: Scene, showAction = true) {
  if (round.stage === 'loading') return '准备运行'
  if (round.stage === 'streaming') return showAction ? scene.action : '执行中'
  if (round.stage === 'stopping') return '正在停止'
  if (round.stage === 'stopped') return '已停止'
  if (round.stage === 'not-started') return '准备失败 · 未启动'
  return '已完成'
}

function schedule(scene: Scene, callback: () => void, ms: number) {
  clearTimeout(timers.get(scene.id))
  timers.set(scene.id, setTimeout(callback, ms))
}

function roundPermission(round: Round) {
  if (round.stage === 'not-started') return '编辑授权未生效'
  if (round.stage === 'loading') return '权限校验中'
  if (!round.permissionConfirmed) return '权限待核对'
  return permissionLabel[round.scene.permission]
}

function send() {
  if (!canSend.value) return
  const scene = selected.value
  const mode = permission.value
  const behavior = scene.host === 'grok' && mode === 'read' ? readOnlyReplay : scene
  const fixture = { ...behavior, permission: mode, preflightIssue: mode === 'edit' ? scene.preflightIssue : undefined } satisfies Scene
  const first = !current.value
  const position = rounds[scene.id]!.push({
    id: nextId++, prompt: draft.value.trim(), scene: fixture, permissionConfirmed: false, stage: 'loading', response: '',
  }) - 1
  const round = rounds[scene.id]![position]!
  if (first) {
    const admitted = { ...scene, title: round.prompt.slice(0, 40) }
    sessions.value.unshift(admitted)
    selected.value = admitted
    pendingDraft.value = undefined
  }
  if (!fixture.preflightIssue) draft.value = ''
  jumpToLatest()
  schedule(scene, () => {
    if (fixture.preflightIssue) {
      round.stage = 'not-started'
      if (selected.value.id === scene.id) announce.value = '编辑授权未生效，草稿已保留'
      return
    }
    round.permissionConfirmed = true
    round.stage = 'streaming'
    if (scene.host !== 'dsh') {
      const split = fixture.response.indexOf('。') + 1
      round.response = fixture.response.slice(0, split)
    }
    schedule(scene, () => {
      round.response = fixture.response
      round.stage = 'completed'
      if (selected.value.id === scene.id) {
        announce.value = fixture.writeRejected ? '已完成，写入失败，' + outcomeLabel[fixture.outcome] : '本轮已完成'
      }
    }, 2000)
  }, 350)
}

function stop() {
  const scene = selected.value
  const round = current.value
  if (!round) return
  round.stage = 'stopping'
  schedule(scene, () => {
    round.stage = 'stopped'
    if (selected.value.id === scene.id) announce.value = '本轮已停止'
  }, 420)
}

function onInputKey(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  send()
}

function updateFollowing() {
  const pane = viewport.value
  if (pane) following.value = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 36
}
function jumpToLatest() {
  following.value = true
  void nextTick(() => {
    if (viewport.value) viewport.value.scrollTop = viewport.value.scrollHeight
  })
}
function choose(scene: Scene) {
  selected.value = scene
  announce.value = ''
  historySheet.value = false
  jumpToLatest()
}
function focusComposer() {
  document.getElementById('pi-workspace-draft')?.focus({ preventScroll: true })
}
function newSession() {
  if (!pendingDraft.value) {
    const scene = draftScene('draft-' + nextDraftId++)
    rounds[scene.id] = []
    pendingDraft.value = scene
  }
  const fromHistory = historySheet.value
  focusDraftAfterHistory = fromHistory
  choose(pendingDraft.value)
  if (!fromHistory) void nextTick(focusComposer)
}
function chooseHost(host: unknown) {
  if (current.value || (host !== 'grok' && host !== 'pi' && host !== 'dsh')) return
  const scene = draftScene(selected.value.id, host)
  selected.value = scene
  pendingDraft.value = scene
}
function openSummary(event: MouseEvent) {
  if (inlineSummary.value) summaryOpen.value = !summaryOpen.value
  else openOverlay(event, 'summary')
}
function openHistory(event: MouseEvent) {
  if (desktop.value) historyOpen.value = !historyOpen.value
  else openOverlay(event, 'history')
}
function openOverlay(event: MouseEvent, kind: Overlay, round = current.value) {
  if (event.currentTarget instanceof HTMLElement) openers.set(kind === 'result' || kind === 'trace' ? 'detail' : kind, event.currentTarget)
  if (kind === 'summary') summarySheet.value = true
  else if (kind === 'history') historySheet.value = true
  else if (kind === 'settings') settingsOpen.value = true
  else if (round) detail.value = { kind, round }
}
async function jumpToRoundSummary() {
  if (!current.value) return
  const key = selected.value.id + current.value.id
  collapse.value[key] = true
  if (summarySheet.value) {
    summaryJump = key
    summarySheet.value = false
    return
  }
  await nextTick()
  focusRoundSummary(key)
}
function focusRoundSummary(key: string) {
  document.getElementById('trace-' + key)?.focus()
}
function returnFocus(event: Event, kind: 'summary' | 'history' | 'settings' | 'detail') {
  if (kind === 'history' && focusDraftAfterHistory) {
    focusDraftAfterHistory = false
    event.preventDefault()
    requestAnimationFrame(focusComposer)
    return
  }
  if (kind === 'summary' && summaryJump) {
    const key = summaryJump
    summaryJump = undefined
    event.preventDefault()
    requestAnimationFrame(() => focusRoundSummary(key))
    return
  }
  const opener = openers.get(kind)
  if (opener?.isConnected) {
    event.preventDefault()
    opener.focus({ preventScroll: true })
  }
}

watch(() => [current.value?.response, currentStage.value], () => {
  if (following.value) jumpToLatest()
}, { flush: 'post' })
watch(inlineSummary, (docked) => {
  if (docked || !summaryPane.value?.contains(document.activeElement)) return
  summaryButton.value?.$el.focus({ preventScroll: true })
})
onUnmounted(() => timers.forEach((timer) => clearTimeout(timer)))
</script>

<template>
  <div class="app-shell">
    <div class="pi-workspace" :data-history="historyOpen" :data-inline-summary="inlineSummary">
      <aside v-if="desktop && historyOpen" class="pi-history-pane">
        <section class="pi-history" aria-label="会话列表">
          <div class="pi-history-heading">
            <h2>会话</h2>
            <Button type="button" size="icon" class="pi-history-new" aria-label="新会话" @click="newSession"><Plus :size="16" aria-hidden="true" /></Button>
          </div>
          <div class="pi-history-search">
            <Search :size="15" aria-hidden="true" />
            <Input v-model="search" aria-label="搜索会话标题" placeholder="搜索会话标题" />
          </div>
          <div class="pi-history-tabs">
            <Button variant="ghost" :aria-pressed="!pendingOnly" @click="pendingOnly = false">全部</Button>
            <Button variant="ghost" :aria-pressed="pendingOnly" @click="pendingOnly = true">待处理</Button>
          </div>
          <div class="pi-history-branch">
            <p class="session-folder"><FolderOpen :size="16" aria-hidden="true" />{{ specTitle }}</p>
            <ul class="pi-history-list">
              <li v-for="scene in visibleScenes" :key="scene.id" :data-selected="selected.id === scene.id">
                <Button type="button" variant="ghost" class="pi-session-title" :aria-current="selected.id === scene.id ? 'true' : undefined" @click="choose(scene)">
                  <PiFeltAvatar :host="avatarHost(scene.host)" :size="29" />
                  <span class="pi-session-copy"><strong>{{ scene.title }}</strong><small>{{ hostLabel[scene.host] }} · {{ labelFor(rounds[scene.id]!.at(-1)!, scene, false) }}</small></span>
                </Button>
              </li>
            </ul>
            <p v-if="!visibleScenes.length" class="pi-history-note">没有匹配的会话</p>
          </div>
        </section>
      </aside>

      <main class="pi-stage">
        <header class="pi-bar">
          <Button variant="ghost" size="icon" aria-label="会话历史" :aria-expanded="desktop ? historyOpen : historySheet" @click="openHistory"><PanelLeft :size="18" aria-hidden="true" /></Button>
          <div class="pi-bar-identity">
            <PiFeltAvatar :host="avatarHost(selected.host)" :size="35" />
            <div class="pi-bar-copy"><h1>{{ selected.title }}</h1><span>{{ hostLabel[selected.host] }}</span></div>
          </div>
          <span class="prototype-label">模拟原型</span>
          <Button variant="ghost" size="icon" class="pi-summary-toggle" aria-label="会话摘要"
            ref="summaryButton"
            :aria-expanded="inlineSummary ? summaryOpen : summarySheet" :aria-controls="inlineSummary ? 'session-summary' : undefined"
            :aria-haspopup="inlineSummary ? undefined : 'dialog'" @click="openSummary"><ListChecks :size="18" aria-hidden="true" /></Button>
        </header>

        <div ref="viewport" class="pi-conversation review-viewport" @scroll.passive="updateFollowing">
          <div class="pi-transcript review-transcript">
            <div v-if="!current" class="pi-new-session">
              <div class="pi-welcome-icon"><PiFeltAvatar :host="avatarHost(selected.host)" :size="62" /></div>
              <h2>给 {{ hostLabel[selected.host] }} 发一项任务</h2>
              <p v-if="selected.host === 'dsh'">可核对主 Spec 的材料并给出建议。</p>
            </div>
            <article v-for="round in sessionRounds" :key="round.id" class="pi-turn pi-round" :data-live-turn="round.id !== 0 && active">
              <header class="round-meta">
                <PiFeltAvatar :host="avatarHost(round.scene.host)" :size="25" /><strong>{{ hostLabel[round.scene.host] }}</strong>
                <time datetime="2026-12-02">2026/12/2</time>
                <span>{{ roundPermission(round) }}</span>
                <Button variant="ghost" size="sm" @click="openOverlay($event, 'trace', round)">本轮日志 <ArrowUpRight :size="13" aria-hidden="true" /></Button>
              </header>
              <div class="conversation-user request-line"><p class="conversation-message-body">{{ round.prompt }}</p></div>
              <Collapsible :open="collapse[selected.id + round.id] ?? false" @update:open="collapse[selected.id + round.id] = $event">
                <CollapsibleTrigger as-child>
                  <Button :id="'trace-' + selected.id + round.id" variant="outline" class="trace-trigger">
                    <PiExecutionStatus :label="labelFor(round, round.scene)" inline />
                    <span v-if="round.stage === 'completed' && round.scene.writeRejected" class="pi-issue">写入失败</span>
                    <ChevronRight :size="14" aria-hidden="true" />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent class="trace-details">
                  <p v-if="round.stage === 'not-started'" class="pi-issue">{{ round.scene.preflightIssue }}</p>
                  <p v-else-if="round.stage === 'completed' && round.scene.writeRejected"><strong>写入失败</strong> · 文件写入授权被拒。<br>{{ mainFile }}</p>
                  <p v-else>{{ round.scene.action }} · {{ labelFor(round, round.scene, false) }}</p>
                  <p v-if="round.stage === 'completed' && round.scene.outcome === 'observed'">{{ outcomeLabel.observed }}</p>
                </CollapsibleContent>
              </Collapsible>
              <p v-if="round.response" class="answer-line">{{ round.response }}</p>
            </article>
          </div>
        </div>

        <div class="pi-composer-wrap">
          <Button v-if="!following" variant="outline" size="sm" class="pi-diff-shortcut" @click="jumpToLatest">回到最新</Button>
          <div class="next-permission">本轮权限 · {{ currentPermission }}</div>
          <form class="pi-composer" @submit.prevent="send">
            <Textarea id="pi-workspace-draft" v-model="draft" aria-label="本轮任务" :placeholder="'给 ' + hostLabel[selected.host] + ' 发一项任务'" @keydown="onInputKey" />
            <div class="pi-composer-tools">
              <Button type="button" variant="ghost" size="sm" @click="openOverlay($event, 'settings')"><SlidersHorizontal :size="15" aria-hidden="true" />运行设置</Button>
              <Select v-if="!current" :model-value="selected.host" @update:model-value="chooseHost">
                <SelectTrigger class="pi-model-button" aria-label="选择 CLI 和模型">
                  <SelectValue>{{ hostLabel[selected.host] }}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="(label, host) in hostLabel" :key="host" :value="host">{{ label }}</SelectItem>
                </SelectContent>
              </Select>
              <span v-else class="pi-model-button">{{ hostLabel[selected.host] }}</span>
              <Button v-if="active" type="button" class="pi-send" :disabled="currentStage === 'stopping'" aria-label="停止" @click="stop"><Square :size="15" aria-hidden="true" /></Button>
              <Button v-else type="submit" class="pi-send" :disabled="!canSend" aria-label="发送"><ArrowUp :size="18" aria-hidden="true" /></Button>
            </div>
            <p v-if="readinessIssue" class="pi-composer-error" role="status">{{ readinessIssue }}</p>
          </form>
        </div>

        <aside v-if="inlineSummary" v-show="summaryOpen" id="session-summary" ref="summaryPane" class="pi-summary" aria-label="会话摘要">
          <section>
            <h2>会话摘要</h2>
            <p>{{ status }}<template v-if="outcomeKnown && current?.scene.writeRejected"> · 写入失败</template></p>
            <Button v-if="current" variant="ghost" class="pi-summary-action" @click="jumpToRoundSummary"><ListChecks :size="15" aria-hidden="true" />本轮执行摘要</Button>
            <Button v-if="current" variant="ghost" class="pi-summary-action" @click="openOverlay($event, 'result')"><FileDiff :size="15" aria-hidden="true" />执行成果</Button>
          </section>
          <section><h2>来源</h2><p class="pi-summary-link"><FileText :size="15" aria-hidden="true" />{{ specTitle }}</p></section>
        </aside>
        <span class="sr-only" role="status" aria-atomic="true">{{ announce }}</span>
      </main>
    </div>

    <Sheet v-model:open="historySheet">
      <SheetContent side="left" class="pi-sheet pi-history-sheet" @close-auto-focus="returnFocus($event, 'history')">
        <SheetHeader class="pi-sheet-header"><SheetTitle>会话历史</SheetTitle><SheetDescription>{{ specTitle }}</SheetDescription></SheetHeader>
        <div class="pi-mobile-summary">
          <Button variant="outline" @click="newSession"><Plus :size="16" aria-hidden="true" />新会话</Button>
          <Button v-for="scene in sessions" :key="scene.id" variant="ghost" class="pi-session-title" :aria-current="selected.id === scene.id ? 'true' : undefined" @click="choose(scene)">
            <PiFeltAvatar :host="avatarHost(scene.host)" :size="25" />{{ scene.title }}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
    <Sheet v-model:open="summarySheet">
      <SheetContent side="right" class="pi-sheet" @close-auto-focus="returnFocus($event, 'summary')">
        <SheetHeader class="pi-sheet-header"><SheetTitle>会话摘要</SheetTitle><SheetDescription>{{ status }}<template v-if="outcomeKnown && current?.scene.writeRejected"> · 写入失败</template></SheetDescription></SheetHeader>
        <div v-if="current" class="pi-mobile-summary">
          <Button variant="ghost" @click="jumpToRoundSummary">本轮执行摘要</Button>
          <Button variant="ghost" @click="openOverlay($event, 'result')">执行成果</Button>
        </div>
      </SheetContent>
    </Sheet>
    <Sheet v-model:open="settingsOpen">
      <SheetContent side="right" class="pi-sheet" @close-auto-focus="returnFocus($event, 'settings')">
        <SheetHeader class="pi-sheet-header"><SheetTitle>运行设置</SheetTitle><SheetDescription>下一轮权限</SheetDescription></SheetHeader>
        <div class="pi-mobile-summary">
          <RadioGroup v-if="selected.host === 'grok'" v-model="readOnly" aria-label="下一轮权限">
            <label class="permission-choice"><RadioGroupItem value="edit" />编辑原工程</label>
            <label class="permission-choice"><RadioGroupItem value="read" />只读分析</label>
          </RadioGroup>
          <template v-else-if="selected.host === 'dsh'">
            <p>DeepSeek Harness · 只读分析</p>
            <p>可读取本轮授权的主工程材料，并在回复中给出建议。</p>
          </template>
          <p v-else>Pi · 隔离执行</p>
        </div>
      </SheetContent>
    </Sheet>
    <Dialog :open="detail !== null" @update:open="!$event && (detail = null)">
      <DialogContent v-if="detailsRound" :class="detail?.kind === 'result' ? 'pi-review-dialog' : ''" @close-auto-focus="returnFocus($event, 'detail')">
        <DialogHeader>
          <DialogTitle>{{ detail?.kind === 'result' ? '执行成果' : '本轮日志' }}</DialogTitle>
          <DialogDescription>{{ hostLabel[detailsRound.scene.host] }} · {{ roundPermission(detailsRound) }} · {{ labelFor(detailsRound, detailsRound.scene, false) }}</DialogDescription>
        </DialogHeader>
        <div :class="detail?.kind === 'result' ? 'pi-review-body' : 'trace-details'">
          <div class="pi-review-files">
            <p v-if="detail?.kind === 'trace'">{{ detailsRound.prompt }}</p>
            <template v-if="detailsRound.stage === 'not-started'">
              <p class="pi-issue">{{ detailsRound.scene.preflightIssue }}</p>
              <p>作业未启动，草稿已保留。</p>
            </template>
            <p v-else-if="detailsRound.stage !== 'completed'">{{ detailsRound.stage === 'stopped' ? '已停止 · 结果待核对' : '结果待核对' }}</p>
            <template v-else>
              <p v-if="detailsRound.scene.writeRejected" class="pi-issue">写入失败 · 文件写入授权被拒</p>
              <p><strong>{{ outcomeLabel[detailsRound.scene.outcome] }}</strong></p>
              <p v-if="detailsRound.scene.writeRejected || ['changed', 'observed', 'isolated'].includes(detailsRound.scene.outcome)" class="path-text">{{ mainFile }}</p>
              <template v-if="detail?.kind === 'result'">
                <pre v-if="['changed', 'isolated'].includes(detailsRound.scene.outcome)" class="result-diff">{{ mockDifference }}</pre>
                <template v-if="detailsRound.scene.outcome === 'observed'">
                  <pre class="result-diff">{{ observedDifference }}</pre>
                  <p>已确认的 Agent 文件写入为 0 项。</p>
                </template>
                <p v-if="detailsRound.scene.outcome === 'isolated'">原工程尚未接收此隔离成果。</p>
              </template>
            </template>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
.prototype-label { color: var(--quiet); font-size: 11px; white-space: nowrap; }
.review-viewport { overflow: auto; scrollbar-width: thin; }
.review-transcript { display: grid; }
.pi-round { display: grid; gap: 12px; min-inline-size: 0; }
.round-meta { display: flex; flex-wrap: wrap; gap: 5px 10px; align-items: center; color: var(--quiet); font-size: 12px; }
.round-meta strong { color: var(--foreground); }
.round-meta [data-slot='button'] { min-height: 26px; color: var(--quiet); }
.request-line { display: flex; justify-content: end; }
.request-line p { max-inline-size: 88%; overflow-wrap: anywhere; white-space: pre-wrap; }
.trace-trigger { width: 100%; height: auto; min-height: 38px; background: transparent; border-color: var(--border); padding: 0 11px; }
.trace-trigger .pi-execution-status { flex: 1; text-align: start; }
.trace-trigger[data-state='open'] > svg { rotate: 90deg; }
.trace-details { color: var(--quiet); padding: 8px 12px; overflow-wrap: anywhere; }
.answer-line { border: 1px solid var(--border); background: var(--card); border-radius: 13px; padding: 12px 14px; font-size: 14px; line-height: 1.68; }
.next-permission { margin: 0 0 6px; font-weight: 600; font-size: 12px; }
.pi-composer-tools .pi-model-button { font-size: 12px; }
.permission-choice { display: flex; align-items: center; gap: 8px; min-height: 36px; cursor: pointer; }
.result-diff { border: 1px solid var(--border); background: var(--card); border-radius: 8px; padding: 12px; white-space: pre-wrap; }
.session-folder { display: flex; align-items: center; gap: 7px; padding: 6px 2px; color: var(--pi-ink); font-weight: 600; }
.session-folder svg { flex: none; }
.pi-history-list .pi-session-title { justify-content: start; min-height: 48px; }
.pi-history-search { position: relative; }
.pi-history-search svg { position: absolute; inset-inline-start: 11px; top: 10px; color: var(--quiet); }
.pi-history-search [data-slot='input'] { padding-inline-start: 34px; }
.pi-history-tabs { display: flex; border-radius: 999px; margin-block: 7px 12px; background: var(--pi-chrome-hover); }
.pi-history-tabs button { flex: 1; border-radius: inherit; font-weight: 600; }
.pi-history-tabs button[aria-pressed='true'] { background: var(--card); color: var(--pi-ink); }
</style>

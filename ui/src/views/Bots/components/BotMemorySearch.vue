<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import {
  ArrowUpRight, BookOpen, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Folder,
  History, LockKeyhole, Search, ShieldCheck, Sparkles, X,
} from '@lucide/vue'
import { ExtensionPrompt, canOpenExtensions, shouldOfferExtension } from '@/features/desktop-extensions'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter, useDialogSnapshot } from '@/components/ui/dialog'
import SingleSelect from '@/components/SingleSelect.vue'
import { ApiError, dateLabel, errorMessage } from '@/services/workbench'
import {
  desktopMemory, memoryFeedback, searchBotRecords, validateBotSearch, type Assistant, type BotSearchHit,
  type DesktopMemoryStatus, type MemoryAction, type MemorySearchTrace, type SearchGroup,
} from '@/services/workbench-bots'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  projects: Array<{ id: string; name: string; rootPath?: string }>
  bots?: Array<{ id: string; name: string }>
  assistants?: ReadonlyMap<string, Assistant>
  initialProject?: string
  readOnly: boolean
}>()
const emit = defineEmits<{ navigate: [hit: BotSearchHit] }>()
const labels = {
  conversation_round: '普通问答', episodic_log: '情景工作日志', delivery_summary: '交付摘要',
  personal_memory: '个人记忆', project_fact: '项目事实', experience:'工作经验',
}
const types = [{ value: 'all', label: '全部类型' }, ...Object.entries(labels).map(([value,label]) => ({value,label}))]
const assistantsList = computed(() => [{ value:'', label:'全部助手' },
  ...(props.bots ?? []).map(b => ({value:b.id,label:b.name}))])
const projectLabel = (p:{name:string;id:string}) => p.name + ' · ' + p.id.slice(0,8)
const projectOptions = computed(() => [{value:'',label:'全部工程'},
  ...props.projects.map(p => ({ value: p.id, label: projectLabel(p), description: p.rootPath || p.id }))])
const phases = {
  unsupported:['',''], off:['未启用','当前使用基础搜索，可在此工程启用增强检索。'],
  sleeping:['休眠','已释放本机索引进程。再次检索时自动恢复。'],
  restoring:['正在恢复','原搜索仍可用，恢复后请重新检索。'],
  starting:['正在准备','正在核对资料并建立本机索引，原搜索仍可用。'],
  ready:['已就绪','按需检索，资料和语义模型留在本机。'],
  fallback:['同步异常','未能核实本机模型、资料或服务状态。当前仅用原搜索，请检查安装包和工程权限。'],
  clearing:['已停用 · 清理中','已停止增强读写，正在核对检索副本和向量。'],
  retry:['已停用 · 待清理','清理尚未核实，完成前不能重新启用。'],
  cleared:['已停用 · 已清除','本机检索副本和向量已清除，原有资料已保留。'],
}
const fallback = {discarded:'已调用，结果失效或超时，已回退',off:'工程未启用', unavailable:'增强不可用或准备中', excluded:'范围不适用', unsafe:'没有合规短词'}
const pid = ref(props.initialProject || ''), assistant = ref(''), kind = ref('all'), term = ref(''), since = ref(''), until = ref('')
const project = computed(() => props.projects.find(p => p.id === pid.value))
const status = ref<DesktopMemoryStatus>()
const error = ref(''), controlError = ref(''), busy = ref(false), managing = ref(false)
const dialog = ref<'enable'|'disable'>()
const { displayed: shownDialog, release: releaseDialog } = useDialogSnapshot(() => dialog.value)
const selected = ref<BotSearchHit>()
const groups = ['primary','related'] as const
const groupNames = { primary:'主要结果', related:'相关线索' }
const emptyPage = (open:boolean) => ({hits:[] as BotSearchHit[], total:0, offset:0, open})
const pages = ref({ primary:emptyPage(true), related:emptyPage(false) })
const done = ref(false)
const trace = ref<MemorySearchTrace>()
const searchBox = ref<HTMLElement>(), controls = ref<HTMLElement>()
const dateFields = ref<HTMLElement>(), resultList = ref<HTMLElement>(), inspector = ref<HTMLElement>()
const dateError = computed(() => !!since.value && !!until.value && since.value > until.value)
const denied = ref(false)
const warning = computed(() => status.value?.phase === 'fallback' || status.value?.phase === 'retry')
const installOpen = ref(false)
const missing = computed(() => status.value?.runtimeMissing && ['off', 'fallback', 'cleared'].includes(status.value.phase))
const canInstall = computed(() => canOpenExtensions.value && !props.readOnly)
function offerInstall() {
  shouldOfferExtension('claude-mem')
  installOpen.value = true
}
const pageSize = 25
const composing = ref(false)
let searchRequest:AbortController | undefined, controlRequest:AbortController | undefined
let timer:ReturnType<typeof setTimeout> | undefined
let trigger:HTMLElement | undefined
const scope = computed(() => {
  if (!pid.value || status.value?.phase !== 'ready') return '仅用 YSS 原搜索'
  const privateName = assistantsList.value.find(b => b.value === assistant.value)?.label
  const parts = []
  if (['project_fact','experience','all'].includes(kind.value)) parts.push('项目共享事实')
  if (assistant.value && privateName && ['personal_memory','all'].includes(kind.value))
    parts.push(privateName + '的工程私用记忆')
  return parts.join(' + ') || '当前筛选仅用原搜索'
})
const stale = ref(false), checkedAt = ref(''), verifying = ref(false)
let receipt: {version:string; enhanced:boolean} | undefined
let logicalId = ''
const feedbackId = ref(''), feedbackNote = ref(''), voting = ref(false)
async function rate(helpful: boolean) {
  const id = feedbackId.value
  if (!id || voting.value) return
  voting.value = true
  try {
    await memoryFeedback(pid.value, assistant.value, id, helpful)
    if (id === feedbackId.value) { feedbackNote.value = '已收到反馈'; feedbackId.value = '' }
  } catch {
    if (id === feedbackId.value) feedbackNote.value = '反馈不可用，请重新检索。'
  } finally { voting.value = false }
}
let verification = 0
function expireResults() {
  clearResults()
  stale.value = true
}
function clearResults() {
  verification++
  verifying.value = stale.value = false
  receipt = undefined
  feedbackId.value = feedbackNote.value = ''
  checkedAt.value = ''
  searchRequest?.abort()
  pages.value = {primary:emptyPage(true),related:emptyPage(false)}
  selected.value = undefined
  trace.value = undefined
  done.value = busy.value = false
  error.value = ''
  denied.value = false
}
function focusQuery() { searchBox.value?.querySelector('input')?.focus() }
function focusStart() { dateFields.value?.querySelector('input')?.focus() }
function clearDates() {
  since.value = until.value = ''
  void nextTick(focusStart)
}
function restoreFocus() {
  if (trigger?.isConnected && !trigger.matches(':disabled')) trigger.focus()
  else (controls.value?.querySelector('button:not(:disabled)') as HTMLElement | null ?? controls.value)?.focus()
}
function show(action:'enable'|'disable', event:MouseEvent) {
  trigger = event.currentTarget as HTMLElement
  dialog.value = action
}
function cancelControl() {
  clearTimeout(timer)
  controlRequest?.abort()
  managing.value = false
}
async function refresh(action?:MemoryAction) {
  if (!pid.value || props.readOnly || !project.value || managing.value) return
  cancelControl()
  const controller = new AbortController()
  controlRequest = controller
  const previous = status.value
  managing.value = !!action
  if (action === 'disable' && (busy.value || trace.value?.state === 'used')) clearResults()
  try {
    const result = await desktopMemory(pid.value,controller.signal,
      action && previous ? {action,revision:previous.revision} : undefined)
    if (controller.signal.aborted) return
    if (previous && previous.revision !== result.revision) {
      // The status poll can lag behind a successful search. Validate that
      // search's own receipt before dropping newly verified evidence.
      if (done.value && (previous.catalog !== result.catalog || trace.value?.state === 'used')) {
        if (receipt) await verifyCurrent(true)
        else expireResults()
        if (controller.signal.aborted) return
      }
      if (dialog.value && !action) controlError.value = '资料已变化，请重新核对后确认。'
      else controlError.value = ''
      dialog.value = undefined
    } else controlError.value = ''
    const waitingForCleanup = previous?.phase === 'clearing' && controls.value === document.activeElement
    status.value = result
    if (waitingForCleanup && result.phase !== 'clearing') void nextTick(restoreFocus)
    if (action) dialog.value = undefined
    if (result.phase !== 'unsupported') {
      const delay = ['starting','clearing','restoring'].includes(result.phase) ? 500 : 4000
      timer = setTimeout(() => void refresh(),delay)
    }
  } catch (err) {
    if (controller.signal.aborted) return
    clearResults()
    dialog.value = undefined
    status.value = undefined
    controlError.value = err instanceof ApiError && err.status === 403
      ? '当前无法查看该工程的增强状态。请核对权限或切换工程。'
      : errorMessage(err)
  } finally {
    if (!controller.signal.aborted) {
      managing.value = false
      if (action) void nextTick(restoreFocus)
    }
  }
}
watch([pid, () => props.readOnly, () => project.value?.id], () => {
  cancelControl()
  clearResults()
  assistant.value = ''
  dialog.value = undefined
  status.value = undefined
  installOpen.value = false
  controlError.value = ''
  if (pid.value && !project.value) { pid.value = ''; return }
  void refresh()
}, {immediate:true})
watch([assistant,kind,term,since,until], clearResults, {flush:'sync'})
watch(assistantsList, list => {
  if (!list.some(item => item.value === assistant.value)) assistant.value = ''
})
async function verifyCurrent(hide = false) {
  const snapshot = receipt
  if (!snapshot) return !done.value || props.readOnly
  const seq = ++verification
  if (hide) verifying.value = true
  let valid = false
  try {
    const result = await validateBotSearch(pid.value, assistant.value, snapshot.version, snapshot.enhanced, AbortSignal.timeout(3000))
    valid = result.valid[0] === true
  } catch { /* Unverified evidence must not remain visible. */ }
  if (receipt !== snapshot || verification !== seq) return false
  if (!valid) { expireResults(); return false }
  verified()
  return true
}
function verified() {
  verifying.value = false
  checkedAt.value = new Date().toLocaleTimeString()
}
function recheck() { void verifyCurrent(true) }
function visible() {
  if (document.hidden) {
    if (receipt) verifying.value = true
  } else recheck()
}
useRealtimeTopic('bots:overview', recheck, { includeResync: true })
const safetyCheck = setInterval(() => {
  if (!document.hidden && receipt && !verifying.value) void verifyCurrent()
}, 2000)
window.addEventListener('focus', recheck)
document.addEventListener('visibilitychange', visible)
onScopeDispose(() => {
  clearInterval(safetyCheck)
  window.removeEventListener('focus', recheck)
  document.removeEventListener('visibilitychange', visible)
  cancelControl()
  clearResults()
})

async function toggle(group:SearchGroup) {
  if (busy.value || managing.value || !done.value) return
  const page = pages.value[group]
  if (page.open) {
    page.open = false
    if (selected.value && page.hits.includes(selected.value)) selected.value = undefined
    return
  }
  if (receipt && !await verifyCurrent()) return
  if (!done.value || page !== pages.value[group]) return
  if (!page.hits.length && page.total) await search(group, 0)
  else page.open = true
}

async function search(requested?:SearchGroup, start = 0) {
  if (busy.value || managing.value || composing.value) return
  const group = requested ?? 'primary'
  const previous = receipt
  if (!requested) {
    if (!logicalId || !error.value)
      logicalId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('')
    clearResults()
  }
  const value = term.value.trim()
  if (dateError.value) {
    error.value = '开始日期不能晚于结束日期。'
    focusStart()
    return
  }
  if (!value) {
    error.value = '请输入检索词。'
    focusQuery()
    return
  }
  const controller = new AbortController()
  searchRequest = controller
  busy.value = true
  try {
    const result = await searchBotRecords(value, {
      projectId:pid.value, assistantId:assistant.value, type:kind.value,
      since:since.value && since.value+'T00:00:00', until:until.value && until.value+'T23:59:59.999',
      group, limit:pageSize, offset:start, queryId:logicalId,
    },controller.signal)
    if (controller.signal.aborted) return
    if (requested && previous?.version !== result.scopeVersion) { expireResults(); return }
    if (result.scopeVersion) {
      const enhanced = result.memoryTrace?.state === 'used'
      const check = await validateBotSearch(pid.value, assistant.value, result.scopeVersion, enhanced,
        AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]))
      if (controller.signal.aborted) return
      if (!check.valid[0]) { expireResults(); return }
      verification++
      receipt = {version: result.scopeVersion, enhanced}
    }
    verified()
    const grouped = result.primaryTotal !== undefined
    const isClue = (h:BotSearchHit) => h.relevance === 'related' || h.memoryMatch === 'related'
    const {primary,related} = pages.value
    primary.total = result.primaryTotal ?? Math.max(0,result.total - (result.memoryTrace?.related ?? 0))
    related.total = result.relatedTotal ?? result.memoryTrace?.related ?? 0
    // Older services return one mixed page. Never auto-select a weak match.
    if (!grouped) related.hits = result.hits.filter(isClue)
    const page = pages.value[group]
    if (selected.value && page.hits.includes(selected.value)) selected.value = undefined
    page.hits = result.hits.filter(h=>isClue(h) === (group === 'related'))
    page.offset = start
    page.open = true
    if (group === 'primary') selected.value = page.hits[0]
    trace.value = result.memoryTrace
    if (!feedbackNote.value) feedbackId.value = result.feedbackId ?? ''
    done.value = true
    if (!requested && missing.value && canInstall.value && status.value?.phase === 'fallback' &&
        result.memoryTrace?.state === 'unavailable' && shouldOfferExtension('claude-mem')) {
      installOpen.value = true
    }
    if (requested) {
      await nextTick()
      if (!controller.signal.aborted) resultList.value?.querySelector<HTMLElement>('#search-' + group + ' .hit')?.focus()
    }
  } catch (err) {
    if (controller.signal.aborted) return
    if (requested || err instanceof ApiError && err.status === 409) { expireResults(); return }
    if (err instanceof ApiError && err.status === 403 && !err.message.includes('敏感')) {
      denied.value = true
    } else {
      error.value = errorMessage(err)
    }
    focusQuery()
  } finally { if (searchRequest === controller) busy.value = false }
}
async function inspect(hit:BotSearchHit, navigate = false) {
  if (receipt && !await verifyCurrent()) return
  if (hit.memoryMatch) await refresh()
  if (!groups.some(group=>pages.value[group].open && pages.value[group].hits.includes(hit))) return
  selected.value = hit
  if (navigate) {
    emit('navigate', hit)
    return
  }
  await nextTick()
  // 窄窗中详情排在整页结果之后，点选时将当前依据带到视口内。
  const details = inspector.value
  if (details && getComputedStyle(details).position !== 'sticky') {
    details.scrollIntoView({ block: 'nearest' })
  }
}
const match = (h:BotSearchHit) => h.memoryMatch === 'related' ? '线索' : h.memoryMatch === 'both' || (h.memoryMatch === 'semantic' && h.original)
  ? '精确 + 语义' : h.memoryMatch === 'semantic' ? '语义' : '精确'
const sourceLabel = computed(() => {
  const hit = selected.value
  if (!hit) return pages.value.related.total ? '未选择资料' : '无匹配结果'
  const source = !hit.memoryMatch ? 'YSS 原搜索' : hit.original ? '两路合并，保留一条' : '增强检索'
  return source + ' · ' + match(hit) + '匹配'
})
function origin(hit:BotSearchHit) {
  const name = props.projects.find(p => p.id === hit.projectId)
  const bot = props.bots?.find(b => b.id === hit.assistantId)
  return [name && projectLabel(name),bot?.name].filter(Boolean).join(' · ')
}
</script>

<template>
  <section class="bot-ui-surface memory-search" aria-label="本机跨会话检索" data-glass-surface>
    <header class="bot-ui-surface-header">
      <h4 class="bot-ui-surface-title"><Search :size="16" />本机跨会话检索</h4>
      <span v-if="done && !verifying" class="bot-ui-pill" role="status">主要结果 {{ pages.primary.total }} 条 · 相关线索 {{ pages.related.total }} 条</span>
    </header>
    <div class="filters">
      <SingleSelect v-model="pid" :options="projectOptions" aria-label="按检索工程筛选" class="w-full" content-class="memory-menu" />
      <SingleSelect v-model="assistant" :options="assistantsList" aria-label="按检索助手筛选" class="w-full" content-class="memory-menu" />
      <SingleSelect v-model="kind" :options="types" aria-label="按检索记录类型筛选" class="w-full" content-class="memory-menu" />
    </div>
    <div v-if="!pid" class="service">
      <Folder :size="16" /><p class="service-copy">全部工程仅使用原搜索，选择单一工程可查看本机增强状态。</p>
    </div>
    <div v-else-if="status && status.phase !== 'unsupported'" ref="controls" tabindex="-1" class="service" :class="{ warn: warning }">
      <CircleAlert v-if="warning" :size="18" />
      <LoadingIndicator v-else-if="['starting','clearing','restoring'].includes(status.phase)" active :delay="0" />
      <Sparkles v-else :size="18" />
      <div class="service-copy" role="status">
        <div class="row">
          <strong>本地增强检索</strong>
          <span class="bot-ui-pill" :data-tone="warning ? 'warn' : status.phase === 'ready' ? 'success' : 'neutral'">
            {{ missing ? '未安装' : phases[status.phase][0] }}
          </span>
        </div>
        <p v-if="missing" class="mt-0.5">
          当前使用基础搜索。{{ status.phase === 'fallback' ? '已保留本工程的启用设置。' : '安装后可在本工程启用。' }}
          <template v-if="!canInstall">请到本机桌面工作台安装扩展。</template>
        </p>
        <p v-else class="mt-0.5">{{ phases[status.phase][1] }}</p>
        <p v-if="status.phase === 'ready' && !status.facts && !status.personal">暂无可增强资料。</p>
      </div>
      <div class="row ml-auto">
        <Button v-if="['ready','starting','restoring','sleeping','fallback'].includes(status.phase)" variant="outline"
          :disabled="managing" @click="show('disable', $event)">停用并清理</Button>
        <Button v-if="missing && canInstall" :disabled="managing" @click="offerInstall">{{ status.phase === 'fallback' ? '补装组件' : '安装组件' }}</Button>
        <Button v-if="!missing && ['off','cleared'].includes(status.phase)"
          :disabled="managing" @click="show('enable', $event)">{{ status.phase === 'off' ? '启用增强' : '重新启用' }}</Button>
        <Button v-if="warning && !missing" :disabled="managing" @click="refresh(status.phase === 'retry' ? 'cleanup' : 'retry')">
          {{ status.phase === 'retry' ? '重试清理' : '重试准备' }}
        </Button>
      </div>
    </div>
    <div v-else-if="controlError" ref="controls" tabindex="-1" role="alert" class="service warn">
      <CircleAlert :size="18" /><p class="service-copy">{{ controlError }}</p>
      <Button variant="outline" @click="refresh()">刷新状态</Button>
    </div>
    <LoadingIndicator v-else-if="!readOnly && !status" active label="正在核对本机增强状态…" />
    <p v-if="controlError && status" role="alert" class="notice">{{ controlError }}</p>

    <form class="grid gap-2" @submit.prevent="search()">
      <div class="flex items-center gap-2">
        <div ref="searchBox" class="query relative min-w-0 flex-1">
          <Input v-model="term" aria-label="检索词" autocomplete="off" placeholder="输入简短检索词，查找事实、记忆和历史"
            :aria-invalid="!!error && !dateError" :aria-describedby="error && !dateError ? 'bot-search-error' : undefined"
            @compositionstart="composing = true" @compositionend="composing = false" />
          <Button v-if="term" type="button" variant="ghost" size="icon-xs" aria-label="清空检索词"
            class="absolute top-1/2 right-px -translate-y-1/2" @click="term = ''; focusQuery()"><X /></Button>
        </div>
        <Button type="submit" :disabled="busy || managing"><Search />检索</Button>
      </div>
      <div ref="dateFields" class="row dates">
        <label>起 <Input v-model="since" type="date" aria-label="开始日期"
          :aria-invalid="!!error && dateError" :aria-describedby="error && dateError ? 'bot-search-error' : undefined" /></label>
        <label>止 <Input v-model="until" type="date" aria-label="结束日期"
          :aria-invalid="!!error && dateError" :aria-describedby="error && dateError ? 'bot-search-error' : undefined" /></label>
        <Button v-if="since || until" type="button" variant="ghost" @click="clearDates">清除日期</Button>
      </div>
      <p v-if="error" id="bot-search-error" role="alert" class="text-destructive">{{ error }}</p>
    </form>
    <div v-if="!denied" class="row muted"><ShieldCheck :size="15" />增强范围 · {{ scope }}</div>
    <p v-if="status?.phase === 'ready' && trace && ['unavailable','discarded','off'].includes(trace.state)" class="notice" role="status">
      增强检索已就绪。保留本次原搜索结果，重新检索可使用增强。
    </p>
    <div v-if="done && !verifying && (feedbackId || feedbackNote)" class="row muted" role="status">
      <template v-if="feedbackId">
        本次检索
        <Button size="sm" variant="outline" :disabled="voting" @click="rate(true)">有帮助</Button>
        <Button size="sm" variant="outline" :disabled="voting" @click="rate(false)">无帮助</Button>
      </template>
      <span>{{ feedbackNote }}</span>
    </div>
    <LoadingIndicator v-if="busy" active label="正在检索…" />
    <div v-if="denied" class="empty" role="alert">
      <LockKeyhole :size="20" /><strong>当前范围不可检索</strong><p>请核对权限，或选择其他工程、助手和资料类型。</p>
    </div>
    <p v-else-if="stale" role="status" class="notice">资料或访问权限已变化，请重新检索。</p>
    <div v-else-if="done && !verifying" class="results">
      <section ref="resultList" class="result-list">
        <div v-if="!pages.primary.total" class="empty" role="status">
          <Search :size="20" />
          <strong>{{ pages.related.total ? '未找到直接依据' : '未找到匹配的资料' }}</strong>
          <p>{{ pages.related.total ? '可展开相关线索自行核对。Bot 不会使用这些线索。' : '请核对筛选范围或更换关键词。' }}</p>
        </div>
        <template v-for="group in groups" :key="group">
          <template v-if="pages[group].total">
            <h5>
              <Button variant="ghost" type="button" class="group-toggle" :aria-expanded="pages[group].open"
                :aria-controls="'search-' + group" :disabled="busy || managing" @click="toggle(group)">
                <ChevronDown v-if="pages[group].open" /><ChevronRight v-else />
                {{ groupNames[group] }} · {{ pages[group].total }} 条
                <span v-if="group === 'related'" class="muted">仅供核对</span>
              </Button>
            </h5>
            <div v-show="pages[group].open" :id="'search-' + group" class="result-list">
              <Button variant="outline" type="button" v-for="hit in pages[group].hits" :key="hit.id" class="hit"
                :aria-pressed="selected?.id === hit.id" aria-controls="bot-search-details" @click="inspect(hit)">
                <span class="row">
                  <BotAvatar v-if="hit.assistantId" :avatar="assistants?.get(hit.assistantId)?.settings.avatar" :identity="hit.assistantId" :size="20" />
                  <BookOpen v-else-if="hit.type === 'project_fact'" /><History v-else />
                  {{ hit.experience ? '工作经验' : labels[hit.type] }}
                  <span class="bot-ui-pill ml-auto" :data-tone="hit.memoryMatch && hit.memoryMatch !== 'exact' ? 'brand' : 'neutral'">{{ match(hit) }}</span>
                </span>
                <strong>{{ hit.title }}</strong>
                <span v-if="hit.limitation" class="muted">{{ hit.limitation }}</span>
                <span v-else-if="hit.fragments && hit.snippet.length > 68" class="muted">包含多项条件，请展开核对完整依据</span>
                <span v-else class="muted" :class="{ 'line-clamp-3': !hit.fragments }">{{ hit.snippet }}</span>
                <span v-if="origin(hit)" class="muted">{{ origin(hit) }}</span>
              </Button>
              <nav v-if="pages[group].total > pageSize" class="row" :aria-label="groupNames[group]+'翻页'">
                <Button variant="outline" :disabled="busy || !pages[group].offset"
                  @click="search(group, Math.max(0, pages[group].offset - pageSize))"><ChevronLeft />上一页</Button>
                <span>{{ 1 + Math.floor(pages[group].offset / pageSize) }} / {{ Math.ceil(pages[group].total / pageSize) }}</span>
                <Button variant="outline" :disabled="busy || pages[group].offset + pageSize >= pages[group].total"
                  @click="search(group, pages[group].offset + pageSize)">下一页<ChevronRight /></Button>
              </nav>
            </div>
          </template>
        </template>
      </section>
      <aside id="bot-search-details" ref="inspector" class="inspector" aria-label="来源与依据">
        <h5>来源与依据</h5>
        <template v-if="selected">
          <div class="row muted">
            {{ origin(selected) }}{{ selected.type === 'project_fact' ? ' · 工程共享' : '' }}
            <span v-if="selected.sourceVersion" class="bot-ui-pill ml-auto" :title="selected.sourceVersion">
              版本 {{ selected.sourceVersion.slice(0, 8) }}
            </span>
          </div>
          <p v-if="selected.relevance === 'related'" class="notice">相关线索仅供核对，Bot 不会选入或引用。</p>
          <p v-if="selected.matchReasons?.length" class="reasons">{{ selected.limitation || selected.matchReasons.join(' · ') }}</p>
          <strong>{{ selected.title }}</strong>
          <section v-if="selected.fragments?.length" class="space-y-1" aria-label="本次可引用依据">
            <span class="muted">本次依据 · 适用条件及例外</span>
            <blockquote v-for="(part, index) in selected.fragments" :key="index" class="whitespace-pre-wrap border-l-2 pl-2">{{ part }}</blockquote>
          </section>
          <details v-if="selected.evidenceStatus && selected.evidence" :key="'source-'+selected.id+'-'+selected.sourceVersion" class="rounded-lg border p-2">
            <summary class="cursor-pointer font-semibold">查看完整原件</summary>
            <p class="mt-2 whitespace-pre-wrap">{{ selected.evidence }}</p>
          </details>
          <p v-else class="whitespace-pre-wrap">{{ selected.evidence || selected.snippet }}</p>
          <p v-if="selected.experience" class="muted">验证依据 · {{ selected.experience.evidence }}</p>
          <div class="row muted">
            <template v-if="selected.memoryMatch"><Check :size="14" />YSS 已确认 · </template>{{ dateLabel(selected.updatedAt) }}
          </div>
          <details v-if="selected.evolution?.length" :key="selected.id" class="rounded-lg border p-2">
            <summary class="cursor-pointer font-semibold">结论演进 · {{ selected.evolution.length }} 个节点</summary>
            <ol class="mt-2 space-y-2">
              <li v-for="(node,i) in selected.evolution" :key="i">
                <b>{{ i ? '已被替代' : '当前有效' }} · v{{ node.revision }}</b>
                <p class="muted">{{ dateLabel(node.updatedAt) }} · {{ node.source === 'manual' ? '人工核对' : node.source ? '来源已记录' : '未记录来源' }}</p>
                <p v-if="node.reason">{{ node.reason }}</p>
              </li>
            </ol>
            <p v-if="selected.evolution.length === 1" class="muted">没有可核验的前序结论。</p>
          </details>
          <p class="muted">核验于 {{ checkedAt }} · {{ match(selected) }}匹配</p>
          <Button v-if="selected.conversationId || (selected.deliveryId && selected.specId)" variant="outline" class="justify-self-start" @click="inspect(selected, true)">
            跳转原处<ArrowUpRight />
          </Button>
        </template>
        <p v-else class="muted">{{ pages.primary.total ? '选择一条资料查看依据。' : pages.related.total ? '展开后选择一条线索查看原件。' : '没有可查看的匹配记录。' }}</p>
        <section v-if="trace" class="trace">
          <h5 class="row"><History :size="14" />检索追踪</h5>
          <dl>
            <dt>YSS 原搜索</dt><dd>精确命中 {{ trace.original }} 条</dd>
            <dt>Claude-Mem</dt>
            <dd v-if="trace.state === 'used'">已调用，主要结果 {{ trace.enhanced }} 条，含语义 {{ trace.semantic }} 条</dd>
            <dd v-else>{{ trace.state === 'discarded' ? '' : '未调用，' }}{{ fallback[trace.state] }}</dd>
            <dt>本次结果</dt><dd>{{ sourceLabel }}</dd>
            <dt>采用情况</dt><dd>{{ selected ? '仅供查看' : '未采用' }}</dd>
          </dl>
        </section>
      </aside>
    </div>
    <ExtensionPrompt v-if="canInstall" v-model:open="installOpen" component-id="claude-mem" @closed="refresh()" />
    <Dialog :open="!!dialog" @update:open="open => { if (!open && !managing) dialog = undefined }">
      <DialogContent v-if="status && project" class="memory-confirm" :show-close-button="!managing" @close-auto-focus.prevent="releaseDialog(); restoreFocus()">
        <DialogTitle class="pr-7">{{ shownDialog === 'enable' ? '启用本机增强检索' : '停用并清理增强副本' }}</DialogTitle>
        <DialogDescription>{{ project.name }} · {{ project.rootPath || project.id }}</DialogDescription>
        <template v-if="shownDialog === 'enable'">
          <div class="preview">
            <div class="row"><BookOpen :size="15" />项目共享事实 <b class="ml-auto">{{ status.facts }} 条</b></div>
            <div class="row"><LockKeyhole :size="15" />工程私用记忆 <b class="ml-auto">{{ status.personal }} 条</b></div>
          </div>
          <p>纳入全部有效资料，后续自动跟随新增、修订和撤回。私用记忆按助手隔离，频道只增强共享事实。</p>
          <p>模型在本机运行。索引占用本机内存，重启后重建。原始对话、工具输出和通用偏好不纳入。</p>
        </template>
        <p v-else>立即停止本工程增强读写，清理检索副本和向量。保留原有资料、基础搜索和已安装的组件。</p>
        <DialogFooter>
          <Button variant="outline" :disabled="managing" @click="dialog = undefined">取消</Button>
          <Button :variant="shownDialog === 'enable' ? 'default' : 'destructive'" :disabled="managing" @click="dialog && refresh(dialog)">
            {{ managing ? '正在提交…' : shownDialog === 'enable' ? '确认启用' : '确认停用并清理' }}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
</template>

<style scoped>
.memory-search, :global(.memory-confirm[data-slot=dialog-content]) {
  --primary: var(--workbench-action);
  --yss-color-primary-control: var(--workbench-action);
  --yss-color-primary-control-hover: var(--workbench-action-hover);
  color: var(--workbench-text);
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.memory-search {
  container-type: inline-size;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 14px;
  font-size: 12px;
}
.memory-search h5 { font-size: 12px; font-weight: 600; color: var(--workbench-title); }
.row, .service { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.muted, .dates, .trace dt, .service-copy p, .query button { color: var(--workbench-secondary); }
.filters { display: grid; grid-template-columns: 1.25fr 1fr 1fr; gap: 10px; }
.filters > * { min-width: 0; }
.service {
  padding: 10px 12px;
  gap: 10px;
  border-radius: 12px;
  color: var(--workbench-action-hover);
  background: var(--workbench-selection);
}
.service-copy { flex: 1 1 180px; min-width: 0; }
.service.warn, .service.warn p, .notice { color: var(--workbench-warning); background: var(--workbench-warning-bg); }
.notice { padding: 6px 10px; border-radius: 6px; }
.query input { padding-inline: 9px 30px; background: var(--workbench-surface); }
.dates { gap: 8px; }
.dates label { display: inline-flex; align-items: center; gap: 4px; }
.dates input { width: 140px; background: var(--workbench-surface); }
.memory-search input[aria-invalid=true] { border-color: var(--workbench-danger); }
.results { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, .85fr); gap: 14px; align-items: start; }
.result-list, .inspector, .trace { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: 8px; }
.group-toggle[data-slot=button] {
  width: 100%;
  justify-content: flex-start;
  height: auto;
  padding: 7px 4px;
  color: var(--workbench-title);
  font-size: 13px;
}
.group-toggle .muted { margin-left: auto; font-size: 12px; font-weight: normal; }
.reasons { color: var(--workbench-action-hover); }
.hit[data-slot=button] {
  height: auto;
  width: 100%;
  padding: 12px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  white-space: normal;
  text-align: left;
  color: inherit;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.6;
  border-radius: 8px;
}
.hit[data-slot=button][aria-pressed=true] {
  background: var(--workbench-selection);
  border-color: color-mix(in srgb, var(--workbench-action) 48%, var(--workbench-surface));
}
.inspector { padding: 12px; background: var(--workbench-surface); border: 1px solid var(--workbench-border); border-radius: 12px; }
.inspector > strong, .hit strong { font-size: 13px; color: var(--workbench-title); }
.trace { border-top: 1px solid var(--workbench-border); padding-top: 10px; }
.trace dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; }
.empty { display: grid; justify-items: center; gap: 6px; padding: 20px; border: 1px dashed var(--workbench-border); border-radius: 10px; text-align: center; }
:global(.memory-confirm[data-slot=dialog-content]) {
  width: min(420px, calc(100vw - 24px));
  max-height: 90dvh;
  overflow: auto;
  font-size: 13px;
  gap: 12px;
}
.preview { display: grid; gap: 8px; padding: 10px 12px; border-radius: 8px; background: var(--workbench-selection); }
.preview svg { color: var(--workbench-action); }
/* Select 菜单挂在抽屉之外，工程位置单独占一行。 */
:global(.memory-menu [data-slot=select-item] > span:has(.single-select-description)) {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 2px;
  overflow-wrap: anywhere;
}
:global(.memory-menu .single-select-description) {
  color: var(--workbench-secondary);
  white-space: normal;
  overflow-wrap: anywhere;
}
@container (width >= 560px) {
  .inspector { position: sticky; top: 10px; max-height: calc(100dvh - 110px); overflow-y: auto; }
}
@container (width < 560px) {
  .results { grid-template-columns: minmax(0, 1fr); }
  .filters { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .filters > :first-child { grid-column: 1 / -1; }
}
@media (width < 720px), (pointer: coarse) {
  .memory-search { padding: 12px; }
  .memory-search [data-slot=button], :global(.memory-confirm [data-slot=button]),
  :global(.memory-confirm [data-slot=dialog-close]), :global(.memory-menu [data-slot=select-item]) {
    min-height: 44px;
    min-width: 44px;
    border-radius: 8px;
  }
  :global(.memory-confirm [data-slot=dialog-close]) { display: grid; place-items: center; top: 4px; right: 4px; }
  .memory-search :deep(.single-select-trigger), .memory-search input {
    height: 44px;
    min-height: 44px;
    font-size: 16px;
    border-radius: 8px;
  }
  .query input { padding-right: 44px; }
  .dates label { flex: 1 1 150px; min-width: 0; }
  .dates input { width: 100%; min-width: 0; }
}
@media (width < 380px) {
  .filters { grid-template-columns: minmax(0, 1fr); }
}
@media (forced-colors: active) {
  .hit[aria-pressed=true] { outline: 2px solid Highlight; outline-offset: -3px; }
}
</style>

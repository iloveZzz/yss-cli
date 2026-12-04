<script setup lang="ts">
import { computed, nextTick, useId, useTemplateRef, watch } from 'vue'
import { useWorkbenchFeedback } from '@/hooks/useWorkbenchMotion'
import { ChevronRight, Folder, FolderOpen, Plus, RotateCw, Search, Trash2, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import ControlTooltip from '@/components/ControlTooltip.vue'
import PiFeltAvatar from './PiFeltAvatar.vue'
import { dateLabel } from '@/services/workbench'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { agentHostLabels, jobStatusLabels } from '@/services/workbench-platform'
import type { AgentAttention, AgentSummary } from '@/services/workbench-agent'
import type { AgentSessionFolder } from '../useAgentSessionTree'

const props = defineProps<{
  folders: AgentSessionFolder[]
  specId: string
  activeSession: string
  activeRoundShown: boolean
  notice: string
  busy: boolean
  canStart: boolean
  loadMore: (specId: string) => Promise<void>
}>()
const emit = defineEmits<{
  new: [specId: string]
  choose: [specId: string, session: AgentSummary, item?: AgentAttention]
  refresh: []
  retry: [specId: string]
  remove: [specId: string, session: AgentSummary, trigger: EventTarget | null]
  toggle: [specId: string, open: boolean]
}>()
const filter = defineModel<string>('search', { required: true })
const pending = defineModel<boolean>('attention-only', { required: true })
const searchId = useId()
const history = useTemplateRef<HTMLElement>('history')
const feedback = useWorkbenchFeedback()
const labels: Record<AgentAttention['kind'], string> = {
  recovery: '需恢复', question: '待答复', answerFailed: '答复保存失败',
  interrupted: '中断待核对', failed: '运行失败', review: '待审阅'
}
async function clearSearch(event?: KeyboardEvent) {
  if (!filter.value) return
  event?.preventDefault()
  event?.stopPropagation()
  filter.value = ''
  await nextTick()
  document.getElementById(searchId)?.focus({ preventScroll: true })
}
function folderToggled(id: string, event: Event) {
  if (event.currentTarget instanceof HTMLDetailsElement) emit('toggle', id, event.currentTarget.open)
}
function visibleSessions(folder: AgentSessionFolder) {
  if (!folder.open) return []
  const sessions = folder.page?.sessions.slice(0, folder.limit) ?? []
  const selected = folder.page?.selectedSession
  if (folder.value === props.specId && selected?.id === props.activeSession && !filter.value.trim() && !pending.value &&
    !sessions.some((item) => item.id === selected.id)) sessions.push(selected)
  return sessions
}
const branches = computed(() => props.folders.map((folder) => {
  const sessions = visibleSessions(folder)
  const shown = new Set(sessions.map((item) => item.id))
  const hasMore = !!folder.page?.nextCursor || folder.page?.sessions.slice(folder.limit).some((item) => !shown.has(item.id))
  return { folder, sessions, hasMore }
}))
function attentionKey(session: AgentSummary, item: AgentAttention) {
  return JSON.stringify([session.jobId, item.kind, item.activityId ?? null])
}

watch(branches, (current, previous) => {
  const before = new Map(previous.map(entry => [entry.folder.value, entry]))
  for (const { folder, sessions } of current) {
    const prior = before.get(folder.value)
    const receipt = folder.liveUpdate
    if (!folder.open || !prior?.folder.open || !prior.folder.page ||
      prior.folder.page.version === folder.page?.version || !receipt?.()) continue

    const previousSessions = [...prior.folder.page.sessions]
    if (prior.folder.page.selectedSession) previousSessions.push(prior.folder.page.selectedSession)
    const existing = new Set(previousSessions.flatMap(session => session.attention.map(item => attentionKey(session, item))))
    const knownSessions = new Set(previousSessions.map(session => session.id))
    const eligible = prior.folder.page.nextCursor ? sessions.filter(session => knownSessions.has(session.id)) : sessions
    const added = eligible.flatMap(session => session.attention.flatMap((item, index) => {
      if (item.kind === 'question' && props.activeRoundShown && isActive(folder, session)) return []
      return existing.has(attentionKey(session, item)) ? [] : [{ session, index }]
    }))
    if (!added.length) continue
    const branch = history.value?.querySelector(`[data-workbench-session-folder="${CSS.escape(folder.value)}"]`)
    const summary = branch?.querySelector('[data-workbench-session-summary]')
    const single = added.length === 1 && added[0]?.index === 0 ? added[0] : undefined
    const direct = single && branch?.querySelector(`[data-workbench-session-attention="${CSS.escape(single.session.id)}"]`)
    if (feedback.highlight(receipt, direct, summary)) break
  }
}, { flush: 'post' })

async function revealMore(folder: AgentSessionFolder, sessions: AgentSummary[], event: MouseEvent) {
  const trigger = event.currentTarget
  if (folder.busy || !(trigger instanceof HTMLElement)) return
  const branch = trigger.closest('.pi-history-branch')
  const keepFocus = trigger === document.activeElement
  const shown = new Set(sessions.map((item) => item.id))
  const originalFilter = filter.value
  const originalAttention = pending.value
  await props.loadMore(folder.value)
  await nextTick()
  if (!keepFocus || originalFilter !== filter.value || originalAttention !== pending.value ||
    (document.activeElement !== trigger && (trigger.isConnected || document.activeElement !== document.body))) return
  const nextRow = [...(branch?.querySelectorAll<HTMLButtonElement>('.pi-session-title') ?? [])]
    .find((row) => row.dataset.sessionId && !shown.has(row.dataset.sessionId))
  nextRow?.focus()
}
function isActive(folder: AgentSessionFolder, session: AgentSummary) {
  return folder.value === props.specId && session.id === props.activeSession
}
</script>

<template>
  <section ref="history" class="pi-history" aria-label="Agent 会话列表">
    <div class="pi-history-heading">
      <h2>会话</h2>
      <ControlTooltip label="刷新会话">
        <Button type="button" variant="ghost" size="icon" aria-label="刷新会话" :disabled="busy" @click="emit('refresh')">
          <RotateCw :size="15" aria-hidden="true" />
        </Button>
      </ControlTooltip>
      <ControlTooltip label="新会话">
        <Button type="button" size="icon" class="pi-history-new" aria-label="新会话"
          :disabled="!canStart || !folders.some((folder) => folder.value === specId)" @click="emit('new', specId)">
          <Plus :size="18" aria-hidden="true" />
        </Button>
      </ControlTooltip>
    </div>
    <div class="pi-history-search">
      <Search :size="15" aria-hidden="true" />
      <Input :id="searchId" v-model="filter" type="text" placeholder="搜索会话"
        aria-label="搜索会话标题" @keydown.esc="clearSearch" />
      <Button v-if="filter" type="button" variant="ghost" size="icon-sm" aria-label="清除会话搜索" @click="clearSearch()">
        <X :size="14" aria-hidden="true" />
      </Button>
    </div>
    <div class="pi-history-filters" role="group" aria-label="筛选会话">
      <Button type="button" variant="ghost" size="sm" :aria-pressed="!pending" @click="pending = false">全部</Button>
      <Button type="button" variant="ghost" size="sm" :aria-pressed="pending" @click="pending = true">
        待处理
      </Button>
    </div>
    <p v-if="notice" class="pi-history-note" role="status">{{ notice }}</p>
    <p v-else-if="!branches.length" class="pi-history-note" role="status">暂无进行中的 Spec。</p>
    <div class="pi-history-folders">
      <div v-for="{ folder, sessions, hasMore } in branches" :key="folder.value" class="pi-history-folder" :data-current="folder.value === specId"
        :data-workbench-session-folder="folder.value">
        <details :open="folder.open" @toggle="folderToggled(folder.value, $event)">
          <summary class="pi-history-spec" :data-workbench-session-summary="!!folder.page?.attentionTotal || undefined" :title="[folder.label, folder.description].filter(Boolean).join(' · ')">
            <ChevronRight class="pi-history-chevron" :size="13" aria-hidden="true" />
            <FolderOpen v-if="folder.open" :size="16" aria-hidden="true" />
            <Folder v-else :size="16" aria-hidden="true" />
            <span class="pi-history-folder-title">{{ folder.label }}</span>
            <span v-if="folder.page?.attentionTotal" class="pi-history-folder-count">{{ folder.page.attentionTotal }} 待处理</span>
          </summary>
          <div v-if="folder.open" class="pi-history-branch" :aria-busy="folder.busy">
            <div v-if="folder.error" class="pi-history-retry">
              <p class="pi-history-note" role="alert">{{ folder.error }}</p>
              <Button type="button" variant="ghost" size="sm" :disabled="folder.busy" @click="emit('retry', folder.value)">重试</Button>
            </div>
            <LoadingSkeleton v-if="!folder.page && !folder.error" variant="text" :rows="2" label="正在读取会话" />
            <template v-if="folder.page">
              <p v-if="folder.page.sessions.some((session) => session.reviewError)" class="pi-history-note">部分成果尚待核实，刷新后查看最新状态。</p>
              <ul v-if="sessions.length" class="pi-history-list">
                <li v-for="session in sessions" :key="session.id" :data-selected="isActive(folder, session)">
                  <button type="button" class="pi-session-title" :title="session.title" :data-session-id="session.id"
                    :aria-current="isActive(folder, session) ? 'true' : undefined" @click="emit('choose', folder.value, session)">
                    <PiFeltAvatar :host="session.host ?? 'pi'" :size="22" />
                    <span class="pi-session-copy">
                      <strong>{{ session.title }}</strong>
                      <small>
                        {{ agentHostLabels[session.host ?? 'pi'] }} · {{ jobStatusLabels[session.status] ?? session.status }}<template v-if="session.workspaceMode !== 'direct'"> · 历史隔离运行</template>
                        · {{ dateLabel(session.updatedAt) }}
                      </small>
                    </span>
                  </button>
                  <button v-if="session.attention[0]" type="button" class="pi-session-attention"
                    :data-workbench-session-attention="session.id" :title="labels[session.attention[0].kind]" @click="emit('choose', folder.value, session, session.attention[0])">
                    {{ session.attention[0].status === 'saving' ? '答复保存中' : labels[session.attention[0].kind] }}
                  </button>
                  <Button type="button" variant="ghost" size="icon-sm" class="pi-session-delete"
                    :aria-label="'删除会话 ' + session.title" :title="session.deleteIssue || '删除会话'"
                    :aria-disabled="!!session.deleteIssue" @click="!session.deleteIssue && emit('remove', folder.value, session, $event.currentTarget)">
                    <Trash2 :size="14" aria-hidden="true" />
                  </Button>
                </li>
              </ul>
              <p v-else-if="!folder.error" class="pi-history-note">{{ pending ? '暂无待处理会话' : filter.trim() ? '没有匹配的会话' : '暂无会话' }}</p>
              <Button v-if="hasMore" type="button" variant="ghost" size="sm" class="pi-history-more"
                :aria-disabled="folder.busy || undefined" @click="revealMore(folder, sessions, $event)">
                {{ folder.busy ? '正在读取…' : '展开更多' }}
              </Button>
            </template>
          </div>
        </details>
        <Button v-if="folder.value !== specId" type="button" variant="ghost" size="icon-sm" class="pi-history-folder-new"
          :aria-label="'在「' + folder.label + '」新建会话'" title="在此规格新建会话"
          :disabled="!!folder.page?.sourceError" @click="emit('new', folder.value)">
          <Plus :size="15" aria-hidden="true" />
        </Button>
      </div>
    </div>
  </section>
</template>

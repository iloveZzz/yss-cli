<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, useTemplateRef, watch } from 'vue'
import { GitBranch } from '@lucide/vue'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import LoadingIndicator from '@/components/LoadingIndicator.vue'
import ModalDialog from '@/components/ModalDialog.vue'
import { ApiError, dateLabel, errorMessage, stages } from '@/services/workbench'
import {
  changeLifecycleSync, previewLifecycleSync, readLifecycleSync, syncRecordLabels,
  type SyncConflict, type SyncPreview, type SyncStatus,
} from '@/services/workbench-lifecycle-sync'
import LifecycleSyncRecord from './LifecycleSyncRecord.vue'

const props = defineProps<{ specId: string; refreshKey: string; enabled: boolean; archived?: boolean; round?: string }>()
const emit = defineEmits<{ refresh: []; waiting: [value: boolean] }>()
const panelTitle = useTemplateRef<HTMLElement>('panel')
const id = useId()
const status = shallowRef<SyncStatus>()
const retired = computed(() => status.value?.readOnly === true)
const readOnly = computed(() => props.archived || retired.value)
const waiting = computed(() => !readOnly.value && (!status.value || (status.value.configured && !status.value.hasRead)))
watch(waiting, value => emit('waiting', value), { immediate: true })
const preview = shallowRef<SyncPreview>()
const activeConflict = shallowRef<SyncConflict>()
const configOpen = ref(false)
const previewOpen = ref(false)
const conflictOpen = ref(false)
const conflictNeedsReview = ref(false)
const remote = ref('')
const branch = ref('')
const selected = ref('')
const source = ref('')
const busy = ref('')
const problem = ref('')
const notice = ref('')
const formError = ref('')
const fieldError = ref('')
let read: AbortController | undefined
let previewRead: AbortController | undefined
let active = true

async function refresh(silent = false) {
  read?.abort()
  const request = new AbortController()
  read = request
  if (!silent) problem.value = ''
  try {
    const value = await readLifecycleSync(props.specId, request.signal, props.round)
    if (!request.signal.aborted) status.value = value
  } catch (error) {
    if (!request.signal.aborted && !silent) problem.value = errorMessage(error)
  }
}

watch([() => props.refreshKey, () => props.round], () => { if (!busy.value) void refresh(true) })
void refresh()
onBeforeUnmount(() => {
  active = false
  read?.abort()
  previewRead?.abort()
})

function editBinding() {
  remote.value = status.value?.remote ?? 'origin'
  branch.value = status.value?.branch ?? 'yss/workbench-lifecycle'
  formError.value = ''
  fieldError.value = ''
  configOpen.value = true
}

async function change(
  label: string, request: Parameters<typeof changeLifecycleSync>[1],
  completed: (state: SyncStatus) => void, modal = false,
) {
  if (busy.value || readOnly.value || !props.enabled) return
  read?.abort()
  busy.value = label
  problem.value = ''
  notice.value = ''
  formError.value = ''
  fieldError.value = ''
  try {
    const state = await changeLifecycleSync(props.specId, request)
    if (!active) return
    status.value = state
    completed(state)
  } catch (error) {
    if (!active) return
    if (modal) {
      formError.value = errorMessage(error)
      if (error instanceof ApiError && typeof error.context.field === 'string') {
        fieldError.value = error.context.field
        window.requestAnimationFrame(() => document.getElementById(`${id}-${fieldError.value}`)?.focus())
      }
    } else {
      problem.value = errorMessage(error)
    }
    if (request.kind === 'publish' || request.kind === 'resolve') await refresh(true)
    if (request.kind === 'resolve' && error instanceof ApiError && error.status === 409) {
      conflictNeedsReview.value = true
    }
    if (request.kind === 'publish' && status.value?.configured && status.value.unknown) {
      problem.value = '发布结果待核对，请先拉取以确认远端是否已收录。'
      previewOpen.value = false
    }
  } finally {
    if (active) {
      busy.value = ''
      if (request.kind === 'resolve' && conflictNeedsReview.value) {
        void nextTick(() => document.getElementById(`${id}-recheck-conflict`)?.focus())
      }
    }
  }
}

function configure() {
  void change('正在绑定', { kind: 'configure', remote: remote.value.trim(), branch: branch.value.trim() }, () => {
    configOpen.value = false
    notice.value = '同步分支已绑定。可以拉取共享进度，或预览首次发布。'
  }, true)
}
function pull() {
  const check = status.value?.configured && status.value.unknown
  void change(check ? '正在核对发布结果' : '正在拉取', { kind: 'pull' }, (state) => {
    if (!state.configured) return
    if (check && state.publication?.version === check) notice.value = '已核对，远端已收录本次发布的记录。'
    else if (check) notice.value = '已核对，远端尚未收录本次记录。可重新预览发布。'
    else notice.value = state.head ? '已更新共享进度。' : '共享分支尚无记录，可以预览首次发布。'
    emit('refresh')
  })
}
async function showPreview() {
  if (busy.value || readOnly.value || !props.enabled) return
  preview.value = undefined
  formError.value = ''
  previewOpen.value = true
  busy.value = '正在核对共享版本'
  const request = new AbortController()
  previewRead = request
  try {
    preview.value = await previewLifecycleSync(props.specId, request.signal)
  } catch (error) {
    if (!request.signal.aborted) formError.value = errorMessage(error)
  } finally {
    if (active) busy.value = ''
  }
}
function publish() {
  if (!preview.value?.canPublish) return
  void change('正在发布', { kind: 'publish', token: preview.value.token }, (state) => {
    previewOpen.value = false
    if (!state.configured || !state.publication) return
    const { count, held } = state.publication
    notice.value = `已共享 ${count} 条记录。${held ? `另有 ${held} 条保留在本机。` : ''}`
    emit('refresh')
  }, true)
}
function sameRange(first: SyncConflict, second: SyncConflict) {
  return first.goalVersion === second.goalVersion && first.stage === second.stage && first.scope === second.scope
}
function compare(conflict: SyncConflict) {
  if (!activeConflict.value || !sameRange(activeConflict.value, conflict)) {
    selected.value = ''
    source.value = ''
  } else if (selected.value !== conflict.local.id && selected.value !== conflict.remote.id) {
    selected.value = ''
  }
  activeConflict.value = conflict
  conflictNeedsReview.value = false
  formError.value = ''
  fieldError.value = ''
  conflictOpen.value = true
}
function resolve() {
  if (!activeConflict.value || !selected.value || conflictNeedsReview.value) return
  void change('正在保存采用结果', {
    kind: 'resolve', token: activeConflict.value.token, selected: selected.value, source: source.value.trim(),
  }, () => {
    conflictOpen.value = false
    notice.value = '已在本机保存采用结果。发布后另一端可读取。'
    emit('refresh')
  }, true)
}
function recheckConflict() {
  const previous = activeConflict.value
  if (!previous) return
  void change('正在重新比较决定', { kind: 'pull' }, (state) => {
    if (!state.configured) return
    const current = state.conflicts.find(conflict => sameRange(conflict, previous))
    if (current) compare(current)
    else {
      conflictNeedsReview.value = false
      conflictOpen.value = false
      notice.value = '此范围当前无需处理，原决定可在历史中查看。'
    }
    emit('refresh')
  }, true)
}
function adoptSharedGoal() {
  void change('正在采用共享目标', { kind: 'adoptSharedGoal' }, () => {
    notice.value = '已采用共享目标。原本机目标可从生命周期历史查阅。'
    emit('refresh')
  })
}
const fallback = () => panelTitle.value
</script>

<template>
  <section :aria-labelledby="`${id}-heading`" class="mb-4 grid gap-4 rounded-lg border bg-card p-4 text-card-foreground">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 :id="`${id}-heading`" ref="panel" tabindex="-1" class="flex items-center gap-2 text-base font-semibold">
          <GitBranch class="size-4" aria-hidden="true" />{{ readOnly ? 'Git 分支同步记录' : '生命周期同步' }}
        </h2>
        <p v-if="status?.configured" class="mt-1 break-all text-sm text-muted-foreground">{{ status.repository }} · {{ status.branch }}</p>
        <p v-else-if="status && readOnly" class="mt-1 text-sm text-muted-foreground">本机没有留存此轮的 Git 同步记录。</p>
        <p v-else-if="status" class="mt-1 text-sm text-muted-foreground">在另一台设备拉取并继续本轮目标。</p>
        <p v-if="retired" class="mt-1 text-sm text-muted-foreground">旧版同步已退役。跨设备协作请使用本页的「团队生命周期」。</p>
      </div>
      <div v-if="status && !readOnly" class="flex flex-wrap gap-2">
        <Button v-if="!status.configured" size="sm" :disabled="!enabled || !!busy" @click="editBinding">配置同步</Button>
        <template v-else>
          <Button variant="outline" size="sm" :disabled="!enabled || !!busy" @click="pull">
            {{ status.unknown ? '核对发布结果' : '拉取进度' }}
          </Button>
          <Button size="sm" :disabled="!enabled || !!busy || !!status.unknown || status.goalDiverged" @click="showPreview">发布进度</Button>
        </template>
      </div>
    </div>
    <Alert v-if="problem" variant="destructive" role="alert">
      <AlertDescription>{{ problem }}</AlertDescription>
      <Button v-if="!status" class="mt-2" variant="outline" size="sm" @click="refresh()">重试</Button>
    </Alert>
    <p v-if="notice" role="status" class="text-sm">{{ notice }}</p>
    <LoadingIndicator active v-if="busy && !previewOpen && !configOpen && !conflictOpen" :label="busy" />
    <LoadingIndicator active v-else-if="!status && !problem" label="正在读取同步状态" />

    <template v-if="status?.configured">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <Badge v-if="status.unknown" variant="outline">{{ retired ? '退役前发布结果待核对' : '发布结果待核对' }}</Badge>
        <Badge v-else-if="!status.hasRead" variant="outline">{{ retired ? '本机未留存共享版本' : '尚未读取共享进度' }}</Badge>
        <Badge v-else-if="status.head" variant="secondary">共享版本 {{ status.head.slice(0, 8) }}</Badge>
        <span v-else>共享分支尚无记录</span>
        <span v-if="status.pending.length">本机待发布 {{ status.pending.length }} 条</span>
        <span v-if="status.lastReadAt" class="text-xs text-muted-foreground">最近核对 {{ dateLabel(status.lastReadAt) }}</span>
      </div>
      <Alert v-if="status.goalDiverged">
        <AlertDescription>
          <p>{{ retired ? '退役前两端的目标存在分歧。' : '两端的当前目标各有更新，请核对后采用共享目标。' }}</p>
          <p class="break-all">本机 {{ status.localGoal }}<br />共享 {{ status.sharedGoal }}</p>
          <Button v-if="!readOnly" type="button" variant="outline" size="sm" class="mt-2" :disabled="!!busy || !enabled" @click="adoptSharedGoal">采用共享目标</Button>
        </AlertDescription>
      </Alert>
      <div v-for="conflict in status.conflicts" :key="conflict.local.id + conflict.remote.id" class="grid gap-3 rounded-md border p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm font-semibold">决定待处理 · {{ stages[conflict.stage] }}</h3>
          <Button v-if="!readOnly" variant="outline" size="sm" :disabled="!!busy || !enabled" @click="compare(conflict)">核对并处理</Button>
        </div>
        <div class="grid gap-3 sm:grid-cols-2">
          <LifecycleSyncRecord :record="conflict.local" />
          <LifecycleSyncRecord :record="conflict.remote" />
        </div>
      </div>
      <details v-if="status.pending.length || status.shared.length || status.held.length" class="rounded-md border px-3 py-2">
        <summary class="cursor-pointer text-sm font-medium">待发布与共享记录</summary>
        <div class="mt-3 grid gap-4 sm:grid-cols-2">
          <div>
            <h3 class="text-sm font-semibold">本机待发布</h3>
            <ul v-if="status.pending.length" class="mt-1 max-h-72 space-y-2 overflow-y-auto text-sm">
              <li v-for="record in status.pending" :key="record.kind + record.id"><LifecycleSyncRecord :record="record" /></li>
            </ul>
            <ul v-if="status.held.length" class="mt-1 max-h-32 space-y-1 overflow-y-auto text-xs text-muted-foreground">
              <li v-for="(record, index) in status.held" :key="record.id + index">{{ syncRecordLabels[record.kind] }} · {{ record.reason }}</li>
            </ul>
            <p v-if="!status.pending.length && !status.held.length" class="mt-1 text-sm text-muted-foreground">暂无待发布记录</p>
          </div>
          <div>
            <h3 class="text-sm font-semibold">已共享</h3>
            <ul v-if="status.shared.length" class="mt-1 max-h-72 space-y-2 overflow-y-auto text-sm">
              <li v-for="record in status.shared" :key="record.kind + record.id">
                <details class="rounded border px-2 py-1">
                  <summary class="cursor-pointer">{{ syncRecordLabels[record.kind] }} <span v-if="record.stage">· {{ stages[record.stage] }}</span></summary>
                  <LifecycleSyncRecord :record="record" detail class="mt-2" />
                </details>
              </li>
            </ul>
            <p v-else class="mt-1 text-sm text-muted-foreground">暂无共享记录</p>
          </div>
        </div>
      </details>
      <details class="rounded-md border px-3 py-2">
        <summary class="cursor-pointer text-sm font-medium">Spec 与本机工程绑定</summary>
        <dl class="mt-2 grid gap-1 text-sm">
          <dt class="text-muted-foreground">主 Spec 相对路径</dt><dd class="break-all font-mono">{{ status.path }}</dd>
          <template v-if="status.sharedPath && status.path !== status.sharedPath">
            <dt class="text-muted-foreground">共享主 Spec 相对路径</dt><dd class="break-all font-mono">{{ status.sharedPath }}</dd>
          </template>
          <dt class="text-muted-foreground">共享身份</dt><dd class="break-all font-mono">{{ status.stableId ?? '首次共享后确定' }}</dd>
          <template v-for="project in status.mapping" :key="project.projectId">
            <dt class="text-muted-foreground">{{ project.name }} · {{ project.repository }}</dt><dd class="break-all font-mono">{{ project.path }}</dd>
          </template>
        </dl>
      </details>
    </template>
  </section>

  <ModalDialog v-if="!readOnly" v-model="configOpen" title="配置生命周期同步" :busy="!!busy" :focus-fallback="fallback">
    <form class="grid gap-4 p-4" @submit.prevent="configure">
      <div v-if="status && !status.configured" class="grid gap-1 text-sm">
        <p>主 Spec · <span class="break-all font-mono">{{ status.path }}</span></p>
        <p>本机工程 · <span class="break-all">{{ status.project }} · {{ status.rootPath }}</span></p>
      </div>
      <div class="grid gap-1.5">
        <label :for="`${id}-remote`" class="text-sm font-medium">Git 远端</label>
        <Input :id="`${id}-remote`" v-model="remote" required autofocus spellcheck="false" :aria-invalid="fieldError === 'remote' || undefined" :aria-describedby="fieldError === 'remote' ? `${id}-error` : undefined" />
      </div>
      <div class="grid gap-1.5">
        <label :for="`${id}-branch`" class="text-sm font-medium">独立同步分支</label>
        <Input :id="`${id}-branch`" v-model="branch" required spellcheck="false" :aria-invalid="fieldError === 'branch' || undefined" :aria-describedby="fieldError === 'branch' ? `${id}-error` : undefined" />
      </div>
      <p class="text-sm text-muted-foreground">具备仓库读权限的人可读取已发布的目标、阶段报告、决定和可共享证据引用。</p>
      <p v-if="formError" :id="`${id}-error`" role="alert" class="text-sm text-destructive">{{ formError }}</p>
      <LoadingIndicator active v-if="busy" :label="busy" />
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" :disabled="!!busy" @click="configOpen = false">取消</Button>
        <Button type="submit" :disabled="!!busy">绑定同步分支</Button>
      </div>
    </form>
  </ModalDialog>

  <ModalDialog v-if="!readOnly" v-model="previewOpen" title="发布进度预览" :busy="!!busy" :focus-fallback="fallback">
    <div class="grid gap-3 p-4">
      <LoadingIndicator active v-if="busy" :label="busy" />
      <Alert v-if="formError" variant="destructive" role="alert"><AlertDescription>{{ formError }}</AlertDescription></Alert>
      <template v-if="preview">
        <p class="break-all text-sm">{{ preview.repository }} · {{ preview.branch }}</p>
        <p class="break-all text-xs text-muted-foreground">{{ preview.path }} · {{ preview.head ? preview.head.slice(0, 12) : '首次发布' }}</p>
        <p class="text-sm text-muted-foreground">具备仓库读权限的人可以读取以下记录。</p>
        <p v-if="preview.pathChanged" class="text-sm">更新主 Spec 位置并沿用原共享身份。</p>
        <p v-if="preview.selectedChanged" class="break-all text-sm">当前采用目标 {{ preview.selectedGoal }}</p>
        <ul v-if="preview.records.length" class="max-h-64 space-y-2 overflow-y-auto rounded-md border p-3 text-sm">
          <li v-for="record in preview.records" :key="record.kind + record.id"><LifecycleSyncRecord :record="record" detail /></li>
        </ul>
        <p v-if="preview.held.length" class="text-sm">保留在本机 {{ preview.held.length }} 条</p>
        <ul v-if="preview.held.length" class="max-h-32 space-y-1 overflow-y-auto text-sm text-muted-foreground">
          <li v-for="(record, index) in preview.held" :key="record.id + index">{{ syncRecordLabels[record.kind] }} · {{ record.reason }}</li>
        </ul>
        <p v-if="!preview.canPublish" class="text-sm text-muted-foreground">当前没有可发布的记录。</p>
      </template>
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" :disabled="!!busy" @click="previewOpen = false">保留待发布</Button>
        <Button type="button" :disabled="!!busy || !preview?.canPublish || !!formError" @click="publish">确认发布</Button>
      </div>
    </div>
  </ModalDialog>

  <ModalDialog v-if="!readOnly" v-model="conflictOpen" title="核对互斥决定" :busy="!!busy" :focus-fallback="fallback">
    <form v-if="activeConflict" class="grid gap-3 p-4" @submit.prevent="resolve">
      <p class="break-words text-sm">{{ stages[activeConflict.stage] }} · {{ activeConflict.scope }}</p>
      <fieldset class="grid gap-2" :disabled="!activeConflict.canResolve || !!busy">
        <legend class="mb-2 text-sm font-medium">选择采用的决定</legend>
        <label v-for="record in [activeConflict.local, activeConflict.remote]" :key="record.id" class="flex min-w-0 items-start gap-2 rounded-md border p-2 text-sm">
          <input v-model="selected" type="radio" :name="`${id}-decision`" :value="record.id" required class="mt-1 shrink-0 accent-primary" />
          <LifecycleSyncRecord :record="record" detail />
        </label>
      </fieldset>
      <div v-if="activeConflict.canResolve" class="grid gap-1.5">
        <label :for="`${id}-source`" class="text-sm font-medium">确认人或确认出处</label>
        <Input :id="`${id}-source`" v-model="source" required :aria-invalid="fieldError === 'source'" :aria-describedby="fieldError === 'source' ? `${id}-resolve-error` : undefined" />
      </div>
      <p v-else class="text-sm text-muted-foreground">{{ activeConflict.reason }}</p>
      <p v-if="formError" :id="`${id}-resolve-error`" role="alert" class="text-sm text-destructive">{{ formError }}</p>
      <LoadingIndicator active v-if="busy" :label="busy" />
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" :disabled="!!busy" @click="conflictOpen = false">保留待处理</Button>
        <Button v-if="conflictNeedsReview" :id="`${id}-recheck-conflict`" type="button" :disabled="!!busy" @click="recheckConflict">拉取并重新比较</Button>
        <Button v-else type="submit" :disabled="!activeConflict.canResolve || !!busy || !selected || !source.trim()">采用并保存</Button>
      </div>
    </form>
  </ModalDialog>
</template>

<script setup lang="ts">
import './project-preparation.css'
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from 'vue'
import { CircleAlert, FolderTree, History, ListChecks } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import type { ProjectReadiness } from '@yss/protocol/contracts/bot-project-readiness'
import { projectPreparationView, type PreparationInput } from '@yss/protocol/contracts/bot-project-preparation'
import { errorMessage } from '@/services/workbench'
import {
  advanceProjectPreparation, getProjectPreparation, previewProjectPreparation, savePreparationProposal,
  type PreparationConfig, type ProjectPreparation,
  type SetupScenarioCatalogItem, type SetupScenarioCatalogView,
} from '@/services/workbench-bots'
import { rndScenario } from './preparation-project'
import PreparationReview from './PreparationReview.vue'
import PreparationForm from './PreparationForm.vue'

const props = defineProps<{
  sessionId: string
  scenario: SetupScenarioCatalogItem
  projects: SetupScenarioCatalogView['projects']
  selected?: ProjectReadiness
  disabled: boolean
  config: PreparationConfig
  proposalId?: string
}>()
const emit = defineEmits<{ close: []; proposed: [result: ProjectPreparation]; prepared: [result: ProjectPreparation] }>()
const channel = props.scenario.id === rndScenario
const body = useTemplateRef('body')
const initial = shallowRef(true)
const busy = shallowRef(false)
const error = shallowRef('')
const recheck = shallowRef(false)
const prior = shallowRef<ProjectPreparation>()
const plan = shallowRef<ProjectPreparation>()
const edit = shallowRef<ProjectPreparation>()
const selected = shallowRef(props.selected)
const controller = new AbortController()
const actions = {
  preview: '确认准备工程', running: '继续准备', confirmSkills: '确认安装技能',
  blocked: '重试当前步骤', recoveryPreview: '待核实', recovering: '待核实',
  completed: '使用已准备的工程',
}
const canEdit = computed(() => plan.value?.status === 'preview' || plan.value?.status === 'blocked')
const processing = computed(() => plan.value?.status === 'running')

function show(result?: ProjectPreparation) {
  plan.value = result
  prior.value = undefined
  error.value = ''
  void nextTick(() => {
    if (body.value) {
      body.value.scrollTop = 0
      body.value.closest('[role=dialog]')?.querySelector<HTMLElement>('.prepare-title')?.focus({preventScroll:true})
    }
  })
}
async function latest() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const saved = await getProjectPreparation({
      setupSessionId: props.sessionId, scenarioId: props.scenario.id,
    }, controller.signal)
    if (controller.signal.aborted) return
    const result = saved && projectPreparationView(saved)
    if ((props.proposalId && !plan.value && result?.id !== props.proposalId) ||
        (recheck.value && plan.value && result?.id !== plan.value.id))
      throw new Error('工程提案已变化，请返回场景库重新核对。')
    if (result && !props.proposalId && !recheck.value && ['preview', 'completed'].includes(result.status)) {
      prior.value = result
    } else if (result) {
      selected.value = undefined
      show(result)
    }
    recheck.value = false
    initial.value = false
  } catch (cause) {
    if (!controller.signal.aborted) {
      error.value = errorMessage(cause)
      recheck.value = true
    }
  } finally { if (!controller.signal.aborted) busy.value = false }
}
onMounted(latest)
onBeforeUnmount(() => controller.abort())

async function preview(input: PreparationInput) {
  if (busy.value || props.disabled || recheck.value) return
  busy.value = true
  error.value = ''
  try {
    const result = await previewProjectPreparation(input)
    if (!controller.signal.aborted) show(projectPreparationView(result))
  } catch (cause) {
    if (!controller.signal.aborted) error.value = errorMessage(cause)
  } finally { busy.value = false }
}
function revise() {
  edit.value = plan.value
  if (plan.value?.entries.some(entry => entry.done)) selected.value = undefined
  show()
}
function resume() {
  selected.value = undefined
  show(prior.value)
}
async function saveProposal() {
  if (plan.value?.status !== 'preview' || busy.value || props.disabled || recheck.value) return
  busy.value = true
  error.value = ''
  try {
    const result = projectPreparationView(await savePreparationProposal(plan.value, edit.value?.proposal ?? props.config))
    if (controller.signal.aborted) return
    if (result.recoveryPending) return show(result)
    if (!result.proposal || result.status !== 'preview') throw new Error('工程提案已变化，请重新核对。')
    emit('proposed', result)
  } catch (cause) {
    if (!controller.signal.aborted) {
      recheck.value = true
      error.value = errorMessage(cause)
    }
  } finally { busy.value = false }
}
async function advance(usePrepared=false) {
  if (!plan.value || plan.value.recoveryPending || busy.value || props.disabled || recheck.value) return
  if (plan.value.status === 'completed') return emit('prepared', plan.value)
  busy.value = true
  error.value = ''
  let lastJob: string | undefined
  let delay = 400
  try {
    // Only continue admitted work. A new preview, recovery or skill install needs a fresh click.
    do {
      const current: ProjectPreparation | undefined = plan.value
      if (!current || current.recoveryPending) return
      const next: ProjectPreparation = projectPreparationView(await advanceProjectPreparation(current, false, usePrepared))
      if (controller.signal.aborted) return
      if (next.status !== current.status && next.status !== 'running') show(next)
      else plan.value = next
      if (next.status === 'completed') { show(next); return }
      if (!processing.value) break
      const currentJob = next.entries.find(entry => !entry.done)?.jobId
      delay = currentJob && currentJob === lastJob ? Math.min(delay * 1.5, 2500) : 400
      lastJob = currentJob
      await new Promise(resolve => setTimeout(resolve, delay))
    } while (!controller.signal.aborted && !props.disabled)
  } catch (cause) {
    if (!controller.signal.aborted) {
      recheck.value = true
      error.value = errorMessage(cause)
    }
  } finally { busy.value = false }
}
const dialogOpen = shallowRef(true)
function closeDialog() {
  controller.abort()
  dialogOpen.value = false
}
</script>

<template>
  <Dialog :open="dialogOpen" @update:open="!$event && closeDialog()">
    <DialogContent @close-auto-focus="!dialogOpen && emit('close')" class="prepare-dialog wizard"
      :class="{ 'is-channel': channel, 'is-backend': !channel && scenario.cliProfile === 'backend' }">
      <DialogHeader class="prepare-header">
        <DialogTitle tabindex="-1" class="prepare-title">
          <component :is="plan ? ListChecks : FolderTree" :size="20" aria-hidden="true" />
          {{ plan ? (plan.status === 'preview' ? '预览工程变更' : '工程准备进度') : channel ? '新建研发项目' : selected ? '准备当前工程' : '新建工程' }}
        </DialogTitle>
        <DialogDescription class="prepare-subtitle">
          {{ channel ? 'Spec 兼任产品 Home，按角色分配工程。' : scenario.name + ' · ' }}
          仅在本机操作，不推送。{{ channel ? '频道' : '助手' }}将在工程准备后单独确认创建。
        </DialogDescription>
      </DialogHeader>
      <PreparationForm v-if="!initial && !plan" :session-id="sessionId" :scenario="scenario" :projects="projects"
        :selected="selected" :edit="edit" :busy="busy || disabled" :issue="error" @preview="preview" @close="closeDialog">
        <Button v-if="prior" type="button" variant="outline" size="sm" class="resume-work" :disabled="busy" @click="resume">
          <History /><span class="truncate">{{ prior.status === 'completed' ? '查看已准备的工程' : '继续上次预览' }} · {{ prior.input.name }}</span>
        </Button>
      </PreparationForm>
      <template v-else>
        <div ref="body" tabindex="-1" class="prepare-body">
          <p v-if="initial && busy" role="status" class="loading"><Spinner />正在核对上次进度…</p>
          <PreparationReview v-else-if="plan" :plan="plan" :channel="channel" :processing="processing" :busy="busy || disabled" @update="plan = $event" />
        </div>
        <p v-if="error || plan?.error" role="alert" class="prepare-error">
          <CircleAlert :size="16" />{{ error || plan?.error }}
        </p>
        <DialogFooter v-if="recheck || plan" class="prepare-actions">
          <Button v-if="plan?.recoveryPending" size="sm" type="button" variant="outline" @click="closeDialog">关闭</Button>
          <Button v-else-if="recheck" size="sm" type="button" :disabled="busy" @click="latest">重新核对进度</Button>
          <template v-else-if="plan">
            <Button v-if="canEdit" class="adjust" size="sm" type="button" variant="outline" :disabled="busy" @click="revise">调整配置</Button>
            <Button v-if="plan.status === 'preview' && !plan.proposal" size="sm" type="button" variant="outline"
              :disabled="busy || disabled" @click="saveProposal">保存为提案</Button>
            <Button v-if="plan.status==='blocked' && plan.entries.some(e=>e.validation && e.validation.status!=='passed')" size="sm" variant="outline" :disabled="busy||disabled" @click="advance(true)">使用工程，保留验证待办</Button>
            <Button size="sm" type="button" :disabled="busy || disabled" @click="$event.detail<2 && advance()">
              <Spinner v-if="busy" />{{ busy ? '处理中…' : actions[plan.status] }}
            </Button>
          </template>
        </DialogFooter>
      </template>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.loading { display: flex; align-items: center; gap: 8px; min-height: 100%; justify-content: center; color: var(--brand-color-text-secondary); }
.resume-work { max-width: 100%; margin-top: 14px; }
</style>

<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, useId, useTemplateRef } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ArrowLeft, ArrowUp, Check, ChevronRight, PlusCircle, RotateCcw, Sparkles, Square, Trash2 } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import WorkbenchRailIcon from '@/components/WorkbenchRailIcon.vue'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { classifyPiNotReady } from '@/services/workbench-pi'
import type { ExecutableAgentHost } from '@/services/workbench-platform'
import PiInstallWizardDialog from '@/views/Settings/components/PiInstallWizardDialog.vue'
import {
  getSetupGuide,
  resetSetupGuide,
  saveSetupGuideDraft,
  sendSetupGuideMessage,
  setSetupGuideRuntime,
  stopSetupGuide,
  type AppliedSetupEntity,
  type BotSetupGuideView,
} from '@/services/workbench-bots'
import BotAgentSelect from './BotAgentSelect.vue'
import BotSetupProposalCard from './BotSetupProposalCard.vue'
import BotStructuredInputCard from './BotStructuredInputCard.vue'

const emit = defineEmits<{
  close: []
  catalogChanged: []
  openEntity: [entity: AppliedSetupEntity]
}>()

const view = ref<BotSetupGuideView | null>(null)
const draft = ref('')
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const composer = useTemplateRef('composer')
const templatesId = useId()

const setupTemplates = [
  {
    label: 'Spec 审查助手',
    description: '核对业务规则、待确认事项和验收条款',
    icon: 'specs',
    tint: '#b5c9f1',
    prompt: '帮我搭建一个 Spec 审查助手。它负责核对业务规则、待确认事项和验收条款。反馈先列阻塞问题，再给出依据和修改建议。',
  },
  {
    label: '前端开发助手',
    description: '按设计实现页面，复用现有组件',
    icon: 'terminal',
    tint: '#b8bbea',
    prompt: '帮我搭建一个前端开发助手。它负责按已确认的设计实现页面与交互，优先复用现有组件，并核对响应式布局、键盘操作和关键流程。',
  },
  {
    label: '测试验收助手',
    description: '按验收条款编排用例，记录实测结果',
    icon: 'issues',
    tint: '#ffb7bc',
    prompt: '帮我搭建一个测试验收助手。它负责把验收条款整理成可复跑用例，记录测试环境、实际结果和失败步骤，并标明未覆盖的范围。',
  },
  {
    label: '研发协作频道',
    description: '组合规格、开发和验收角色，明确分工',
    icon: 'projects',
    tint: '#86dfcf',
    prompt: '帮我搭建一个「研发协作」频道，并归入同名文件夹。先盘点可复用的规格、前端、后端和测试助手，只为缺失的角色提议新建。明确规则澄清、实现和验收的交接，并建议一个默认协调助手。',
  },
] as const

const isRunning = computed(() =>
  view.value?.session.status === 'running' || view.value?.session.status === 'waitingInput',
)
const anyHostReady = computed(() => Boolean(view.value?.anyHostReady))
const hasCustomDraft = computed(() =>
  Boolean(draft.value.trim()) && !setupTemplates.some(template => template.prompt === draft.value),
)
const { sourceState } = useWorkbench()
const isStalled = computed(() =>
  (sourceState.value as { runtimeHealth?: { status?: string } } | undefined)?.runtimeHealth?.status === 'stalled'
)
const canManagePi = computed(() => !dshWorkbenchView.value && !isStalled.value)
const canRefresh = computed(() => !dshReadOnlyView.value && !isStalled.value)
const wizardOpen = shallowRef(false)
const piNotReadyKind = computed(() => {
  const piStatus = view.value?.hostAvailability.pi
  if (!piStatus || piStatus.available) return 'ready'
  return classifyPiNotReady({ available: false, message: piStatus.message })
})

async function load(syncDraft = false) {
  loading.value = !view.value
  error.value = ''
  try {
    const res = await getSetupGuide()
    view.value = res
    if (syncDraft) draft.value = res.session.draft || ''
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load(true)
})

useRealtimeTopic('bots:setup', () => {
  void load(false)
})

async function handleDraftBlur() {
  if (!view.value || draft.value === view.value.session.draft) return
  try {
    await saveSetupGuideDraft(draft.value)
  } catch {
    // Non-blocking draft autosave
  }
}

async function handleHostChange(host: ExecutableAgentHost) {
  if (!view.value || busy.value || isRunning.value ||
      host === view.value.session.runtime.host) return
  busy.value = true
  error.value = ''
  try {
    await setSetupGuideRuntime({ host, model: null })
    await load(false)
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleSend() {
  if (!draft.value.trim() || busy.value || isRunning.value || !anyHostReady.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    await sendSetupGuideMessage(draft.value.trim())
    draft.value = ''
    await load(false)
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleStop() {
  busy.value = true
  error.value = ''
  try {
    const res = await stopSetupGuide()
    if (res.stalledNotice) notice.value = res.stalledNotice
    await load(false)
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

async function handleReset(mode: 'clear' | 'new') {
  if (isRunning.value || busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const res = await resetSetupGuide(mode)
    draft.value = ''
    notice.value = mode === 'new'
      ? `已开启新搭建会话${res.dismissedProposalCount ? `（旧会话 ${res.dismissedProposalCount} 张未应用提案已作废，已建对象不受影响）` : ''}。`
      : `已清空搭建记录${res.dismissedProposalCount ? `（${res.dismissedProposalCount} 张未应用提案已作废，已建对象不受影响）` : ''}。`
    await load(true)
    emit('catalogChanged')
  } catch (err) {
    error.value = errorMessage(err)
  } finally {
    busy.value = false
  }
}

function handleProposalChanged() {
  void load(false)
  emit('catalogChanged')
}

function handleFillDraft(text: string) {
  draft.value = text
  void handleDraftBlur()
}

function chooseTemplate(prompt: string) {
  if (busy.value || isRunning.value || hasCustomDraft.value) return
  handleFillDraft(prompt)
  composer.value?.focus()
}
</script>

<template>
  <section class="flex h-full flex-col overflow-hidden" aria-label="系统级用对话搭建引导会话">
    <header class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
      <div class="flex items-center gap-2">
        <Button type="button" size="icon-sm" variant="ghost" aria-label="返回" @click="emit('close')">
          <ArrowLeft :size="16" />
        </Button>
        <Sparkles :size="16" class="text-primary" aria-hidden="true" />
        <div>
          <h2 class="m-0 text-sm font-semibold">用对话搭建助手与频道</h2>
          <p class="m-0 text-xs text-muted-foreground">独立系统引导会话 · 零工程写工具 · 不占助手列表与普通全文检索</p>
        </div>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <div v-if="view" class="w-72 min-w-0 max-w-full">
          <BotAgentSelect label="搭建引导宿主" :model-value="view.session.runtime.host"
            :availability="view.hostAvailability" :disabled="isRunning || busy"
            @update:model-value="handleHostChange" />
        </div>
        <Button type="button" size="sm" variant="outline" :disabled="isRunning || busy" @click="handleReset('new')">
          <PlusCircle :size="13" aria-hidden="true" /><span>开启新搭建</span>
        </Button>
        <Button type="button" size="sm" variant="ghost" :disabled="isRunning || busy" @click="handleReset('clear')">
          <Trash2 :size="13" aria-hidden="true" /><span>清空记录</span>
        </Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="刷新引导会话" :disabled="loading" @click="load(false)">
          <RotateCcw :size="14" />
        </Button>
      </div>
    </header>

    <div class="flex-1 overflow-y-auto px-4 py-4">
      <div class="mx-auto max-w-3xl space-y-3">
        <Alert v-if="error" role="alert">
          <AlertTitle>引导会话操作未完成</AlertTitle>
          <AlertDescription>{{ error }}</AlertDescription>
        </Alert>
        <p v-if="notice" role="status" class="rounded bg-muted px-3 py-1.5 text-xs">{{ notice }}</p>

        <Alert v-if="view && !anyHostReady" role="status">
          <AlertTitle>本机暂未就绪可用模型宿主</AlertTitle>
          <AlertDescription class="space-y-2">
            <p v-if="piNotReadyKind === 'missing_or_incompatible'">
              {{ view.hostAvailability.pi.message || '尚未安装兼容版本的 Pi（需 1.8.x）。' }}
              <template v-if="!canManagePi">请在本机桌面或本机浏览器工作台安装 / 升级 Pi（或待服务恢复后操作）。</template>
            </p>
            <p v-else>
              请先完成 Pi（终端执行 <code>pi</code> 与 <code>/login</code>）或 DeepSeek Harness 登录配置后再发送新的搭建需求；本引导会话内已生成的「待确认」配置提案卡仍可离线查看、微调与应用。
            </p>
            <div class="flex flex-wrap items-center gap-2">
              <Button
                v-if="piNotReadyKind === 'missing_or_incompatible' && canManagePi"
                type="button"
                size="sm"
                @click="wizardOpen = true"
              >
                安装 / 升级 Pi
              </Button>
              <Button
                v-if="canRefresh"
                type="button"
                size="sm"
                variant="outline"
                :disabled="loading"
                @click="load(false)"
              >
                {{ piNotReadyKind === 'credentials' ? '重新核对凭证' : '重新检测' }}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
        <PiInstallWizardDialog v-model:open="wizardOpen" @completed="load(false)" />

        <section v-if="view && !view.rounds.length && !view.proposals.length"
          :aria-labelledby="`${templatesId}-title`" class="setup-template-section">
          <div class="setup-template-heading">
            <h3 :id="`${templatesId}-title`">从对话模板开始</h3>
            <p>
              {{ hasCustomDraft ? '当前已有草稿，清空输入框后可选用模板。' : '选用模板后可以修改草稿，再发送生成提案。' }}
            </p>
          </div>
          <div class="setup-template-grid">
            <Button
              v-for="template in setupTemplates"
              :key="template.icon"
              type="button"
              variant="ghost"
              class="setup-template-card"
              :style="{ '--template-tint': template.tint }"
              :disabled="busy || isRunning || hasCustomDraft"
              :aria-labelledby="`${templatesId}-${template.icon}-label`"
              :aria-describedby="`${templatesId}-${template.icon}-description`"
              :aria-pressed="draft === template.prompt"
              @click="chooseTemplate(template.prompt)"
            >
              <WorkbenchRailIcon :name="template.icon" class="setup-template-icon" />
              <span class="setup-template-copy">
                <span :id="`${templatesId}-${template.icon}-label`" class="setup-template-name">{{ template.label }}</span>
                <span :id="`${templatesId}-${template.icon}-description`" class="setup-template-description">{{ template.description }}</span>
              </span>
              <Check v-if="draft === template.prompt" class="setup-template-marker" aria-hidden="true" />
              <ChevronRight v-else class="setup-template-marker" aria-hidden="true" />
            </Button>
          </div>
        </section>

        <template v-if="view">
          <article v-for="round in view.rounds" :key="round.id" class="space-y-2 rounded-lg border border-border/70 bg-background/70 p-3 text-xs">
            <div class="rounded bg-muted/60 px-3 py-2 font-medium">{{ round.prompt }}</div>
            <div class="flex items-center justify-between text-muted-foreground">
              <span>系统搭建引导 · {{ round.host }}</span>
              <span>{{ round.status }}</span>
            </div>
            <p v-if="round.reply" class="whitespace-pre-wrap leading-relaxed">{{ round.reply }}</p>
            <p v-if="round.error?.message" role="alert" class="text-destructive">{{ round.error.message }}</p>

            <BotStructuredInputCard
              v-for="card in view.structuredInputs.filter(c => c.jobId === round.id)"
              :key="card.id"
              :card="card"
              @changed="load(false)"
            />

            <BotSetupProposalCard
              v-for="prop in view.proposals.filter(p => p.jobId === round.id)"
              :key="prop.id"
              :proposal="prop"
              @changed="handleProposalChanged"
              @open-entity="emit('openEntity', $event)"
              @fill-draft="handleFillDraft"
            />
          </article>

          <!-- Standalone proposals / structured cards (e.g. seeded or detached from round list) -->
          <BotStructuredInputCard
            v-for="card in view.structuredInputs.filter(c => !view!.rounds.some(r => r.id === c.jobId))"
            :key="card.id"
            :card="card"
            @changed="load(false)"
          />
          <BotSetupProposalCard
            v-for="prop in view.proposals.filter(p => !view!.rounds.some(r => r.id === p.jobId))"
            :key="prop.id"
            :proposal="prop"
            @changed="handleProposalChanged"
            @open-entity="emit('openEntity', $event)"
            @fill-draft="handleFillDraft"
          />

          <div v-if="view.receipts.length" class="space-y-1">
            <p v-for="rc in view.receipts" :key="rc.id" class="rounded bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
              {{ rc.text }}
            </p>
          </div>
        </template>
      </div>
    </div>

    <footer class="border-t border-border p-3">
      <div class="mx-auto flex max-w-3xl items-end gap-2">
        <Textarea
          ref="composer"
          v-model="draft"
          rows="2"
          maxlength="16000"
          class="flex-1"
          :disabled="!view || isRunning || busy"
          aria-label="搭建需求"
          placeholder="描述你想搭建或调整的助手、频道、分工与文件夹…"
          @blur="handleDraftBlur"
          @keydown.meta.enter.prevent="handleSend"
          @keydown.ctrl.enter.prevent="handleSend"
        />
        <Button v-if="isRunning" type="button" variant="destructive" size="icon" aria-label="停止引导运行" :disabled="busy" @click="handleStop">
          <Square :size="15" />
        </Button>
        <Button v-else type="button" size="icon" aria-label="发送搭建需求" :disabled="busy || !draft.trim() || !anyHostReady" @click="handleSend">
          <ArrowUp :size="15" />
        </Button>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.setup-template-section {
  container-type: inline-size;
  padding-block: 8px;
}
.setup-template-heading {
  display: grid;
  gap: 3px;
  margin-block-end: 12px;
}
.setup-template-heading h3 {
  margin: 0;
  color: var(--brand-color-text-heading);
  font-size: 14px;
  font-weight: 650;
}
.setup-template-heading p {
  margin: 0;
  color: var(--brand-color-text-secondary);
  font-size: 12px;
}
.setup-template-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.setup-template-card {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  justify-content: stretch;
  align-items: center;
  gap: 10px;
  inline-size: 100%;
  block-size: auto;
  min-block-size: 76px;
  padding: 10px 12px;
  border: 1px solid var(--workbench-glass-edge);
  border-radius: 12px;
  background-color: var(--workbench-glass-card);
  background-image:
    radial-gradient(ellipse at 0% 16%, color-mix(in srgb, var(--template-tint) 26%, transparent), transparent 68%),
    var(--workbench-glass-wash);
  -webkit-backdrop-filter: var(--workbench-glass-blur);
  backdrop-filter: var(--workbench-glass-blur);
  box-shadow: var(--workbench-glass-panel-shadow);
  color: var(--brand-color-text);
  text-align: start;
  white-space: normal;
}
.setup-template-icon {
  --workbench-rail-icon-size: 44px;
  --workbench-rail-glyph-size: .94em;
}
.setup-template-copy {
  display: grid;
  gap: 3px;
  min-inline-size: 0;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.setup-template-name {
  color: var(--brand-color-text-heading);
  font-size: 14px;
  font-weight: 600;
}
.setup-template-description {
  color: var(--brand-color-text-secondary);
  font-size: 12px;
  font-weight: 400;
}
.setup-template-marker {
  color: var(--brand-color-text-secondary);
}
.setup-template-card:enabled:hover {
  border-color: color-mix(in srgb, var(--template-tint) 66%, var(--workbench-glass-edge));
  box-shadow: var(--workbench-glass-card-raised);
}
.setup-template-card:enabled:active {
  box-shadow: var(--workbench-glass-rim);
}
.setup-template-card:focus-visible {
  outline: 2px solid var(--yss-color-primary-control);
  outline-offset: 2px;
}
.setup-template-card[aria-pressed='true'] {
  border-color: var(--yss-color-primary-control);
  background-color: var(--yss-colors-primary-bg);
}
.setup-template-card[aria-pressed='true'] .setup-template-marker {
  color: var(--yss-color-primary-control);
}
.setup-template-card:disabled {
  opacity: .68;
}
@container (max-width: 34rem) {
  .setup-template-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .setup-template-card {
    min-block-size: 64px;
  }
  .setup-template-icon {
    --workbench-rail-icon-size: 38px;
  }
}
@media (hover: hover) and (prefers-reduced-motion: no-preference) {
  .setup-template-card,
  .setup-template-marker {
    transition-duration: var(--workbench-motion-fast);
    transition-timing-function: var(--workbench-motion-ease);
  }
  .setup-template-card {
    transition-property: background-color, border-color, box-shadow;
  }
  .setup-template-marker {
    transition-property: translate;
  }
  .setup-template-card[aria-pressed='false']:enabled:hover .setup-template-marker {
    translate: 2px 0;
  }
}
@media (prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active) {
  .setup-template-card {
    background-image: none;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
}
@media (forced-colors: active) {
  .setup-template-card {
    border-color: ButtonText;
    background-color: ButtonFace;
  }
  .setup-template-card[aria-pressed='true'],
  .setup-template-card:focus-visible {
    border-color: Highlight;
    outline-color: Highlight;
  }
}
</style>

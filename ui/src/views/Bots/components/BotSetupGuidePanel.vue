<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { useRealtimeTopic } from '@/hooks/useRealtimeTopic'
import { useWorkbench } from '@/hooks/useWorkbench'
import { ArrowLeft, ArrowUp, PlusCircle, RotateCcw, Sparkles, Square, Trash2 } from '@lucide/vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { dshReadOnlyView, dshWorkbenchView, errorMessage } from '@/services/workbench'
import { classifyPiNotReady } from '@/services/workbench-pi'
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

const isRunning = computed(() =>
  view.value?.session.status === 'running' || view.value?.session.status === 'waitingInput',
)
const anyHostReady = computed(() => Boolean(view.value?.anyHostReady))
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

async function handleHostChange(host: 'pi' | 'dsh') {
  if (!view.value || isRunning.value) return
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
        <select
          v-if="view"
          :value="view.session.runtime.host"
          :disabled="isRunning || busy"
          class="h-8 rounded-md border border-input bg-background px-2 text-xs"
          aria-label="搭建引导宿主"
          @change="handleHostChange(($event.target as HTMLSelectElement).value as 'pi' | 'dsh')"
        >
          <option value="pi">Pi{{ view.hostAvailability.pi.available ? '' : '（未就绪）' }}</option>
          <option value="dsh">DeepSeek Harness{{ view.hostAvailability.dsh.available ? '' : '（未就绪）' }}</option>
        </select>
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

        <div v-if="view && !view.rounds.length && !view.proposals.length" class="rounded-lg border border-dashed border-border p-5 text-center text-xs text-muted-foreground">
          <p class="text-sm font-medium text-foreground">用自然语言描述你想搭建的助手、协作频道或分组</p>
          <p class="mt-1">例如：「帮我建一个 Spec 规格审查助手、一个前端实现助手，再建一个前端研发协作频道把他们放进“前端研发”文件夹」</p>
          <p class="mt-1">系统会先只读盘点当前目录，生成带干跑校验与风险提示的提案卡，经你确认后才落盘且绝不自动偷跑模型。</p>
        </div>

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
          v-model="draft"
          rows="2"
          maxlength="16000"
          class="flex-1"
          :disabled="isRunning || !anyHostReady"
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

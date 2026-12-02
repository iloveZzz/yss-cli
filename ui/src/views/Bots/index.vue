<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useMediaQuery, useResizeObserver } from '@vueuse/core'
import { ArrowLeft, ArrowUp, AtSign, ChevronDown, LockKeyhole, PanelLeft, Plus, Settings2, Square } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { InputGroup, InputGroupAddon, InputGroupTextarea } from '@/components/ui/input-group'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { errorMessage } from '@/services/workbench'
import { getPiModels, getPiRuntime, type AgentModelOption } from '@/services/workbench-agent'
import type { PiModel, PiRuntimeStatus } from '@/services/workbench-platform'
import { assistantLabel, getBotCheckout, type AssistantSettings, type BotCheckout, type BotFolder, type ChannelSettings } from '@/services/workbench-bots'
import { useBots } from './hooks/useBots'
import AssistantFields from './components/AssistantFields.vue'
import ChannelFields from './components/ChannelFields.vue'
import BotSidebar from './components/BotSidebar.vue'
import BotModelSelect from './components/BotModelSelect.vue'
import BotAvatar from './components/BotAvatar.vue'
import BotChannelAvatar from './components/BotChannelAvatar.vue'
import BotRoundCard from './components/BotRoundCard.vue'
import '@/views/PiWorkspace/workspace.css'
import './workspace.css'

const state = useBots()
const { catalog, selected, view, editor, active, profileOwner, channelOwner, recipient, runtime, hasReceipt, inFlight, operation, errors, catalogError, lastSeen } = state
const conv = computed(() => view.value?.conversation)
const canChange = computed(() => !!conv.value && !conv.value.archived && !active.value && !hasReceipt.value && !inFlight.has(selected.value))
const wideNav = useMediaQuery('(min-width: 960px)')
const wideSettings = useMediaQuery('(min-width: 1280px)')
const navOpen = shallowRef(false)
const settingsOpen = shallowRef(false)
const scopeOpen = shallowRef(false)
const mentionOpen = shallowRef(false)
const editorPanel = useTemplateRef<HTMLElement>('messageArea')
const messageList = useTemplateRef<HTMLElement>('messageList')
let followLatest = true
const roundLimit = shallowRef(16)
const models = shallowRef<AgentModelOption[]>([])
const availability = shallowRef<PiRuntimeStatus>()
const readinessError = shallowRef('')
const refreshRuntime = shallowRef(0)
const checkBusy = shallowRef(false)
const stagedScope = shallowRef<BotCheckout>()
const scopeError = shallowRef('')
const scopeProject = shallowRef('')
const scopeModel = shallowRef<PiModel | null>(null)
const assistantDrafts = reactive<Record<string, AssistantSettings>>({})
const channelDrafts = reactive<Record<string, ChannelSettings>>({})
const newAssistant = () => ({ name: '', title: '', instruction: '', profile: 'custom' as const, runtime: { model: null } })
const newChannel = () => ({ name: '', title: '', instruction: '', memberIds: [], defaultAssistantId: '' })
const assistantForm = ref<AssistantSettings>(newAssistant())
const channelForm = ref<ChannelSettings>(newChannel())
const folderName = shallowRef('')
const folder = shallowRef<BotFolder>()
const moveTarget = shallowRef<{ id: string; name: string }>()
const moveFolder = shallowRef('')
const sessionTitle = shallowRef('')
const formError = shallowRef('')
const settingsNotice = shallowRef('')
const editBasis = shallowRef<{ conversationId: string; checkout: BotCheckout; assistantId: string; name: string }>()
type FormKind = 'assistant' | 'channel' | 'folder' | 'delete-folder' | 'move' | 'rename' | 'new-dialogue' | 'grant'
const form = shallowRef<FormKind>()
const titles: Record<FormKind, string> = {
  assistant: '新建助手', channel: '新建频道', folder: '文件夹', 'delete-folder': '删除文件夹',
  move: '移动到文件夹', rename: '重命名会话', 'new-dialogue': '开始新对话', grant: '允许本轮编辑'
}
const members = computed(() => catalog.value?.catalog.assistants.filter(item => channelOwner.value?.settings.memberIds.includes(item.id)) ?? [])
const histories = computed(() => catalog.value?.conversations.filter(item => item.ownerId === conv.value?.ownerId && item.archived) ?? [])
const effectiveModel = computed(() => runtime.value?.model)
const settingTitle = computed(() => (channelOwner.value ? '频道设置' : '助手设置') + ' · ' + (channelOwner.value ?? profileOwner.value)?.settings.name)

watch(selected, () => { roundLimit.value = 16; settingsNotice.value = ''; navOpen.value = false })
watch([wideNav, wideSettings], ([nav, settings]) => {
  if (nav) navOpen.value = false
  if (!settings && !conv.value) settingsOpen.value = false
})
watch([profileOwner, channelOwner], ([bot, channel]) => {
  if (bot && !assistantDrafts[bot.id]) {
    assistantDrafts[bot.id] = { ...bot.settings, runtime: { ...bot.settings.runtime } }
  }
  if (channel && !channelDrafts[channel.id]) {
    channelDrafts[channel.id] = { ...channel.settings, memberIds: [...channel.settings.memberIds] }
  }
}, { immediate: true })
watch([() => effectiveModel.value?.provider, () => effectiveModel.value?.id, () => !!conv.value, refreshRuntime], (_, __, cleanup) => {
  availability.value = undefined
  readinessError.value = ''
  if (!conv.value) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  void getPiRuntime({ selectedModel: effectiveModel.value ?? undefined }, controller.signal).then(result => {
    if (!controller.signal.aborted) availability.value = result
  }).catch(cause => {
    if (!controller.signal.aborted) readinessError.value = errorMessage(cause)
  })
}, { immediate: true })
watch([settingsOpen, form, scopeOpen], ([opened, current, scope]) => {
  if (!scope && !opened && current !== 'assistant') return
  if (models.value.length) return
  void getPiModels().then(result => { models.value = result.models }).catch(() => {})
})
function scrollToLatest() {
  if (editorPanel.value) editorPanel.value.scrollTop = editorPanel.value.scrollHeight
}
function rememberScroll() {
  const panel = editorPanel.value
  if (panel) followLatest = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 100
}
async function loadEarlier() {
  const panel = editorPanel.value
  if (!panel) return
  followLatest = false
  const previousHeight = panel.scrollHeight
  const previousTop = panel.scrollTop
  roundLimit.value += 16
  await nextTick()
  panel.scrollTop = previousTop + panel.scrollHeight - previousHeight
}
useResizeObserver(messageList, () => { if (followLatest) scrollToLatest() })
watch([selected, () => view.value?.rounds.at(-1)?.id], () => {
  followLatest = true
  void nextTick(scrollToLatest)
})

function showForm(kind: FormKind) {
  formError.value = ''
  form.value = kind
}
function newEntry(kind: 'assistant' | 'channel' | 'folder') {
  assistantForm.value = newAssistant()
  channelForm.value = newChannel()
  folder.value = undefined
  folderName.value = ''
  navOpen.value = false
  showForm(kind)
}
function move(id: string, name: string, folderId: string | null) {
  moveTarget.value = { id, name }
  moveFolder.value = folderId ?? ''
  navOpen.value = false
  showForm('move')
}
function renameFolder(value: BotFolder) {
  folder.value = value
  folderName.value = value.name
  navOpen.value = false
  showForm('folder')
}
function deleteFolder(value: BotFolder) {
  folder.value = value
  navOpen.value = false
  showForm('delete-folder')
}
async function commitForm() {
  let ok = false
  const choice = form.value
  switch (choice) {
    case 'assistant': ok = await state.changeCatalog({ action: 'saveAssistant', settings: assistantForm.value }); break
    case 'channel': ok = await state.changeCatalog({ action: 'saveChannel', settings: channelForm.value }); break
    case 'folder': ok = await state.changeCatalog({ action: 'saveFolder', id: folder.value?.id, name: folderName.value }); break
    case 'delete-folder': ok = await state.changeCatalog({ action: 'deleteFolder', id: folder.value?.id }); break
    case 'move': ok = await state.changeCatalog({ action: 'move', id: moveTarget.value?.id, folderId: moveFolder.value || null }); break
    case 'rename': ok = await state.changeConversation({ action: 'saveConversation', title: sessionTitle.value, archived: false }); break
    case 'new-dialogue':
      if (conv.value && !await state.saveDraft(conv.value.id)) break
      ok = await state.changeCatalog({ action: 'newConversation', ownerId: conv.value?.ownerId })
      break
    case 'grant':
      if (!editBasis.value || editBasis.value.conversationId !== selected.value) break
      ok = await state.changeConversation({ action: 'grantEdit', checkout: editBasis.value.checkout.digest, assistantId: editBasis.value.assistantId })
      break
  }
  if (form.value !== choice) return
  if (ok) form.value = undefined
  else formError.value = errors[selected.value] || catalogError.value || '无法保存，请核对当前记录。'
}
async function saveSettings() {
  const bot = profileOwner.value
  const channel = channelOwner.value
  settingsNotice.value = ''
  const result = channel && channelDrafts[channel.id] ? await state.changeCatalog({ action: 'saveChannel', id: channel.id, settings: channelDrafts[channel.id] })
    : bot && assistantDrafts[bot.id] ? await state.changeCatalog({ action: 'saveAssistant', id: bot.id, settings: assistantDrafts[bot.id] }) : false
  if (result && (channelOwner.value?.id ?? profileOwner.value?.id) === (channel?.id ?? bot?.id)) settingsNotice.value = '设置已保存'
}
function showScope() {
  scopeProject.value = conv.value?.checkout?.projectId ?? ''
  stagedScope.value = conv.value?.checkout ?? undefined
  scopeModel.value = conv.value?.runtime?.model ?? null
  scopeError.value = ''
  scopeOpen.value = true
}
watch([scopeProject, scopeOpen], ([id, open], _, cleanup) => {
  stagedScope.value = undefined
  scopeError.value = ''
  checkBusy.value = false
  if (!id || !open) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  checkBusy.value = true
  void getBotCheckout(id, controller.signal).then(data => {
    if (!controller.signal.aborted) stagedScope.value = data
  }).catch(cause => {
    if (!controller.signal.aborted) scopeError.value = errorMessage(cause)
  }).finally(() => { if (!controller.signal.aborted) checkBusy.value = false })
})
async function saveScope() {
  if (!conv.value || !canChange.value || (scopeProject.value && !stagedScope.value)) return
  const id = conv.value.id
  const ok = await state.changeConversation({ action: 'setCheckout', projectId: scopeProject.value || null, checkout: stagedScope.value?.digest ?? null })
  if (!ok || id !== selected.value) return
  if (conv.value.runtime && !view.value?.rounds.length && JSON.stringify(conv.value.runtime.model) !== JSON.stringify(scopeModel.value)) {
    if (!await state.changeConversation({ action: 'setRuntime', runtime: { model: scopeModel.value } })) return
  }
  scopeOpen.value = false
}
async function prepareGrant() {
  if (!canChange.value || !recipient.value || !conv.value?.checkout || !availability.value?.available) return
  const original = conv.value
  const bot = recipient.value
  try {
    const current = await getBotCheckout(original.checkout!.projectId)
    if (conv.value?.id !== original.id || recipient.value?.id !== bot.id) return
    if (current.digest !== original.checkout!.digest) { errors[original.id] = '工程检出已变化，请在运行设置重新核对。'; return }
    editBasis.value = { conversationId: original.id, checkout: current, assistantId: bot.id, name: bot.settings.name }
    scopeOpen.value = false
    showForm('grant')
  } catch (cause) { errors[original.id] = errorMessage(cause) }
}
function selectAssistant(id: string | null) {
  state.changeDraft(editor.value?.text ?? '', id, true)
  mentionOpen.value = false
  void nextTick(() => document.getElementById('bot-draft')?.focus())
}
function send() {
  if (!availability.value?.available || !canChange.value) return
  void state.send()
}
function composerKey(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === '@' && channelOwner.value && event.target instanceof HTMLTextAreaElement) {
    const at = event.target.selectionStart
    if (at === 0 || /\s/u.test(event.target.value[at - 1] ?? '')) {
      event.preventDefault()
      mentionOpen.value = true
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() }
}
function readConversation(id: string) {
  state.choose(id)
  if (!wideSettings.value) settingsOpen.value = false
}
function focusGrantCancel(event: Event) {
  if (form.value !== 'grant') return
  event.preventDefault()
  document.getElementById('bot-grant-cancel')?.focus()
}
</script>

<template>
  <div class="pi-workspace bot-workbench" :data-history="wideNav" :data-settings="wideSettings && settingsOpen && !!conv">
    <BotSidebar v-if="catalog && wideNav" :source="catalog" :owner="conv?.ownerId" :conversation="selected" :last-seen="lastSeen" :pending="operation"
      @pick="state.choose" @create="newEntry" @move="move" @rename="renameFolder" @remove="deleteFolder"
      @fold="state.changeCatalog({ action: 'foldFolder', id: $event.id, collapsed: !$event.collapsed })"
      @session="state.changeCatalog({ action: 'newConversation', ownerId: $event })" />
    <section class="pi-stage bot-stage">
      <header class="pi-bar bot-top">
        <Button v-if="!wideNav" type="button" size="icon" variant="ghost" aria-label="打开助手与频道" @click="navOpen = true"><PanelLeft /></Button>
        <Button variant="ghost" size="icon" as-child><RouterLink to="/agent" aria-label="返回 AI Agent"><ArrowLeft /></RouterLink></Button>
        <div class="pi-bar-identity min-w-0">
          <BotChannelAvatar v-if="channelOwner" :members="members" :size="34" />
          <BotAvatar v-else :profile="profileOwner?.settings.profile" :size="34" />
          <div class="min-w-0"><h1 class="truncate">{{ channelOwner?.settings.name ?? profileOwner?.settings.name ?? 'Bot 工作区' }}</h1>
            <p v-if="conv" class="muted truncate text-xs">{{ channelOwner ? members.length + ' 位成员 · ' : '' }}{{ conv.archived ? '历史 · ' : '' }}{{ conv.title }}</p>
          </div>
        </div>
        <div class="ml-auto flex items-center gap-1">
          <DropdownMenu v-if="profileOwner && conv">
            <DropdownMenuTrigger as-child><Button type="button" size="sm" variant="ghost" aria-label="会话操作">会话<ChevronDown /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem @select="state.changeCatalog({ action: 'newConversation', ownerId: profileOwner.id })"><Plus />新建会话</DropdownMenuItem>
              <DropdownMenuItem :disabled="!canChange" @select="sessionTitle = conv.title; showForm('rename')">重命名会话</DropdownMenuItem>
              <DropdownMenuItem :disabled="!!active || hasReceipt" @select="state.changeConversation({ action: 'saveConversation', title: conv.title, archived: !conv.archived })">
                {{ conv.archived ? '恢复会话' : '归档会话' }}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button v-if="conv" type="button" size="icon" variant="ghost" :aria-label="channelOwner ? '频道设置' : '助手设置'" :aria-expanded="settingsOpen"
            @click="settingsOpen = !settingsOpen"><Settings2 /></Button>
        </div>
      </header>
      <div v-if="catalogError" class="bot-notice" role="alert">{{ catalogError }} <Button size="sm" variant="ghost" @click="state.refreshCatalog()">重新加载</Button></div>
      <LoadingSkeleton v-if="!catalog && !catalogError" variant="text" :rows="4" label="正在读取助手与频道" class="m-8" />
      <div v-else-if="selected && !view" class="bot-start">
        <p v-if="errors[selected]" role="alert">{{ errors[selected] }}</p>
        <Button v-if="errors[selected]" variant="outline" @click="state.open(selected)">重试读取</Button>
        <LoadingSkeleton v-else variant="text" :rows="3" label="正在读取会话" />
      </div>
      <div v-else-if="catalog && !view" class="bot-start">
        <BotAvatar :size="70" /><h2>创建你的第一个助手</h2>
        <p class="muted">设置职责后即可发起独立会话，或把助手组成频道。</p>
        <Button @click="newEntry('assistant')"><Plus />新建助手</Button>
      </div>
      <template v-else-if="view && conv">
        <div ref="messageArea" class="bot-conversation" :aria-label="channelOwner ? '频道消息' : '助手消息'" @scroll.passive="rememberScroll">
          <div v-if="!view.rounds.length" class="bot-start">
            <BotChannelAvatar v-if="channelOwner" :members="members" :size="65" />
            <BotAvatar v-else :profile="profileOwner?.settings.profile" :size="65" />
            <h2>{{ channelOwner ? '开始频道对话' : '与 ' + (profileOwner?.settings.name ?? '助手') + ' 对话' }}</h2>
            <p class="muted">{{ channelOwner?.settings.title || profileOwner?.settings.title || '请输入要处理的任务。' }}</p>
          </div>
          <div v-else :key="conv.id" ref="messageList" class="bot-messages">
            <Button v-if="view.rounds.length > roundLimit" size="sm" variant="outline" @click="loadEarlier">查看更早任务</Button>
            <BotRoundCard v-for="job in view.rounds.slice(-roundLimit)" :key="job.id" :job="job" :archived="conv.archived"
              @updated="state.updateRound" />
          </div>
        </div>
        <div v-if="conv.archived" class="bot-composer">
          <p v-if="conv.draft.text" class="whitespace-pre-wrap break-words"><strong>原对话草稿</strong><br>{{ conv.draft.text }}</p>
          <div class="flex flex-wrap items-center justify-between gap-2"><span class="muted">正在查看历史对话</span>
            <Button v-if="channelOwner" variant="outline" @click="state.choose(channelOwner.currentId)">返回当前对话</Button>
            <Button v-else variant="outline" @click="state.changeConversation({ action: 'saveConversation', title: conv.title, archived: false })">恢复会话</Button>
          </div>
        </div>
        <div v-else class="bot-composer">
          <div v-if="editor?.reviewDraft" class="bot-notice" role="status">
            工作台已保存其他版本。这里保留了本机草稿，请核对后保存。
            <Button size="sm" variant="outline" type="button" @click="state.saveDraft(conv.id, true)">保存本机草稿</Button>
          </div>
          <div v-else-if="errors[conv.id]" class="bot-notice" role="status">{{ errors[conv.id] }}
            <Button v-if="errors[conv.id]?.startsWith('草稿待保存')" size="sm" variant="ghost" @click="state.saveDraft(conv.id)">重试保存</Button>
          </div>
          <p v-if="hasReceipt" class="bot-notice" role="status">受理结果待核对。<Button size="sm" variant="outline" :disabled="inFlight.has(selected)" @click="state.verifyReceipt()">核对回执</Button></p>
          <p v-if="active?.status === 'waitingInput'" class="muted mb-1 text-xs">本轮正在等待答复。可在原问题卡提交，底部可准备下一轮。</p>
          <p v-else-if="availability?.available === false || readinessError" class="bot-notice" role="status">
            {{ availability?.message || readinessError || 'Pi 宿主尚未就绪' }}
            <Button size="sm" variant="ghost" @click="refreshRuntime++">重新检测</Button>
          </p>
          <p v-if="channelOwner && !recipient" class="bot-notice" role="status">请重新选择点名助手。原草稿已保留。</p>
          <InputGroup class="bot-input">
            <InputGroupTextarea id="bot-draft" :model-value="editor?.text ?? ''" aria-label="本轮任务" rows="2" maxlength="32000"
              placeholder="向助手发送任务…" @update:model-value="state.changeDraft(String($event))" @keydown="composerKey" />
            <InputGroupAddon align="block-end" class="bot-composer-tools">
              <Button size="sm" type="button" variant="ghost" aria-label="运行设置" @click="showScope"><Settings2 /></Button>
              <span class="muted min-w-0 truncate text-xs">{{ conv.checkout ? conv.checkout.name + ' · ' + (conv.grant ? '本轮编辑待发送' : '只读') : '独立范围' }}</span>
              <div class="ml-auto flex min-w-0 flex-wrap items-center gap-1">
                <DropdownMenu v-if="channelOwner" v-model:open="mentionOpen">
                  <DropdownMenuTrigger as-child><Button size="sm" type="button" variant="ghost" aria-label="选择接手助手"><AtSign />{{ recipient?.settings.name ?? '选择助手' }}</Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem @select="selectAssistant(null)">使用频道默认助手</DropdownMenuItem>
                    <DropdownMenuItem v-for="member in members" :key="member.id" @select="selectAssistant(member.id)">
                      <BotAvatar :profile="member.settings.profile" :size="19" />{{ assistantLabel(member, members) }}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button v-if="active" size="icon" type="button" variant="outline" aria-label="停止运行"
                  :disabled="active.status === 'stopping' || inFlight.has(selected)" @click="state.stop()"><Square /></Button>
                <Button v-else size="icon" type="button" aria-label="发送任务"
                  :disabled="!editor?.text.trim() || editor.reviewDraft || !recipient || !availability?.available || !canChange" @click="send"><ArrowUp /></Button>
              </div>
            </InputGroupAddon>
          </InputGroup>
          <p class="muted mt-1 text-xs">{{ availability ? 'Pi · ' + (effectiveModel?.id ?? availability.model?.id ?? '默认模型') : '正在核对 Pi' }}<span v-if="channelOwner"> · @ 选择成员</span></p>
        </div>
      </template>
    </section>

    <component :is="wideSettings ? 'aside' : Sheet" v-if="conv && catalog && (profileOwner || channelOwner) && (!wideSettings || settingsOpen)"
      :open="settingsOpen" :class="wideSettings && settingsOpen ? 'bot-settings' : undefined"
      @update:open="settingsOpen = $event">
      <component :is="wideSettings ? 'div' : SheetContent" v-if="!wideSettings || settingsOpen" class="bot-settings-body">
        <component :is="wideSettings ? 'h2' : SheetTitle" class="bot-settings-title">{{ settingTitle }}</component>
        <SheetDescription v-if="!wideSettings" class="sr-only">维护选中的助手或频道</SheetDescription>
        <form class="bot-settings-form" @submit.prevent="saveSettings">
          <AssistantFields v-if="profileOwner && assistantDrafts[profileOwner.id]" v-model="assistantDrafts[profileOwner.id]!" :models="models" />
          <ChannelFields v-if="channelOwner && channelDrafts[channelOwner.id]" v-model="channelDrafts[channelOwner.id]!" :assistants="catalog.catalog.assistants" />
          <p v-if="settingsNotice" role="status" class="muted">{{ settingsNotice }}</p>
          <Button type="submit" :disabled="operation">保存设置</Button>
        </form>
        <div v-if="channelOwner" class="bot-settings-history">
          <Button variant="outline" :disabled="!canChange" @click="showForm('new-dialogue')">开始新对话</Button>
          <h3 v-if="histories.length">历史对话</h3>
          <Button v-for="item in histories" :key="item.id" variant="ghost" class="justify-start" @click="readConversation(item.id)">{{ item.title }}</Button>
        </div>
      </component>
    </component>
  </div>

  <Sheet v-if="catalog" v-model:open="navOpen">
    <SheetContent side="left" class="bot-nav-sheet"><SheetTitle class="sr-only">助手与频道</SheetTitle>
      <SheetDescription class="sr-only">选择助手、频道或会话</SheetDescription>
      <BotSidebar :source="catalog" :owner="conv?.ownerId" :conversation="selected" :last-seen="lastSeen" :pending="operation"
        @pick="id => { state.choose(id); navOpen = false }" @create="newEntry" @move="move" @rename="renameFolder" @remove="deleteFolder"
        @fold="state.changeCatalog({ action: 'foldFolder', id: $event.id, collapsed: !$event.collapsed })"
        @session="state.changeCatalog({ action: 'newConversation', ownerId: $event })" />
    </SheetContent>
  </Sheet>

  <Dialog :open="!!form" @update:open="!$event && (form = undefined)">
    <DialogContent v-if="form" class="bot-dialog" @open-auto-focus="focusGrantCancel">
      <DialogHeader><DialogTitle>{{ titles[form] }}</DialogTitle>
        <DialogDescription v-if="form === 'grant'">明确授权后，可在下一次发送时直接修改下列检出中的受控文件。</DialogDescription>
        <DialogDescription v-else class="sr-only">保存本次配置</DialogDescription>
      </DialogHeader>
      <form class="grid gap-4" @submit.prevent="commitForm">
        <AssistantFields v-if="form === 'assistant'" v-model="assistantForm" :models="models" />
        <ChannelFields v-else-if="form === 'channel'" v-model="channelForm" :assistants="catalog?.catalog.assistants ?? []" creating />
        <div v-else-if="form === 'folder'"><Label for="bot-folder-name">文件夹名称</Label><Input id="bot-folder-name" v-model="folderName" maxlength="120" required /></div>
        <p v-else-if="form === 'delete-folder'">删除「{{ folder?.name }}」后，助手和频道会回到未分组。</p>
        <Select v-else-if="form === 'move'" :model-value="moveFolder || 'unfiled'" @update:model-value="moveFolder = $event === 'unfiled' ? '' : String($event)">
          <SelectTrigger :aria-label="'移动 ' + moveTarget?.name"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="unfiled">未分组</SelectItem>
            <SelectItem v-for="entry in catalog?.catalog.folders" :key="entry.id" :value="entry.id">{{ entry.name }}</SelectItem></SelectContent>
        </Select>
        <div v-else-if="form === 'rename'"><Label for="bot-session-title">会话标题</Label><Input id="bot-session-title" v-model="sessionTitle" maxlength="120" required /></div>
        <p v-else-if="form === 'new-dialogue'">当前消息、追踪和草稿会移入只读历史。新对话从独立范围开始。</p>
        <dl v-else-if="form === 'grant' && editBasis" class="bot-scope-facts">
          <dt>接手助手</dt><dd>{{ editBasis.name }}</dd>
          <dt>会话</dt><dd>{{ channelOwner?.settings.name ? channelOwner.settings.name + ' · ' : '' }}{{ conv?.title }}</dd>
          <dt>工程路径</dt><dd>{{ editBasis.checkout.path }}</dd>
          <dt>分支及版本</dt><dd>{{ editBasis.checkout.branch ?? '分离 HEAD' }} · {{ editBasis.checkout.head }}</dd>
        </dl>
        <p v-if="formError" class="bot-notice" role="alert">{{ formError }}</p>
        <DialogFooter><Button :id="form === 'grant' ? 'bot-grant-cancel' : undefined" type="button" variant="outline" @click="form = undefined">{{ form === 'grant' ? '继续只读' : '取消' }}</Button>
          <Button type="submit" :disabled="operation">{{ form === 'grant' ? '允许本轮编辑' : form === 'delete-folder' ? '删除文件夹' : form === 'new-dialogue' ? '开始新对话' : '保存' }}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>

  <Sheet v-model:open="scopeOpen">
    <SheetContent class="bot-scope-sheet">
      <SheetTitle>运行设置</SheetTitle>
      <SheetDescription>核对本会话的工程、检出、模型和本轮权限。</SheetDescription>
      <div v-if="conv" class="grid gap-4 px-4 pb-5">
        <Select :model-value="scopeProject || 'private'" :disabled="!!view?.rounds.length || !canChange"
          @update:model-value="scopeProject = $event === 'private' ? '' : String($event)">
          <SelectTrigger aria-label="关联工程" class="w-full"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="private">独立范围</SelectItem>
            <SelectItem v-for="project in catalog?.projects" :key="project.id" :value="project.id">{{ project.name }}</SelectItem>
          </SelectContent>
        </Select>
        <p v-if="checkBusy" role="status" class="muted">正在核对工程…</p>
        <p v-if="scopeError || errors[selected]" class="bot-notice" role="alert">{{ scopeError || errors[selected] }}</p>
        <dl v-if="stagedScope" class="bot-scope-facts"><dt>工程路径</dt><dd>{{ stagedScope.path }}</dd>
          <dt>分支及版本</dt><dd>{{ stagedScope.branch ?? '分离 HEAD' }} · {{ stagedScope.head }}</dd>
        </dl>
        <BotModelSelect v-if="conv.runtime && !view?.rounds.length" v-model="scopeModel" :models="models" label="本会话模型" />
        <p class="muted">Pi · {{ conv.grant ? '本轮编辑待发送' : conv.checkout ? '只读' : '独立范围' }}</p>
        <Button :disabled="!canChange || checkBusy || (!!scopeProject && !stagedScope) || operation" @click="saveScope">采用设置</Button>
        <Button v-if="conv.grant" type="button" variant="outline" :disabled="!canChange" @click="state.changeConversation({ action: 'revokeEdit' })">撤回本轮编辑</Button>
        <Button v-else-if="conv.checkout" type="button" variant="outline" :disabled="!canChange || !availability?.available" @click="prepareGrant">
          <LockKeyhole />申请本轮编辑
        </Button>
      </div>
    </SheetContent>
  </Sheet>
</template>

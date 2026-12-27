import type { CreationProjects } from './useCreationProjects'
import { ref, shallowRef, watch } from 'vue'
import { ApiError, errorMessage } from '@/services/workbench'
import { createBotObject, defaultBotHost, getSetupScenarios, verifyBotCreation, type InitialSkillPreview, type AssistantSettings, type ChannelSettings } from '@/services/workbench-bots'

export type CreationKind = 'assistant' | 'channel'
const key = 'yss.bot.creation'
const assistant = (): AssistantSettings => ({ name: '', title: '', instruction: '', profile: 'custom',
  runtime: { host: defaultBotHost(), model: null } })
const channel = (): ChannelSettings => ({ name: '', title: '', instruction: '', purpose: '', expectedDelivery: '',
  memberDuties: {}, memberIds: [], defaultAssistantId: '', recentWorkEnabled: true, notificationMode: 'normal',
  memberProjectDefault: 'channel', mainProjectId: null })
interface SavedDrafts {
  assistant: AssistantSettings; channel: ChannelSettings; open?: CreationKind; nested: boolean
  sourceId?: string; receipt?: { id: string; kind: CreationKind }
}
function read(): Partial<SavedDrafts> {
  try { return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {} } catch { return {} }
}

export function useBotCreation() {
  const saved = read()
  const assistantForm = ref(saved.assistant ?? assistant())
  const channelForm = ref({ ...channel(), ...saved.channel })
  const active = shallowRef(saved.open)
  const nested = shallowRef(!!saved.nested)
  const receipt = shallowRef(saved.receipt)
  let retryChannel: { id: string; draft: string } | undefined
  const sourceId = shallowRef(saved.sourceId)
  const busy = shallowRef(false)
  const error = shallowRef('')
  const profilePreview = shallowRef<InitialSkillPreview>()
  const previewError = shallowRef('')
  const refresh = shallowRef(0)
  function refreshProfile() { refresh.value++ }
  watch([active, sourceId, () => assistantForm.value.profile, refresh], ([kind, source, profile], _, cleanup) => {
    previewError.value = ''
    profilePreview.value = undefined
    if (kind !== 'assistant' || source || profile === 'custom') return
    const request = new AbortController()
    cleanup(() => request.abort())
    void getSetupScenarios(null, request.signal).then(data => {
      if (request.signal.aborted) return
      profilePreview.value = data.cliProfiles.find(p => p.id === profile)?.initialSkills
      if (!profilePreview.value) previewError.value = data.bundleDigest
        ? 'CLI 缺少此角色的默认技能清单，请更新后重试。'
        : '本机 YSS CLI 没有返回技能目录，请检查安装和版本后重试。'
    }).catch(cause => {
      if (!request.signal.aborted) previewError.value = errorMessage(cause)
    })
  }, { immediate: true })
  function persist() {
    try {
      localStorage.setItem(key, JSON.stringify({ assistant: assistantForm.value, channel: channelForm.value,
        open: active.value, nested: nested.value, sourceId: sourceId.value, receipt: receipt.value } satisfies SavedDrafts))
    } catch { /* In-memory drafts remain usable if browser storage is unavailable. */ }
  }
  watch([assistantForm, channelForm, active, nested, sourceId, receipt], persist, { deep: true, flush: 'sync' })

  function open(kind: CreationKind, fromChannel = false) {
    error.value = ''
    active.value = receipt.value?.kind ?? kind
    if (!receipt.value && fromChannel) nested.value = true
  }
  function close(discard = false) {
    if (busy.value) return
    const kind = active.value
    if (discard && !receipt.value) {
      if (kind === 'assistant') { assistantForm.value = assistant(); sourceId.value = undefined }
      else if (kind === 'channel') { channelForm.value = channel(); retryChannel = undefined }
    }
    active.value = kind === 'assistant' && nested.value && !receipt.value ? 'channel' : undefined
    if (active.value === 'channel') nested.value = false
    error.value = ''
  }
  function accept(kind: CreationKind, selectedId: string) {
    receipt.value = undefined
    const returnToChannel = kind === 'assistant' && nested.value
    if (kind === 'assistant') { assistantForm.value = assistant(); sourceId.value = undefined }
    else { channelForm.value = channel(); retryChannel = undefined }
    active.value = returnToChannel ? 'channel' : undefined
    nested.value = false
    return { selectedId, returnToChannel }
  }
  async function save(version: number, sourceRevision?: number, projects?: CreationProjects) {
    const kind = active.value
    if (!kind || receipt.value || busy.value || projects?.blocked) return
    if (kind === 'assistant' && !sourceId.value && assistantForm.value.profile !== 'custom' && !profilePreview.value) {
      error.value = previewError.value || '正在核对角色技能，请稍候。'
      return
    }
    error.value = ''
    projects?.start()
    busy.value = true
    const draft = kind === 'channel' ? JSON.stringify([version, channelForm.value]) : ''
    const request = { id: retryChannel?.draft === draft ? retryChannel.id : crypto.randomUUID(), kind }
    receipt.value = request
    try {
      const reply = await createBotObject(request.id, kind === 'assistant'
        ? { action: 'saveAssistant', version, settings: assistantForm.value, sourceId: sourceId.value, sourceRevision, skillPreviewDigest: profilePreview.value?.digest }
        : { action: 'saveChannel', version, settings: channelForm.value, projectConfirmations: projects?.confirmations })
      return accept(kind, reply.selectedId)
    } catch (cause) {
      projects?.failed(cause)
      if (cause instanceof ApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408) {
        if (draft && cause.context.recovery) retryChannel = { id: request.id, draft }
        receipt.value = undefined
        if (cause.status === 409) refreshProfile()
      }
      error.value = errorMessage(cause)
    } finally { projects?.stop(); busy.value = false }
  }
  async function check() {
    const pending = receipt.value
    if (!pending || busy.value) return
    busy.value = true
    try {
      const result = await verifyBotCreation(pending.id)
      if (result.state === 'saved') return accept(pending.kind, result.selectedId)
      receipt.value = undefined
      error.value = result.state === 'deleted' ? '原请求创建的对象已删除。' : '已确认原请求未保存，草稿可以重新提交。'
    } catch (cause) {
      error.value = errorMessage(cause)
    } finally { busy.value = false }
  }
  return { assistantForm, channelForm, active, nested, receipt, sourceId, busy, error, open, close, save, check, profilePreview, previewError, refreshProfile }
}

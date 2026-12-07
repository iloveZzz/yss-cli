import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import {
  defaultAssistantSettings, defaultFolders, displayedSkills, effectiveFolders, sampleAssistantSettings,
  type AssistantChange, type AssistantSettings, type FolderSetting,
} from './assistantSettings'
import { finishTrace, finishTraceStep, sampleImportTrace, sampleWriteTrace, startTraceStep } from './executionTrace'
import { newCreationState, sampleDelivery, type AttentionItem, type CreationReceipt, type CreationState } from './lifecycle'
import {
  createImportQuestion, finishRound, newBotConfig, newChannelConfig, newChannelConversation, newSession, objectLabel, permissionLabel, profiles, projectVersion,
  roundIsActive, settlePlan, taskPlan,
  sampleBots, sampleProjects, sampleSessions,
  type Bot, type BotConfig, type Channel, type ChannelConfig, type ChannelConversation,
  type Conversation, type Engine, type Grant, type ModelChoice, type Project,
  type ObjectKind, type Round, type Scene, type Session, type SidebarFolder,
} from './model'

interface Workspace {
  bots: Bot[]
  channels: Channel[]
  projects: Project[]
  sessions: Session[]
  folders: SidebarFolder[]
  assignments: Record<string, string>
  lastSession: Record<string, string>
  selected: { kind: 'bot' | 'channel'; id: string }
  viewedHistory: string
  counter: number
  simulatedFailureUsed: boolean
  assistantSettings: Record<string, AssistantSettings>
  creation: CreationState
  runtimeRechecked?: boolean
}

const localAdmissionRound = 'OV-R02'

function sampleWorkspace(scene: Scene): Workspace {
  const bots = scene === 'empty' || scene === 'lifecycle-empty' ? [] : sampleBots()
  const projects = scene === 'empty' ? [] : sampleProjects()
  const project = projects[0]
  const sessions = project && bots.length ? sampleSessions(bots, project) : []
  const channel = newChannelConversation('scrm-chat-1', 1)
  const channelName = 'SCRM 开发团队'
  const [frontend, spec, backend] = bots
  if (scene === 'overview' && spec) {
    const writing = sessions.find(item => item.id === 'frontend-main')
    if (writing) writing.draft = '复核员工目录空状态，补充窄屏与键盘回焦的检查结果。'
    const review = sessions.find(item => item.botId === spec.id)
    if (review) {
      const question = createImportQuestion(scene)
      review.title = '联系人批量导入方案'
      review.rounds.push({
        id: 'OV-R01', assistant: { ...spec }, prompt: '请确定联系人批量导入的失败行重试范围。',
        answer: '', engine: spec.engine, model: spec.model, project: null,
        permission: 'private', status: 'waiting', file: 'none', time: '14:18',
        activity: ['梳理失败与成功样本', '等待确认重试范围'],
        plan: taskPlan(true).map((step, index) => ({
          ...step, status: index === 0 ? 'done' : index === 1 ? 'waiting' : 'pending',
        })),
        question, trace: sampleImportTrace(question.id, false),
      })
    }
  }
  if (scene === 'assistant-settings' && frontend && project) {
    sessions[0]?.rounds.push({
      id: 'R-1002', assistant: { ...frontend }, prompt: '以后交付先给结论，再列证据。',
      engine: frontend.engine, model: frontend.model, project: { ...project }, permission: 'read',
      status: 'done', activity: ['已提出记忆候选'], file: 'none', time: '10:26',
      answer: '我可以记住这条交付偏好。确认后，可在我的新单聊使用。',
    })
  }
  if (frontend && spec && project) {
    channel.rounds.push({
      id: 'C-101', assistant: { ...spec }, prompt: '请梳理联系人批量导入的验收场景，重点区分重复数据和部分失败。',
      answer: '导入结果应分开呈现成功、重复和失败。重复联系人保留原记录，失败行可下载明细，重试时无需重新提交成功行。',
      engine: spec.engine, model: spec.model, project: null, permission: 'private', status: 'done',
      activity: ['使用频道指令', '已补充三类验收场景'], file: 'none', time: '10:26',
      channelContext: { name: channelName, messageCount: 0, lastReply: '' },
    })
    channel.rounds.push({
      id: 'C-102', assistant: { ...frontend }, prompt: '请接着上面的验收场景，看看结果页如何组织。',
      answer: '结果页可以在顶部列出三类数量。用户选择「查看失败明细」后保留导入批次，可只修正失败行再上传。',
      engine: frontend.engine, model: frontend.model, project: null, permission: 'private', status: 'done',
      activity: ['读取当前对话 · 2 条已发布消息', '已整理导入结果页的反馈'], file: 'none', time: '10:28',
      channelContext: { name: channelName, messageCount: 2, lastReply: channel.rounds[0]!.answer },
    })
    if (scene === 'lifecycle') {
      channel.projectId = project.id
      channel.checked = projectVersion(project)
      channel.rounds.push({
        id: 'C-402', assistant: { ...frontend }, prompt: '完善员工目录空状态和搜索反馈，核对窄屏与键盘回焦。',
        answer: '员工目录空状态已更新。还需完成搜索反馈，并核对窄屏及键盘回焦。',
        engine: frontend.engine, model: frontend.model, project: { ...project }, permission: 'edit',
        status: 'done', file: 'written', delivery: structuredClone(sampleDelivery), time: '10:42',
        activity: ['读取员工目录组件', '已确认写入 ' + project.example],
        channelContext: { name: channelName, messageCount: 4, lastReply: channel.rounds[1]!.answer },
      })
      sessions.find(item => item.botId === spec.id)?.rounds.push({
        id: 'R-401', assistant: { ...spec }, prompt: '整理联系人导入的验收和失败行重试范围。',
        answer: '', engine: spec.engine, model: spec.model, project: null, permission: 'private',
        status: 'waiting', file: 'none', time: '10:38', activity: ['等待确认重试范围'],
        question: createImportQuestion(scene), trace: sampleImportTrace('import_retry_scope', false),
      })
    }
    if (scene === 'channel-running') {
      // The rehearsal begins after a write, with the final receipt still outstanding.
      channel.rounds.length = 1
      channel.projectId = project.id
      channel.checked = projectVersion(project)
      channel.rounds.push({
        id: 'C-103', assistant: { ...frontend }, prompt: '按已确认的授权修改员工目录组件。',
        answer: '', engine: frontend.engine, model: frontend.model, project: { ...project },
        permission: 'edit', status: 'running', file: 'written',
        activity: ['本轮编辑已受理', '已写入 ' + project.example, '等待执行结果'],
        channelContext: { name: channelName, messageCount: 2, lastReply: channel.rounds[0]!.answer },
        trace: sampleWriteTrace(project.example),
      })
    }
    if (scene === 'task' || scene === 'task-retry' || scene === 'trace') {
      channel.rounds.length = 1
      const completed = scene === 'trace'
      const question = createImportQuestion(scene)
      if (completed) {
        question.state = 'answered'
        question.answer = '只重试失败行'
      }
      channel.rounds.push({
        id: completed ? 'C-301' : 'C-201', assistant: { ...spec },
        prompt: '整理联系人批量导入的重试方案，并给出可交接的验收结论。',
        answer: completed ? '只重试失败行，沿用原批次。已成功和重复的联系人保留原记录，失败明细继续按行显示原因。已用三类样例核对这一规则。' : '',
        engine: spec.engine, model: spec.model, project: null,
        permission: 'private', status: completed ? 'done' : 'waiting', file: 'none',
        activity: completed ? ['已核对导入规则', '收到重试范围答复', '已校验三类样例'] : ['已核对导入规则', '等待确认重试范围'],
        channelContext: { name: channelName, messageCount: 2, lastReply: channel.rounds[0]!.answer },
        plan: taskPlan(true).map((step, index) => ({
          ...step, status: completed || index === 0 ? 'done' : index === 1 ? 'waiting' : 'pending',
        })),
        question,
        trace: sampleImportTrace(question.id, completed),
      })
    }
  }
  const channels: Channel[] = frontend && spec && backend ? [{
    id: 'scrm-team', name: channelName, title: '联系人导入与员工目录',
    instruction: '围绕 CRM 的产品决策、界面和工程证据协作。答复时标明依据及需要继续核对的事项。',
    memberIds: [spec.id, frontend.id, backend.id], defaultBotId: spec.id, conversations: [channel],
    ...(scene === 'lifecycle' ? {
      purpose: '复核联系人导入与员工目录的交付',
      expectedDelivery: '说明交付结果、对应的工程证据和待验证项。',
      duties: { [spec.id]: '整理验收范围', [frontend.id]: '核对界面与交互', [backend.id]: '核对导入规则' },
    } : {}),
  }] : []
  return {
    bots, projects, sessions, channels,
    folders: bots.length ? [{ id: 'team-folder', name: '开发团队', collapsed: false }] : [],
    assignments: bots.length ? { frontend: 'team-folder', 'scrm-team': 'team-folder' } : {},
    lastSession: Object.fromEntries(sessions.filter(item => item.id !== 'frontend-a11y').map(item => [item.botId, item.id])),
    selected: scene === 'channel' || scene === 'channel-running' || scene === 'task' || scene === 'task-retry' || scene === 'trace' || scene === 'lifecycle'
      ? { kind: 'channel', id: 'scrm-team' }
      : { kind: 'bot', id: frontend?.id || '' },
    viewedHistory: '',
    counter: scene === 'assistant-settings' ? 1002 : 1001,
    simulatedFailureUsed: false,
    assistantSettings: scene === 'assistant-settings' ? { frontend: structuredClone(sampleAssistantSettings) } : scene === 'lifecycle' ? {
      frontend: {
        ...structuredClone(sampleAssistantSettings),
        memories: [{ id: 'frontend-preference', text: '交付先给结论，再列证据。', candidate: false, updated: '2026-12-03T10:26:00+08:00' }],
        folders: { crm: { mode: 'selected', paths: ['src/views/staff'] } },
      },
    } : {},
    creation: newCreationState(),
  }
}

const storageKey = (scene: Scene) => 'yss-bots-prototype:v1:' + scene

function persistWorkspace(scene: Scene, workspace: Workspace) {
  try { window.localStorage.setItem(storageKey(scene), JSON.stringify(workspace)) }
  catch { /* The rehearsal still works for the current page. */ }
}

function conversations(workspace: Workspace): Conversation[] {
  return [...workspace.sessions, ...workspace.channels.flatMap(channel => channel.conversations)]
}

function readWorkspace(scene: Scene): Workspace {
  try {
    const stored = window.localStorage.getItem(storageKey(scene))
    if (stored) {
      const workspace = JSON.parse(stored) as Workspace
      workspace.assistantSettings ??= {}
      workspace.creation ??= newCreationState()
      for (const channel of workspace.channels) {
        const current = channel.conversations[0]
        if (current?.recipientId && !channel.memberIds.includes(current.recipientId)) {
          current.recipientReviewRequired = true
          current.grant = null
        }
      }
      for (const conversation of conversations(workspace)) {
        if (conversation.pending?.roundId === localAdmissionRound) conversation.pending.localOnly = true
        for (const round of conversation.rounds) {
          if (round.id === localAdmissionRound) {
            round.activity = round.activity.map(note => note === '原请求已受理，回执尚未在本入口核对' ? '原请求已受理' : note)
          }
          if (round.status === 'waiting' && round.question?.state === 'saving') {
            round.question.state = 'open'
            round.question.feedback = '答复尚未保存。核对后可再次提交。'
          }
          if (round.status !== 'running' || round.stopRequested) continue
          round.status = 'interrupted'
          round.endedAt = Date.now()
          settlePlan(round, false)
          if (round.trace) finishTrace(round.trace, 'unknown', round.trace.startedAt)
          round.activity.push('重新打开演练 · 已保留原轮和执行记录')
          round.answer = '本轮演练已中断，可回看已记录的结果。'
        }
      }
      return workspace
    }
  } catch {
    // A restricted browser or an old rehearsal snapshot can start from the sample.
  }
  return sampleWorkspace(scene)
}

export function useBotWorkspace(initialScene: Scene, initialOtherEntry = false) {
  const scene = ref(initialScene)
  const data = ref(readWorkspace(initialScene))
  const otherEntry = shallowRef(initialOtherEntry)
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const checkingRuntime = shallowRef(false)
  let runtimeTimer: ReturnType<typeof setTimeout> | undefined
  const stopping = reactive(new Set(conversations(data.value).flatMap(item => item.rounds
    .filter(round => round.stopRequested).map(round => round.id))))
  watch(data, workspace => persistWorkspace(scene.value, workspace), { deep: true })
  onBeforeUnmount(clearTimers)

  const bot = computed(() => data.value.selected.kind === 'bot'
    ? data.value.bots.find(item => item.id === data.value.selected.id) : undefined)
  const channel = computed(() => data.value.selected.kind === 'channel'
    ? data.value.channels.find(item => item.id === data.value.selected.id) : undefined)
  const members = computed(() => channel.value?.memberIds.flatMap(id => {
    const member = data.value.bots.find(item => item.id === id)
    return member ? [member] : []
  }) ?? [])
  const botSessions = computed(() => data.value.sessions.filter(item => item.botId === bot.value?.id))
  const personalSession = computed(() => botSessions.value.find(item => item.id === data.value.lastSession[item.botId]))
  const channelConversation = computed(() => channel.value?.conversations.find(item => item.id === data.value.viewedHistory)
    ?? channel.value?.conversations[0])
  const session = computed<Conversation | undefined>(() => channelConversation.value ?? personalSession.value)
  const objectArchived = computed(() => !!(bot.value?.archived || channel.value?.archived))
  const readOnly = computed(() => objectArchived.value || !!session.value?.archived)
  const requestedMemberId = computed(() => channelConversation.value?.recipientId || channel.value?.defaultBotId)
  const recipient = computed(() => {
    if (!channel.value) return bot.value
    if (channelConversation.value?.recipientReviewRequired) return undefined
    return members.value.find(item => item.id === requestedMemberId.value && !item.archived)
  })
  const runtime = computed(() => channel.value ? recipient.value : personalSession.value)
  const project = computed(() => data.value.projects.find(item => item.id === session.value?.projectId))
  function pendingFor(current?: Conversation, sharedEntry = otherEntry.value): Conversation['pending'] {
    const receipt = current?.pending
    return sharedEntry && receipt?.localOnly ? null : receipt ?? null
  }

  const pending = computed(() => pendingFor(session.value))
  const activeRun = computed(() => session.value?.rounds.find(roundIsActive))
  const visibleRounds = computed(() => session.value?.rounds.filter(round => round.id !== pending.value?.roundId) ?? [])
  const unavailableIds = computed(() => data.value.bots.filter(item => !runtimeReady(item.engine)).map(item => item.id))
  const ready = computed(() => !checkingRuntime.value && !!recipient.value && !!runtime.value && runtimeReady(runtime.value.engine))
  const referenceOK = computed(() => {
    const current = session.value
    const reference = current?.reference
    return !reference || (reference.conversationId === current?.id && current.rounds.some(round =>
      round.id === reference.roundId && (reference.kind === 'message' || !roundIsActive(round))))
  })
  const scope = computed(() => settingsForRun(project.value, runtime.value?.engine))
  const permission = computed(() => {
    if (!project.value) return 'private'
    if (scope.value.folders?.mode === 'none') return 'blocked'
    return session.value?.grant ? 'edit' : 'read'
  })
  const permissionText = computed(() => {
    if (permission.value === 'edit') return '本轮编辑待发送'
    if (permission.value === 'private' && channel.value) return '频道独立范围'
    return permissionLabel[permission.value]
  })
  const canGrant = computed(() => !!project.value && ready.value && runtime.value?.engine !== 'DeepSeek Harness'
    && scope.value.settings.permission !== 'read' && scope.value.folders?.mode !== 'none'
    && !activeRun.value && !pending.value && !session.value?.unavailable && !readOnly.value
    && projectVersion(project.value) === session.value?.checked)
  const canSend = computed(() => ready.value && !!session.value?.draft.trim() && !activeRun.value && !pending.value
    && !session.value?.disconnected && !session.value?.unavailable && !readOnly.value && referenceOK.value)

  function runtimeReady(engine: Engine) {
    return !(scene.value === 'runtime' && engine === 'Pi' && !data.value.runtimeRechecked)
  }

  function recheckRuntime() {
    if (readOnly.value || checkingRuntime.value) return
    checkingRuntime.value = true
    runtimeTimer = setTimeout(() => {
      data.value.runtimeRechecked = true
      checkingRuntime.value = false
    }, 400)
  }

  function clearTimers() {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    stopping.clear()
    clearTimeout(runtimeTimer)
    checkingRuntime.value = false
  }

  function reset() {
    clearTimers()
    data.value = sampleWorkspace(scene.value)
  }

  function switchScene(next: Scene) {
    if (next === scene.value) return
    persistWorkspace(scene.value, data.value)
    clearTimers()
    scene.value = next
    data.value = readWorkspace(next)
    for (const current of conversations(data.value)) {
      for (const round of current.rounds) {
        if (round.stopRequested) stopping.add(round.id)
      }
    }
  }

  function nextId(prefix: string) {
    data.value.counter += 1
    return prefix + data.value.counter
  }

  function pick(kind: Workspace['selected']['kind'], id: string) {
    data.value.selected = { kind, id }
    data.value.viewedHistory = ''
  }

  function openConversation(id: string) {
    const personal = data.value.sessions.find(item => item.id === id)
    if (personal) {
      pick('bot', personal.botId)
      selectSession(id)
      return
    }
    const owner = data.value.channels.find(item => item.conversations.some(record => record.id === id))
    if (owner) {
      pick('channel', owner.id)
      if (owner.conversations[0]?.id !== id) readHistory(id)
    }
  }

  function attentionIn(owner: string, current: Conversation, fallback: string, sharedEntry: boolean): AttentionItem[] {
    const receipt = pendingFor(current, sharedEntry)
    const items = current.rounds.flatMap<AttentionItem>(round => {
      if (round.id === receipt?.roundId) return []
      const state = round.stopRequested ? 'stop' : round.status === 'waiting' ? 'question'
        : round.status === 'interrupted' && !round.reviewed ? 'interrupted' : null
      if (!state) return []
      return [{ conversationId: current.id, roundId: round.id, owner, assistant: round.assistant?.name ?? fallback, prompt: round.prompt, state }]
    })
    if (receipt) {
      const assistant = data.value.bots.find(bot => bot.id === receipt.botId)
      items.unshift({
        conversationId: current.id, roundId: receipt.roundId, owner, assistant: assistant?.name ?? fallback,
        prompt: receipt.prompt, state: 'receipt', localOnly: receipt.localOnly,
      })
    }
    return items
  }

  function attentionFor(sharedEntry: boolean): AttentionItem[] {
    return [
      ...data.value.sessions.flatMap(current => {
        const assistant = data.value.bots.find(item => item.id === current.botId)
        return assistant ? attentionIn(objectLabel(assistant, data.value.bots), current, assistant.name, sharedEntry) : []
      }),
      ...data.value.channels.flatMap(owner => owner.conversations.flatMap(current =>
        attentionIn(objectLabel(owner, data.value.channels), current, '接手助手', sharedEntry),
      )),
    ]
  }

  const attention = computed(() => attentionFor(otherEntry.value))

  function simulateOverviewConversation(event: 'answer' | 'admission' | 'channel-stop') {
    const [frontend, spec] = data.value.bots
    if (event === 'answer') {
      const round = data.value.sessions.find(item => item.id === 'spec-main')?.rounds.find(item => item.id === 'OV-R01')
      if (round?.question?.state !== 'open') return false
      round.question.state = 'answered'
      round.question.answer = '只重试失败行'
      round.status = 'done'
      round.answer = '已收到另一入口的答复，沿用原批次，只重试失败行。'
      round.endedAt = Date.now()
      round.activity.push('已读到另一入口的原问题答复')
      settlePlan(round, true)
      finishTraceStep(round.trace, 'import_wait', 'completed', { summary: '已收到原问题的答复。' })
      finishTrace(round.trace)
      return true
    }
    if (event === 'admission') {
      const current = data.value.sessions.find(item => item.id === 'frontend-main')
      if (otherEntry.value || !current || !frontend || current.pending || current.rounds.some(item => item.id === localAdmissionRound)) return false
      const prompt = '复核员工目录的窄屏布局。'
      const round: Round = {
        id: localAdmissionRound, assistant: { ...frontend }, prompt, engine: frontend.engine, model: frontend.model,
        project: data.value.projects.find(item => item.id === current.projectId) ?? null,
        permission: 'read', status: 'done', file: 'read', time: '14:25',
        activity: ['原请求已受理'], answer: '窄屏可从助手抽屉返回目录会话，草稿依旧可编辑。',
      }
      current.rounds.push(round)
      current.pending = { roundId: round.id, prompt, botId: frontend.id, localOnly: true }
      return true
    }
    const current = data.value.channels.find(item => item.id === 'scrm-team')?.conversations[0]
    if (!current || !spec || current.rounds.some(item => item.id === 'OV-C03')) return false
    const round: Round = {
      id: 'OV-C03', assistant: { ...spec }, prompt: '停止整理重复联系人样本。',
      engine: spec.engine, model: spec.model, project: null,
      permission: 'private', status: 'running', file: 'none', stopRequested: true,
      time: '14:22', answer: '', activity: ['原轮已收到停止请求，停止结果待核对'],
    }
    current.rounds.push(round)
    stopping.add(round.id)
    return true
  }

  function markReviewed(round: Round) {
    if (round.status === 'interrupted' && session.value?.rounds.some(item => item.id === round.id)) round.reviewed = true
  }

  function archiveImpact(kind: ObjectKind, id: string) {
    const related = kind === 'channel'
      ? data.value.channels.filter(item => item.id === id)
      : data.value.channels.filter(item => item.memberIds.includes(id))
    const personal = kind === 'bot' ? data.value.sessions.filter(item => item.botId === id) : []
    const blocking = [
      ...personal.filter(current => current.pending || current.rounds.some(roundIsActive)).map(current => ({ id: current.id, title: current.title })),
      ...related.flatMap(owner => owner.conversations.filter(current =>
        (current.pending && (kind === 'channel' || current.pending.botId === id))
        || current.rounds.some(round => roundIsActive(round) && (kind === 'channel' || round.assistant?.id === id)),
      ).map(current => ({ id: current.id, title: owner.name + ' · ' + current.title }))),
    ]
    const defaults = kind === 'bot' ? related.filter(owner => !owner.archived && owner.defaultBotId === id) : []
    const owned = kind === 'bot' ? personal : related.flatMap(owner => owner.conversations)
    return { related, defaults, blocking, owned, drafts: owned.filter(current => current.draft.trim() || current.reference).length }
  }

  function archiveObject(kind: ObjectKind, id: string) {
    const object = (kind === 'bot' ? data.value.bots : data.value.channels).find(item => item.id === id)
    if (!object || object.archived) return false
    const impact = archiveImpact(kind, id)
    if (impact.blocking.length || impact.defaults.length) return false
    object.archived = true
    for (const current of impact.owned) {
      if (current.grant) revoke(current, '所属对象已归档')
    }
    if (kind === 'bot') {
      for (const owner of impact.related) {
        const current = owner.conversations[0]
        if (!current) continue
        if (current.grant?.botId === id) revoke(current, '接手助手已归档')
        if (current.recipientId === id) {
          current.recipientReviewRequired = true
          if (!current.notice) current.notice = '点名的助手已归档。草稿已保留，请重新选择接手人。'
        }
      }
    }
    return true
  }

  function restoreObject(kind: ObjectKind, id: string) {
    const object = (kind === 'bot' ? data.value.bots : data.value.channels).find(item => item.id === id)
    if (object?.archived) object.archived = false
  }

  function selectSession(id: string) {
    if (bot.value && botSessions.value.some(item => item.id === id)) data.value.lastSession[bot.value.id] = id
  }

  function createSession() {
    if (!bot.value || bot.value.archived) return
    const record = newSession(bot.value, nextId('session-'))
    data.value.sessions.unshift(record)
    selectSession(record.id)
  }

  function saveBot(config: BotConfig, id?: string): string {
    const name = config.name.trim()
    if (!name) return '填写助手名称后再保存。'
    const values = { ...config, name, title: config.title.trim(), instruction: config.instruction.trim() }
    if (id) {
      const target = data.value.bots.find(item => item.id === id)
      if (!target || target.archived) return '该助手不可编辑。'
      for (const channel of data.value.channels) {
        const current = channel.conversations[0]
        if (current?.grant?.botId === id && (current.grant.engine !== values.engine || current.grant.model !== values.model)) {
          revoke(current, '接手助手的运行设置已变化')
        }
      }
      Object.assign(target, values)
    } else {
      const target = { ...values, id: nextId('bot-') }
      data.value.bots.unshift(target)
      pick('bot', target.id)
      createSession()
    }
    return ''
  }

  function submitCreation(kind: ObjectKind): string {
    const creation = data.value.creation
    if (creation.view !== kind || creation.receipt) return '请先核对原保存结果。'
    const previous = { ...data.value.selected }
    const previousHistory = data.value.viewedHistory
    const first = !creation.rehearsed.includes(kind)
    const draft = kind === 'bot' ? creation.bot : creation.channel
    if (!draft.name.trim()) return kind === 'bot' ? '填写助手名称后再保存。' : '填写频道名称后再保存。'
    if (kind === 'channel' && !creation.channel.memberIds.includes(creation.channel.defaultBotId)) return '请选择一位有效成员作为默认助手。'
    if (first && scene.value === 'creation-rejected') {
      creation.rehearsed.push(kind)
      return '本次未保存。草稿已保留，可以重新提交。'
    }
    const error = kind === 'bot' ? saveBot(creation.bot) : saveChannel(creation.channel)
    if (error) return error
    const id = data.value.selected.id
    if (kind === 'bot' && creation.copyId) {
      const source = settingsFor(creation.copyId)
      const folders = Object.fromEntries(Object.entries(source.folders).map(([id, value]) =>
        [id, { mode: value.mode, paths: [...value.paths] }]))
      data.value.assistantSettings[id] = {
        ...defaultAssistantSettings, skills: { ...source.skills }, permission: source.permission, folders,
        foldersPendingReview: Object.keys(folders).filter(id => folders[id]?.mode !== 'project'),
      }
    }
    const receipt = { kind, id }
    if (creation.fromChannel || (first && scene.value === 'creation-receipt')) {
      data.value.selected = previous
      data.value.viewedHistory = previousHistory
    }
    if (first && scene.value === 'creation-receipt') {
      creation.rehearsed.push(kind)
      creation.receipt = receipt
    } else finishCreation(receipt)
    return ''
  }

  function finishCreation(receipt: CreationReceipt) {
    const creation = data.value.creation
    if (receipt.kind === 'bot' && creation.fromChannel) {
      const config = creation.channel
      config.memberIds = [...new Set([...config.memberIds, receipt.id])]
      config.defaultBotId ||= receipt.id
      creation.view = 'channel'
    } else {
      pick(receipt.kind, receipt.id)
      creation.view = null
    }
    if (receipt.kind === 'bot') creation.bot = newBotConfig()
    else creation.channel = newChannelConfig()
    creation.copyId = ''
    creation.fromChannel = false
    creation.receipt = null
  }

  function checkCreationReceipt() {
    const receipt = data.value.creation.receipt
    if (receipt) finishCreation(receipt)
  }

  function settingsFor(assistantId: string): AssistantSettings {
    return data.value.assistantSettings[assistantId] ?? defaultAssistantSettings
  }

  function settingsForRun(selectedProject?: Project, engine?: Engine) {
    const assistant = recipient.value
    const settings = assistant ? settingsFor(assistant.id) : defaultAssistantSettings
    const configured = selectedProject ? settings.folders[selectedProject.id] ?? defaultFolders : undefined
    const cannotEnforce = engine === 'DeepSeek Harness' && configured?.mode === 'selected'
    const folderReview = !!selectedProject && !!settings.foldersPendingReview?.includes(selectedProject.id)
    const folders: FolderSetting | undefined = selectedProject && configured
      ? cannotEnforce || folderReview ? { mode: 'none', paths: [] } : effectiveFolders(configured, selectedProject.id)
      : undefined
    const skills = assistant && engine ? displayedSkills(assistant.profile, settings.skills, engine, selectedProject?.id, folders) : []
    const memories = !channel.value && settings.memoryEnabled ? settings.memories.filter(entry => !entry.candidate) : []
    return { settings, folders, cannotEnforce, folderReview, skills, memories }
  }

  function saveAssistantSettings(assistantId: string, change: AssistantChange): string {
    const assistant = data.value.bots.find(entry => entry.id === assistantId)
    if (!assistant || assistant.archived) return '该助手不可编辑。'
    const current = settingsFor(assistantId)
    if (change.section === 'instructions') {
      assistant.instruction = change.value.trim()
      return ''
    }
    if (change.section === 'memory') {
      data.value.assistantSettings[assistantId] = { ...current, memories: change.value }
      return ''
    }
    if (change.section === 'memory-enabled') {
      data.value.assistantSettings[assistantId] = { ...current, memoryEnabled: change.value }
      return ''
    }
    if (change.section === 'skills') {
      data.value.assistantSettings[assistantId] = { ...current, skills: { ...change.value } }
      return ''
    }
    const next = change.section === 'permission'
      ? { ...current, permission: change.value }
      : {
        ...current,
        folders: { ...current.folders, [change.projectId]: { ...change.value, paths: [...change.value.paths] } },
        foldersPendingReview: current.foldersPendingReview?.filter(id => id !== change.projectId),
      }
    const reason = change.section === 'permission' ? '助手的权限上限已变化' : '允许的文件夹已变化'
    const impacted = conversations(data.value).filter(item => {
      if (!item.projectId) return false
      if (change.section === 'permission') return current.permission !== change.value
      if (item.projectId !== change.projectId) return false
      const before = effectiveFolders(current.folders[item.projectId] ?? defaultFolders, item.projectId)
      const after = effectiveFolders(change.value, item.projectId)
      return current.foldersPendingReview?.includes(item.projectId) || JSON.stringify(before) !== JSON.stringify(after)
    })
    const working = impacted.find(item => item.pending?.botId === assistantId
      || item.rounds.some(round => round.assistant?.id === assistantId && roundIsActive(round)))
    if (working) return '「' + working.title + '」还有轮次待核对或执行中。原范围仍有效，请等待结果或先停止该轮。'
    data.value.assistantSettings[assistantId] = next
    for (const item of impacted) {
      if (item.grant?.botId === assistantId) revoke(item, reason)
    }
    return ''
  }

  function saveChannel(config: ChannelConfig, id?: string): string {
    const name = config.name.trim()
    if (!name) return '填写频道名称后再保存。'
    const target = data.value.channels.find(item => item.id === id)
    if (id && (!target || target.archived)) return '该频道不可编辑。'
    const ids = [...new Set(config.memberIds)]
    if (!ids.length) return '至少选择一位频道成员。'
    if (ids.some(member => !data.value.bots.some(item => item.id === member && (!item.archived || target?.memberIds.includes(item.id))))) {
      return '有成员已不可加入，请核对原选择。'
    }
    if (!ids.includes(config.defaultBotId) || !data.value.bots.some(item => item.id === config.defaultBotId && !item.archived)) {
      return '请选择一位在用成员作为默认助手。'
    }
    const values: ChannelConfig = {
      name, title: config.title.trim(), instruction: config.instruction.trim(), memberIds: ids, defaultBotId: config.defaultBotId,
      purpose: config.purpose?.trim(), expectedDelivery: config.expectedDelivery?.trim(),
      duties: Object.fromEntries(ids.map(member => [member, config.duties?.[member]?.trim() ?? ''])),
    }
    if (target) {
      const current = target.conversations[0]!
      const workingId = current.pending?.botId ?? current.rounds.find(roundIsActive)?.assistant?.id
      if (workingId && !ids.includes(workingId)) {
        const name = data.value.bots.find(item => item.id === workingId)?.name || '该成员'
        return name + ' 的本轮结果待确认。等待结果或停止后再移出。'
      }
      const before = current.recipientId || target.defaultBotId
      const after = current.recipientId || values.defaultBotId
      const removedRecipient = !ids.includes(after)
      if (removedRecipient) current.recipientReviewRequired = true
      if (current.grant && (before !== after || removedRecipient)) revoke(current, '接手助手或成员资格已变化')
      else if (removedRecipient) current.notice = '已点名的助手已移出频道，请重新选择接手人。'
      else if (current.recipientReviewRequired) current.notice = '原点名已失效，请重新选择接手人。'
      Object.assign(target, values)
    } else {
      const target = { ...values, id: nextId('channel-'), conversations: [newChannelConversation(nextId('conversation-'), 1)] }
      data.value.channels.unshift(target)
      pick('channel', target.id)
    }
    return ''
  }

  function readHistory(id: string) {
    if (channel.value?.conversations.some(item => item.id === id && item.archived)) data.value.viewedHistory = id
  }

  function startNewDialogue() {
    const target = channel.value
    const current = target?.conversations[0]
    if (!target || target.archived || !current || current.pending || current.rounds.some(roundIsActive)) return false
    if (current.grant) revoke(current, '已开始新对话')
    current.archived = true
    target.conversations.unshift(newChannelConversation(nextId('conversation-'), target.conversations.length + 1))
    data.value.viewedHistory = ''
    return true
  }

  function selectRecipient(id: string) {
    const current = channelConversation.value
    if (!current || readOnly.value || pendingFor(current) || (id && !members.value.some(item => item.id === id && !item.archived))) return
    const last = requestedMemberId.value
    current.recipientId = id
    current.recipientReviewRequired = false
    if (current.grant && last !== requestedMemberId.value) revoke(current, '接手助手已变化')
    else if (!current.grant) current.notice = ''
  }

  function appendDraft(text: string) {
    const current = session.value
    if (!current || readOnly.value || pending.value || !text.trim()) return
    if (current.draft.includes(text)) return
    current.draft = [current.draft.trimEnd(), text].filter(Boolean).join('\n\n')
  }

  function referenceRound(round: Round, content: 'message' | 'result', followUp = false) {
    const current = session.value
    if (!current || readOnly.value || pending.value || !current.rounds.includes(round)
      || (content === 'result' && roundIsActive(round))) return
    current.reference = {
      conversationId: current.id, roundId: round.id, kind: content, excerpt: (content === 'message' ? round.prompt : round.answer).slice(0, 200),
    }
    if (!followUp) return
    if (current.grant) revoke(current, '继续处理需要重新核对本轮授权')
    const remaining = round.delivery?.filter(item => item.state !== '已交付')
    const request = remaining?.length ? remaining.map(item => item.title).join('、') : round.prompt
    appendDraft(round.permission === 'edit' && round.project
      ? '先以只读方式核对原轮已写入和仍待确认的影响，再整理剩余工作。\n' + request
      : '继续核对原轮事项。\n' + request)
  }

  function saveFolder(name: string, id?: string): string {
    const trimmed = name.trim()
    if (!trimmed) return '填写文件夹名称后再保存。'
    if (trimmed === '未分组' || data.value.folders.some(folder => folder.id !== id && folder.name.toLowerCase() === trimmed.toLowerCase())) {
      return '已有同名分组，请更换文件夹名称。'
    }
    const target = data.value.folders.find(folder => folder.id === id)
    if (target) target.name = trimmed
    else if (!id) data.value.folders.push({ id: nextId('folder-'), name: trimmed, collapsed: false })
    return ''
  }

  function moveEntry(id: string, folderId: string) {
    const folder = data.value.folders.find(item => item.id === folderId)
    if (folder) {
      data.value.assignments[id] = folder.id
      folder.collapsed = false
    } else if (!folderId) delete data.value.assignments[id]
  }

  function removeFolder(id: string) {
    data.value.folders = data.value.folders.filter(folder => folder.id !== id)
    for (const [entry, folder] of Object.entries(data.value.assignments)) {
      if (folder === id) delete data.value.assignments[entry]
    }
  }

  function applyScope(scope: { projectId: string; engine: Engine; model: ModelChoice }) {
    const current = session.value
    if (!current || activeRun.value || pending.value || readOnly.value) return
    if (!current.rounds.length) {
      current.projectId = scope.projectId
      if (personalSession.value) {
        personalSession.value.engine = scope.engine
        personalSession.value.model = scope.model
      }
    }
    current.checked = projectVersion(project.value)
    if (current.grant && !grantMatches(current.grant)) revoke(current, '工程或运行选择已变化')
    else if (!channelConversation.value?.recipientReviewRequired) current.notice = ''
  }

  function grantBasis(): Grant | null {
    const selectedProject = project.value
    const current = session.value
    const actual = runtime.value
    if (!selectedProject || !current || !recipient.value || !actual) return null
    return {
      conversationId: current.id, botId: recipient.value.id,
      projectId: selectedProject.id, root: selectedProject.root, branch: selectedProject.branch, revision: selectedProject.revision,
      engine: actual.engine, model: actual.model,
      ...(scope.value.folders?.mode === 'selected' ? { foldersKey: scope.value.folders.paths.join('|') } : {}),
    }
  }

  function grantMatches(grant: Grant) {
    const basis = grantBasis()
    return !!basis && basis.foldersKey === grant.foldersKey
      && (Object.keys(basis) as (keyof Grant)[]).every(key => basis[key] === grant[key])
  }

  function revoke(current: Conversation, reason: string) {
    current.grant = null
    current.notice = '编辑授权未生效。' + reason + '，请重新核对。'
  }

  function acceptGrant(grant: Grant) {
    const current = session.value
    if (!current || !canGrant.value || !grantMatches(grant)) return
    current.grant = grant
    current.notice = ''
  }

  function send() {
    const current = session.value
    const assistant = recipient.value
    const actual = runtime.value
    if (!canSend.value || !current || !assistant || !actual) return
    const prompt = current.draft.trim()
    if (scene.value === 'changed' && !data.value.simulatedFailureUsed && project.value && current.grant) {
      data.value.simulatedFailureUsed = true
      project.value.branch = 'review/staff-directory'
      project.value.revision = '8fa2c40'
    }
    if (current.grant && (!grantMatches(current.grant) || scope.value.settings.permission === 'read' || scope.value.folders?.mode === 'none')) {
      revoke(current, '工程检出或接手人已变化')
      return
    }
    if (projectVersion(project.value) !== current.checked) {
      current.notice = '工程检出已变化，请在运行设置重新核对。'
      return
    }
    const scenario = scene.value
    const lost = !data.value.simulatedFailureUsed && (scenario === 'accepted' || scenario === 'unaccepted')
    if (lost) data.value.simulatedFailureUsed = true

    current.notice = ''
    if (lost && scenario === 'unaccepted') {
      current.pending = { prompt, botId: assistant.id }
      current.grant = null
      return
    }

    const needsAnswer = (scenario === 'task' || scenario === 'task-retry' || scenario === 'trace' || scenario === 'lifecycle' || scenario === 'lifecycle-empty')
      && /联系人.*导入|重试范围/.test(prompt)
    const deliveryDraft = prompt.split(/^交付要求\n/m)[1]
    const delivery = deliveryDraft?.split('\n').map(title => title.trim()).filter(Boolean)
    const round: Round = {
      id: nextId('R-'), prompt, engine: actual.engine, model: actual.model,
      assistant: { id: assistant.id, name: assistant.name, profile: assistant.profile, label: objectLabel(assistant, data.value.bots) },
      project: project.value ? { ...project.value } : null,
      permission: permission.value, status: 'running',
      activity: ['已受理本轮任务', channel.value && permission.value === 'private' ? '频道独立范围' : permissionLabel[permission.value]],
      answer: '', file: 'none',
      plan: taskPlan(needsAnswer),
      trace: { startedAt: Date.now(), steps: [] },
      reference: current.reference ? { ...current.reference } : undefined,
      delivery: delivery?.map(title => ({ title, state: '待核对' })),
      configuration: {
        instruction: channel.value && assistant.instruction ? '助手指令已配置' : assistant.instruction,
        profileInstruction: profiles[assistant.profile].instruction,
        channelInstruction: channel.value?.instruction,
        channelDuty: channel.value?.duties?.[assistant.id],
        skills: scope.value.skills.filter(item => item.enabled && !item.reason).map(item => item.name + ' · ' + item.version),
        memoryIds: /交付|结论|汇报/.test(prompt) ? scope.value.memories.map(item => item.id) : [],
        folders: scope.value.folders,
        permissionLimit: scope.value.settings.permission,
      },
    }
    startTraceStep(round.trace, { id: 'scope', kind: 'model', title: '理解任务与运行范围' })
    if (channel.value) {
      const replies = visibleRounds.value.filter(item => item.answer)
      round.channelContext = {
        name: objectLabel(channel.value, data.value.channels),
        messageCount: visibleRounds.value.length + replies.length,
        lastReply: replies.at(-1)?.answer || '',
      }
      round.activity.push('按频道指令派发给 ' + assistant.name)
    }
    current.grant = null
    current.rounds.push(round)
    if (lost) current.pending = { roundId: round.id, prompt, botId: assistant.id }
    else {
      current.draft = ''
      current.reference = undefined
      if (channelConversation.value) channelConversation.value.recipientId = ''
    }
    if (current.title === '新会话') current.title = prompt.slice(0, 23)
    if (scenario === 'offline') current.disconnected = true
    schedule(current.id, round.id, 600, (owner, target) => {
      if (target.status !== 'running') return
      finishTraceStep(target.trace, 'scope', 'completed')
      startTraceStep(target.trace, {
        id: 'work', kind: needsAnswer || target.project ? 'tool' : 'model',
        title: needsAnswer ? '核对联系人导入规则' : target.project ? '访问所选工程' : '整理答复',
      })
      schedule(owner.id, target.id, 650, (record, currentRound) => {
        if (currentRound.status !== 'running') return
        if (needsAnswer && currentRound.plan?.[0] && currentRound.plan[1]) {
          currentRound.plan[0].status = 'done'
          currentRound.plan[1].status = 'waiting'
          currentRound.status = 'waiting'
          currentRound.question = createImportQuestion(scenario)
          currentRound.activity.push('等待确认重试范围')
          finishTraceStep(currentRound.trace, 'work', 'completed')
          startTraceStep(currentRound.trace, {
            id: 'import_wait', kind: 'wait', title: '等待确认重试范围', questionId: currentRound.question.id,
          })
          return
        }
        if (scenario === 'restart') {
          currentRound.status = 'interrupted'
          currentRound.endedAt = Date.now()
          settlePlan(currentRound, false)
          finishTrace(currentRound.trace, 'unknown')
          currentRound.activity.push('工作台服务已重启 · 本轮中断')
          currentRound.answer = '已保存本轮任务和启动记录。原生会话环境无法核对，可以开始新会话。'
          record.unavailable = true
          return
        }
        finishRecordedRun(currentRound, scenario)
        recordWorkOutcome(currentRound)
      })
    })
    return round.id
  }

  function schedule(conversationId: string, roundId: string, delay: number, advance: (owner: Conversation, round: Round) => void) {
    clearTimeout(timers.get(roundId))
    timers.set(roundId, setTimeout(() => {
      timers.delete(roundId)
      const owner = conversations(data.value).find(item => item.id === conversationId)
      const target = owner?.rounds.find(item => item.id === roundId)
      if (owner && target) advance(owner, target)
    }, delay))
  }

  function finishRecordedRun(round: Round, scenario: Scene) {
    finishRound(round, scenario)
    const completed = round.status === 'done' && !['denied', 'outside', 'unattributed'].includes(round.file)
    if (round.plan?.[0] && round.file !== 'none') round.plan[0].status = 'done'
    settlePlan(round, completed)
    return { completed, failed: round.status === 'failed' }
  }

  function recordWorkOutcome(round: Round) {
    const error = round.file === 'outside' ? '请求超出本轮工程访问范围。'
      : round.file === 'denied' || round.file === 'unattributed' ? '本轮工程仅允许读取，写入已拒绝。' : ''
    const summary = round.file === 'written' && round.project ? '已确认写入 ' + (round.filePath ?? round.project.example) + '。' : undefined
    finishTraceStep(round.trace, 'work', error ? 'failed' : 'completed', error ? { error } : { summary })
    if (round.status === 'failed' && round.file === 'written') {
      const at = Date.now()
      startTraceStep(round.trace, { id: 'write_check', kind: 'tool', title: '记录写入后的核对结果' }, at)
      finishTraceStep(round.trace, 'write_check', 'failed', { error: '后续核对失败，原写入记录仍可查看。' }, at)
    }
    finishTrace(round.trace)
  }

  function openQuestion(conversationId: string, roundId: string, questionId: string) {
    const owner = session.value
    const round = activeRun.value
    const question = round?.question
    if (!owner || owner.id !== conversationId || readOnly.value || pending.value || owner.disconnected
      || !round || round.status !== 'waiting' || round.id !== roundId || stopping.has(round.id)
      || !question || question.id !== questionId || question.state !== 'open') return
    return { owner, round, question }
  }

  function chooseAnswer(conversationId: string, roundId: string, questionId: string, choice: string) {
    const target = openQuestion(conversationId, roundId, questionId)
    if (!target || (choice !== 'custom' && !target.question.options.some(item => item.id === choice))) return false
    target.question.selection = choice
    target.question.feedback = ''
    return true
  }

  function draftAnswer(conversationId: string, roundId: string, questionId: string, draft: string) {
    const target = openQuestion(conversationId, roundId, questionId)
    if (!target || target.question.selection !== 'custom') return
    target.question.draft = draft.slice(0, 600)
    target.question.feedback = ''
  }

  function submitAnswer(conversationId: string, roundId: string, questionId: string, choice: string, draft: string) {
    const target = openQuestion(conversationId, roundId, questionId)
    if (!target) return
    const { question } = target
    if (choice !== question.selection || (choice === 'custom' && draft !== question.draft)) return
    const answer = choice === 'custom' ? draft.trim() : question.options.find(item => item.id === choice)?.label
    if (!answer) {
      question.feedback = '请选择一个选项或填写答复。'
      return
    }
    question.state = 'saving'
    question.feedback = ''
    schedule(conversationId, roundId, 650, (_owner, round) => {
      const current = round.question
      if (round.status !== 'waiting' || current?.id !== questionId || current.state !== 'saving' || stopping.has(round.id)) return
      if (current.failOnce) {
        current.failOnce = false
        current.state = 'open'
        current.feedback = '答复未受理。已保留填写，可重新提交。'
        return
      }
      current.state = 'answered'
      current.answer = answer
      round.activity.push('已确认用户对重试范围的答复')
      finishTraceStep(round.trace, 'import_wait', 'completed', { summary: '已在原问题卡收到答复。' })
      const liveProject = data.value.projects.find(item => item.id === round.project?.id)
      if (round.permission === 'edit' && projectVersion(liveProject) !== projectVersion(round.project ?? undefined)) {
        round.status = 'interrupted'
        round.endedAt = Date.now()
        round.answer = '答复已保存。原检出已变化，编辑已停止。请核对工程并明确授权后另行发送。'
        settlePlan(round, false)
        finishTrace(round.trace)
        return
      }
      round.status = 'running'
      if (round.plan?.[1]) round.plan[1].status = 'done'
      if (round.plan?.[2]) round.plan[2].status = 'running'
      startTraceStep(round.trace, { id: 'resume', kind: 'model', title: '按原答复整理方案与验收' })
      schedule(conversationId, roundId, 1450, (_record, next) => {
        if (next.status !== 'running') return
        const result = finishRecordedRun(next, scene.value)
        if (result.completed) {
          next.answer = choice === 'failed_only'
            ? '只重试失败行，沿用原批次。已导入或重复的联系人保留原记录，结果页继续展示失败明细。'
            : choice === 'whole_batch'
              ? '重新校验整个文件，已成功的联系人沿用原记录并防重。结果页按成功、重复和失败分别展示。'
              : '按已确认的重试范围整理验收：' + answer + '。同时保留已成功记录，单独列出失败明细供核对。'
          next.activity.push('已整理重试结论和验收示例')
          for (const item of next.delivery ?? []) {
            if (item.title.includes('重试范围')) {
              item.state = '已交付'
              item.evidence = '按本轮答复明确了重试范围'
            } else if (item.title.includes('验证')) {
              item.state = '尚未执行'
              item.evidence = '本轮已整理方案，验证未开始'
            }
          }
        }
        finishTraceStep(next.trace, 'resume', result.failed ? 'failed' : 'completed')
        finishTrace(next.trace)
      })
    })
  }

  function checkReceipt() {
    const current = session.value
    const receipt = pending.value
    if (!current || !receipt) return
    if (receipt.roundId) {
      current.notice = '已找到原轮次 ' + receipt.roundId
      if (current.draft.trim() === receipt.prompt) {
        current.draft = ''
        current.reference = undefined
        if (channelConversation.value) channelConversation.value.recipientId = ''
      }
    } else current.notice = '已核对，原请求未受理。草稿已保留，可以重新发送。'
    current.pending = null
  }

  function finishStop(round: Round) {
    clearTimeout(timers.get(round.id))
    timers.delete(round.id)
    stopping.delete(round.id)
    round.stopRequested = false
    round.status = 'stopped'
    round.endedAt = Date.now()
    settlePlan(round, false)
    if (round.question && round.question.state !== 'answered') round.question.state = 'closed'
    finishTraceStep(round.trace, 'stop_request', 'completed', { summary: '已收到原轮停止结果。' })
    finishTrace(round.trace, 'stopped')
    round.activity.push('原作业已确认停止')
    round.answer = round.file === 'written'
      ? '本轮已停止。停止前已记录的写入可从结论下方展开核对。'
      : '本轮已停止。你可以继续查看任务和已记录的执行活动。'
  }

  function checkStopReceipt() {
    const round = activeRun.value
    if (round?.stopRequested) finishStop(round)
  }

  function stop() {
    const round = activeRun.value
    if (!round || pending.value || stopping.has(round.id)) return
    clearTimeout(timers.get(round.id))
    if (channel.value) {
      stopping.add(round.id)
      round.stopRequested = true
      round.activity.push('已请求停止 · 结果待核对')
      startTraceStep(round.trace, { id: 'stop_request', kind: 'wait', title: '等待确认停止结果' })
      timers.set(round.id, setTimeout(() => finishStop(round), 2000))
    } else finishStop(round)
  }

  return {
    scene, data, bot, channel, members, botSessions, channelConversation, session, recipient, runtime,
    project, pending, activeRun, visibleRounds, ready, checkingRuntime, unavailableIds, permission, permissionText, canGrant, canSend, stopping, readOnly, objectArchived,
    settingsFor, settingsForRun, saveAssistantSettings, reset, switchScene, pick, selectSession, createSession, saveBot, saveChannel, readHistory, startNewDialogue, selectRecipient,
    saveFolder, moveEntry, removeFolder, applyScope, grantBasis, acceptGrant, send, chooseAnswer, draftAnswer, submitAnswer, checkReceipt, stop,
    otherEntry, pendingFor, attention, attentionFor, openConversation, simulateOverviewConversation, markReviewed, archiveImpact, archiveObject, restoreObject, submitCreation, checkCreationReceipt,
    referenceRound, referenceOK, appendDraft, recheckRuntime, checkStopReceipt,
  }
}

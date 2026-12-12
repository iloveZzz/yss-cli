import { computed, reactive, ref } from 'vue'
import { agents, group, stateText, type Task } from './model'
import { archived, dismissed, tasks } from './offline'
import type {
  Assistant,
  BotAvatarChoice,
  BotCatalog,
  BotOverviewItem,
  BotOverviewTarget,
  ConversationSummary,
  Channel,
} from '@/services/workbench-bots'

const avatars: BotAvatarChoice[] = [
  { shape: 'glasses', color: 'indigo' },
  { shape: 'updo', color: 'plum' },
  { shape: 'crop', color: 'teal' },
]
export const assistants = reactive<Assistant[]>(
  avatars.map((avatar, i) => ({
    id: 'bot-' + i,
    version: 1,
    archived: false,
    folderId: 'team',
    settings: {
      name: agents[i].name,
      title: ['接口开发与回归测试', '页面与交互检查', '运行追踪与异常定位'][i],
      profile: i === 0 ? 'backend' : i === 1 ? 'frontend' : 'maintain',
      instruction: agents[i].role,
      avatar,
      runtime: {
        host: i === 1 ? 'dsh' : 'pi',
        model: { provider: i === 1 ? 'deepseek' : 'openai', id: i === 1 ? 'deepseek-chat' : 'gpt-5.4' },
      },
    },
  })),
)
export const members = [assistants[0], assistants[2]]
export const channel = reactive<Channel>({
  id: 'bot-3',
  archived: false,
  currentId: 'bill',
  folderId: null,
  settings: {
    name: agents[3].name,
    title: '后端研发、运行分析',
    memberIds: members.map((m) => m.id),
    defaultAssistantId: members[0].id,
    purpose: '核对订单与对账文件',
    expectedDelivery: '',
    instruction: '',
    memberDuties: {},
  },
})
export const owners = [...assistants, channel]
export const bots = computed(() =>
  assistants.map(({ id, settings: { name, title, profile, avatar } }) => ({
    id,
    name,
    title,
    profile,
    avatar,
  })),
)
export const assistantMap = computed(() => new Map(assistants.map((a) => [a.id, a])))
export const folders = ref([{ id: 'team', name: '研发助手', collapsed: false }])
export const projects = computed(() =>
  [...new Set(tasks.value.map((t) => t.project))].map((name) => ({ id: name, name, rootPath: '' })),
)
function stamp(time: string) {
  const date = new Date()
  if (time === '昨天') {
    date.setDate(date.getDate() - 1)
    date.setHours(16, 22)
  } else {
    const [h, m] = time.split(':').map(Number)
    date.setHours(h, m)
  }
  return date.toISOString()
}
export const pinned = ref<string[]>([])
export const hidden = ref<string[]>([])
export const sessions = computed<ConversationSummary[]>(() =>
  tasks.value.map((t) => ({
    id: t.id,
    ownerId: owners[t.agent].id,
    title: t.title,
    version: 1,
    createdAt: stamp(t.time),
    archived: hidden.value.includes(t.id),
    pinned: pinned.value.includes(t.id),
  })),
)
export const source = computed<BotCatalog>(() => ({
  catalog: { assistants, channels: [channel], folders: folders.value, version: 1 },
  conversations: sessions.value,
  projects: projects.value,
}))
function row(t: Task): BotOverviewItem {
  const g = group(t)
  const bot = assistants[t.author]
  const section = (['attention', 'running', 'recent'] as const)[g]
  const target: BotOverviewTarget = t.delivery
    ? {
        kind: 'engineering',
        deliveryId: t.id,
        specId: t.project,
        frozenId: null,
        mandateId: null,
        queueItemId: null,
        requestId: null,
        view: 'task',
      }
    : {
        kind: 'conversation',
        conversationId: t.id,
        roundId: t.id,
        jobId: t.id,
        requestId: null,
        state: t.phase,
      }
  const impact =
    t.phase === 'review'
      ? (
          {
            write: '仅申请本轮写入，涉及库存逻辑和并发测试。',
            window: '仅将结算单的打印预览置前一次，核对末页布局。',
            question: '12 笔订单没有折扣记录。导出时这一列如何显示？',
          } as Record<string, string>
        )[t.type]
      : null
  const action =
    t.phase === 'unknown'
      ? '核对回执'
      : t.phase === 'handoff'
        ? '查看接管'
        : t.phase === 'review'
          ? t.type === 'question'
            ? '去答复'
            : t.type === 'write'
              ? '核对写入'
              : '核对范围'
          : t.delivery
            ? '查看任务'
            : g === 2
              ? '查看结果'
              : '查看话题'
  return {
    id: t.id,
    section,
    target,
    kind: t.delivery ? 'engineering' : t.agent === 3 ? 'channel' : 'conversation',
    stateCode: t.phase,
    stateLabel: stateText(t),
    tone: g === 0 ? 'attention' : g === 1 ? 'running' : t.stopped ? 'neutral' : 'success',
    title: t.title,
    description: impact || (t.request ? '已提交，正在核对原请求。' : t.summary),
    context: t.receipt
      ? [t.receipt.actor, t.receipt.decision, t.receipt.clash].filter(Boolean).join(' · ')
      : null,
    botId: bot.id,
    botName: bot.settings.name,
    botProfile: bot.settings.profile,
    ownerId: owners[t.agent].id,
    ownerName: t.agent === 3 ? channel.settings.name : null,
    projectId: t.project,
    projectName: t.project,
    host: agents[t.author].engine,
    updatedAt: stamp(t.time),
    sortTime: stamp(t.time),
    actionLabel: action,
    triage: null,
    unconsumedQueuedCount: t.queue.length,
  }
}
const all = computed(() =>
  tasks.value.filter((t) => t.phase !== 'draft' && !dismissed.value.includes(t.id)).map(row),
)
export const items = computed(() => all.value.filter((i) => !archived.value.includes(i.id)))
export const past = computed(() => all.value.filter((i) => archived.value.includes(i.id)))
export const attention = computed(() => items.value.filter((i) => i.section === 'attention'))

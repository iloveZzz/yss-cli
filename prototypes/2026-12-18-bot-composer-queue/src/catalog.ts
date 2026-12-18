import { computed, ref } from 'vue'
import type { Assistant, BotCatalog, ConversationSummary } from '@/services/workbench-bots'
import type { BotAvatarChoice } from '@yss/protocol/bot-avatar'
import { lab, people, room } from './model'

const faces: BotAvatarChoice[] = [
  { shape: 'crop', color: 'marine' },
  { shape: 'glasses', color: 'plum' },
  { shape: 'updo', color: 'moss' },
  { shape: 'crop', color: 'teal' },
]
export const channelName = '订单研发组'
export const members = people.map((p, i) => ({
  id: String(i + 1),
  folderId: 'order',
  archived: false,
  settings: { name: p.name, title: p.title, avatar: faces[i] },
})) as Assistant[]
export const roster = members.map(({ id, settings }, i) => ({
  id,
  name: settings.name,
  avatar: settings.avatar,
  duty: people[i].hint,
  project: 'cacc',
  permission: '权限待核对',
  answers: i === 0,
  coordinator: i === 3,
  unavailable: false,
  issue: '',
}))
const collapsed = ref(false)
export const toggleFolder = () => {
  collapsed.value = !collapsed.value
}
export const sessions = computed(
  () =>
    lab.value.rooms.map((r, i) => ({
      version: 1,
      id: String(i),
      ownerId: String(i),
      title: r.title,
      archived: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })) as ConversationSummary[],
)
export const active = computed(() => sessions.value[lab.value.active])
export const source = computed(
  () =>
    ({
      catalog: {
        folders: [{ id: 'order', name: channelName, collapsed: collapsed.value }],
        assistants: members,
        channels: [
          {
            id: '0',
            currentId: '0',
            folderId: 'order',
            archived: false,
            settings: {
              name: channelName,
              title: '订单中心 · 研发协作',
              memberIds: members.map((m) => m.id),
            },
          },
        ],
      },
      conversations: sessions.value,
      replies: lab.value.rooms.map((r, i) => ({
        conversationId: String(i),
        eventId: 1,
        preview: r.log.at(-1)?.text || (i ? people[i - 1].hint : '正在核对分页查询与索引。'),
        at: new Date(new Date().setHours(14, 21 - i * 3, 0)).toISOString(),
      })),
    }) as unknown as BotCatalog,
)
export const activity = computed(
  () =>
    new Map(
      room.value.state === 'idle'
        ? []
        : [
            [
              String(room.value.who + 1),
              {
                id: 'order',
                phase: room.value.state === 'waiting' ? ('waiting' as const) : ('running' as const),
              },
            ],
          ],
    ),
)

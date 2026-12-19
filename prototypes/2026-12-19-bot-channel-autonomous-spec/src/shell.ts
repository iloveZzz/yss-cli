import { computed, ref, reactive, watch } from 'vue'
import type { Assistant, ConversationSummary, BotCatalog } from '@/services/workbench-bots'
import type { BotAvatarChoice } from '@yss/protocol/bot-avatar'
import { people, states } from './catalog'
import type { Workspace } from './workspace'
export const prefs = reactive({ dark: true })
// Match the four existing silhouettes and colours in the supplied channel.
export const faces: BotAvatarChoice[] = [
  { shape: 'updo', color: 'teal' },
  { shape: 'stand-collar', color: 'gold' },
  { shape: 'stand-collar', color: 'marine' },
  { shape: 'glasses', color: 'moss' },
  { shape: 'shoulder-length', color: 'moss' },
]
export const members = people.map((p, i) => ({
  id: 'bot' + i,
  folderId: 'hello',
  archived: false,
  currentId: 'bot' + i,
  settings: {
    name: p.name,
    title: ['需求与规格', '服务与接口', '页面与交互', '联调与复验', '交付跟进'][i],
    avatar: faces[i],
  },
})) as unknown as Assistant[]
export function useShell(w: Workspace) {
  const { s, room, dm, work } = w
  const folded = ref(false),
    nav = ref(window.innerWidth >= 960)
  const owner = computed(() => (dm.value ? 'bot' + s.person : 'c' + s.room))
  const team = computed(() => room.value.team.map((i) => members[i]))
  const visible = computed(() => members.filter((_, i) => i !== 4 || s.rooms.some((r) => r.team.includes(i))))
  const sessions = computed(() => {
    const ids = [...visible.value.map((m) => m.id), ...s.rooms.map((_, i) => 'c' + i)]
    return ids.map((id) => {
      const i = Number(id.replace(/\D/g, '')),
        single = id.startsWith('bot')
      return {
        id,
        ownerId: id,
        title: single
          ? ['规格核对', '接口契约', '页面交互', '联调与复验', '交付跟进'][i]
          : s.rooms[i].project
            ? ((i === s.room && !dm.value ? work.value?.title : null) ??
              s.current.find((a) => a.room === i)?.title ??
              '频道消息')
            : '材料讨论',
        version: 1,
        archived: false,
        createdAt: '2026-12-19T02:24:00Z',
        updatedAt: '2026-12-19T02:24:00Z',
      }
    }) as ConversationSummary[]
  })
  const active = computed(() => sessions.value.find((a) => a.id === owner.value)!)
  const seen = reactive<Record<string, number>>({})
  const notices = reactive<Record<string, number>>({})
  // Only a newly reportable result in another conversation should light a dot.
  watch(
    () => s.current.map((t) => ({ id: t.id, room: t.room, status: t.status, quiet: t.quiet, from: t.from })),
    (next, prev) => {
      for (const t of next) {
        if (!prev.some((old) => old.id === t.id && old.status !== t.status)) continue
        if ((t.status !== 'done' || t.quiet) && !['decision', 'lost', 'missing'].includes(t.status)) continue
        for (const id of ['c' + t.room, ...(t.from >= 0 ? ['bot' + t.from] : [])]) {
          if (id !== owner.value) notices[id] = (notices[id] ?? 0) + 1
        }
      }
    },
  )
  watch(owner, (id) => {
    seen[id] = notices[id] ?? 0
  })
  const source = computed(
    () =>
      ({
        catalog: {
          folders: [{ id: 'hello', name: 'hello', collapsed: folded.value }],
          assistants: visible.value,
          channels: s.rooms.map((r, i) => ({
            id: 'c' + i,
            currentId: 'c' + i,
            folderId: 'hello',
            archived: false,
            settings: { name: r.title, title: '研发协作', memberIds: r.team.map((n) => 'bot' + n) },
          })),
        },
        conversations: sessions.value,
        replies: sessions.value.map((item, i) => {
          const id = item.ownerId,
            n = Number(id.replace(/\D/g, ''))
          const t = s.current.find((a) => (id.startsWith('c') ? a.room === n : a.from === n))
          return {
            conversationId: id,
            eventId: notices[id] ?? 0,
            preview: t
              ? t.title + ' · ' + states[t.status]
              : id.startsWith('c')
                ? '从新消息开始'
                : people[n].about,
            at: new Date(new Date().setHours(10, 26 - i, 0)).toISOString(),
          }
        }),
      }) as unknown as BotCatalog,
  )
  const activity = computed(
    () =>
      new Map(
        s.current
          .filter((t) => t.status === 'run')
          .map((t) => [
            'bot' + (t.stage >= 4 ? 3 : t.stage >= 1 ? 2 : 0),
            { id: String(t.id), phase: 'running' as const },
          ]),
      ),
  )
  const recent = ref<string[]>([owner.value]),
    pos = ref(0)
  function visit(id: string, record = true) {
    if (record && id !== owner.value) {
      recent.value.splice(pos.value + 1, Infinity, id)
      pos.value++
    }
    const i = Number(id.replace(/\D/g, ''))
    if (id.startsWith('c')) w.channelView(i)
    else w.direct(i)
    if (innerWidth < 960) nav.value = false
  }
  function step(n: number) {
    if (recent.value[pos.value + n]) {
      pos.value += n
      visit(recent.value[pos.value], false)
    }
  }
  return { owner, active, seen, source, team, folded, activity, nav, visit, recent, pos, step }
}

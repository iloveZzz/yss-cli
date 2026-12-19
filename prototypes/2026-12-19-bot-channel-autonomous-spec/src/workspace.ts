import { reactive, computed, onUnmounted, provide, inject, type InjectionKey } from 'vue'
import {
  channel,
  people,
  specName,
  initialAsk,
  closed,
  canResume,
  states,
  explain,
  membersMissing,
  type Channel,
  type Work,
  type State,
  type Line,
} from './catalog'
export type View =
  | 'mention'
  | 'settings'
  | 'new'
  | 'evidence'
  | 'activity'
  | 'grant'
  | 'assistant'
  | 'runtime'
  | 'handoff'
  | 'work'
  | 'allWork'
  | 'attention'
  | 'skills'
  | 'spec'
  | 'stop'
  | 'revoke'
  | 'service'
  | 'subscription'
  | 'revision'
  | 'menu'
  | 'about'
  | 'review'
  | 'history'
  | 'scope'
function createWorkspace(scene: string) {
  let seq = 0
  const s = reactive({
    scene,
    rooms: [channel()],
    room: 0,
    person: scene === 'handoff' ? 0 : scene === 'bot' ? 2 : -1,
    discussion: {} as Record<number, boolean>,
    replies: {} as Record<number, { text: string; remaining: number }>,
    selected: 0,
    links: {} as Record<number, number>,
    current: [] as Work[],
    panel: '' as View | '',
    panelTask: 0,
    edit: null as Channel | null,
    drafts: {} as Record<string, string>,
    lines: {} as Record<string, Line[]>,
    follow: false,
    change: false,
    chosenNew: false,
    suspended: false,
    ambig: false,
    candidates: [] as number[],
    minimized: false,
    focusKey: 0,
    transferRoom: 0,
    transferAt: {} as Record<number, number>,
    revisionLater: false,
    composing: false,
    mentions: {} as Record<string, number>,
    savedDrafts: {} as Record<number, Channel>,
    returnSettings: false,
    pending: {} as Record<number, string>,
  })
  const room = computed(() => s.rooms[s.room])
  const dm = computed(() => s.person >= 0)
  const identity = computed(() => (dm.value ? 'u' + s.person : s.selected ? 'w' + s.selected : 'c' + s.room))
  const target = computed(() => (s.composing ? 'new' + s.room : identity.value))
  const mentioned = computed({
    get: () => s.mentions[target.value] ?? -1,
    set: (id: number) => {
      s.mentions[target.value] = id
    },
  })
  const editorUI = reactive({ query: '', details: -1, expanded: false, error: '' })
  const settingsDirty = computed(() => !!s.edit && JSON.stringify(s.edit) !== JSON.stringify(room.value))
  function discardSettings() {
    delete s.savedDrafts[s.room]
    s.panel = ''
    s.returnSettings = false
  }
  function stash() {
    if (s.panel === 'settings' && s.edit) {
      if (settingsDirty.value) s.savedDrafts[s.room] = s.edit
      else delete s.savedDrafts[s.room]
    }
  }
  const works = computed(() => s.current.filter((t) => t.room === s.room))
  const work = computed(() =>
    dm.value
      ? s.current.find((t) => t.id === s.links[s.person])
      : works.value.find((t) => t.id === s.selected),
  )
  const reply = computed(() => s.replies[s.person])
  const sending = computed(() => !!reply.value?.remaining)
  const transferPending = computed(() => dm.value && s.transferAt[s.person] !== undefined && !work.value)
  const directScope = computed(() =>
    !dm.value ? '' : s.discussion[s.person] ? '独立讨论' : people[s.person].repo + ' · 只读',
  )
  const viewed = computed(() => s.current.find((t) => t.id === s.panelTask) ?? work.value)
  const lines = computed(() => s.lines[identity.value] ?? [])
  const draft = computed({
    get: () => s.drafts[target.value] ?? '',
    set: (v: string) => {
      s.drafts[target.value] = v
    },
  })
  function add(status: State, stage: number, title = specName, version = 3, request = initialAsk, from = -1) {
    const item = reactive<Work>({
      id: ++seq,
      title,
      version,
      status,
      stage,
      request,
      room: s.room,
      from,
      bg: !['grant', 'blocked', 'member', 'done', 'missing'].includes(status),
      decision: false,
      restored: false,
      events: [],
      notice: '',
      quiet: room.value.quiet,
      needs: membersMissing(room.value.team),
      actorIds: room.value.team.filter((i) => i < 4),
      full: status !== 'missing',
      approved: [],
    })
    s.current.unshift(item)
    s.composing = false
    s.selected = item.id
    return item
  }
  function open(view: View, t?: Work) {
    stash()
    s.returnSettings = s.panel === 'settings' && ['skills', 'scope', 'work'].includes(view)
    if (['new', 'settings'].includes(view))
      Object.assign(editorUI, { query: '', details: -1, expanded: false, error: '' })
    if (view === 'new') s.edit = { ...channel(), title: '' }
    if (view === 'settings')
      s.edit = s.savedDrafts[s.room] ?? {
        ...room.value,
        team: [...room.value.team],
        changes: [...room.value.changes],
      }
    s.panelTask = t?.id ?? work.value?.id ?? 0
    s.panel = view
  }
  function close() {
    stash()
    if (s.returnSettings) {
      s.panel = 'settings'
      s.returnSettings = false
      return
    }
    s.panel = ''
  }
  function leavePanel() {
    stash()
    s.panel = ''
    s.returnSettings = false
    s.composing = false
    s.ambig = false
    s.candidates = []
    s.focusKey++
  }
  function channelView(i: number, id?: number) {
    leavePanel()
    s.room = i
    s.person = -1
    s.selected = id ?? (works.value.length === 1 ? works.value[0].id : 0)
  }
  function compose() {
    channelView(s.room, 0)
    s.composing = true
  }
  function direct(i: number) {
    leavePanel()
    s.person = i
  }
  function jump(t: Work) {
    channelView(t.room, t.id)
  }
  function line(body: string, mine = false) {
    ;(s.lines[identity.value] ??= []).push({ body, mine })
    s.focusKey++
  }
  function requestTransfer(text: string) {
    line(text, true)
    s.transferAt[s.person] = lines.value.length - 1
  }
  function log(t: Work, text: string) {
    t.events.push(text)
  }
  function grant(t: Work, bg: boolean) {
    if (!['blocked', 'grant'].includes(t.status)) return
    t.needs = membersMissing(s.rooms[t.room].team)
    if (t.needs.length) {
      t.status = 'member'
      close()
      return
    }
    if (t.approved.length < 3) {
      change(t, 'blocked')
      log(t, '已保留本次确认的范围，暂不执行组合开发。')
      close()
      return
    }
    t.bg = bg
    t.actorIds = [0, 1, 2, 3]
    t.status = 'run'
    log(t, bg ? '已确认本次隔离修改、组合验证和限时后台。' : '仅允许本次前台开发与验证。')
    close()
    s.focusKey++
  }
  function review(t: Work) {
    open('grant', t)
  }
  function change(t: Work, status: State) {
    clocks.delete(t.id)
    t.status = status
    log(t, states[status])
    s.focusKey++
  }
  function decide(t: Work) {
    if (s.suspended || t.status !== 'decision') return
    t.decision = true
    change(t, 'run')
    log(t, '已答复按第 3 版隐藏自助入口。仅恢复受影响的修复和复验。')
  }
  function canRun(t: Work) {
    return !s.suspended && (!s.minimized || t.bg)
  }
  const clocks = new Map<number, number>()
  function tick() {
    // A late reply belongs to the original private topic, even after a sidebar switch.
    if (!s.minimized && !s.suspended) {
      for (const [person, pending] of Object.entries(s.replies)) {
        if (!pending.remaining || --pending.remaining > 0) continue
        const key = 'u' + person
        ;(s.lines[key] ??= []).push({ body: pending.text, mine: false })
        delete s.replies[Number(person)]
        if (identity.value === key) s.focusKey++
      }
    }
    for (const t of s.current) {
      if (!['run', 'recheck', 'stopping', 'lost'].includes(t.status) || !canRun(t)) {
        clocks.delete(t.id)
        continue
      }
      const delay = t.status === 'lost' ? 16 : t.status === 'run' ? 12 : 5
      const n = (clocks.get(t.id) ?? 0) + 1
      if (n < delay) {
        clocks.set(t.id, n)
        continue
      }
      clocks.delete(t.id)
      if (t.status === 'lost') {
        change(t, 'recheck')
        continue
      }
      if (t.status === 'stopping') {
        change(t, t.notice === 'revoke' ? 'revoked' : 'stopped')
        continue
      }
      if (t.status === 'recheck') {
        t.restored = true
        t.full = true
        log(t, '已核实原结果与对应版本，无重复执行。')
        t.status = t.stage === 5 ? 'done' : 'run'
        continue
      }
      t.stage = t.title === specName ? t.stage + 1 : 5
      if (t.stage === 5) {
        t.bg = false
        t.status = 'done'
        log(t, '隔离成果已交付，本次执行权限结束。')
      }
    }
  }
  const timer = setInterval(tick, 250)
  onUnmounted(() => clearInterval(timer))
  function init() {
    switch (scene) {
      case 'matters': {
        add('done', 5)
        add('paused', 2, '联系人搜索', 1, '完成联系人搜索的开发和组合验证。')
        const current = add('grant', 0, specName, 4, '按第 4 版继续开发，补测重置链接过期后的返回路径。')
        s.follow = true
        s.chosenNew = true
        s.selected = current.id
        break
      }
      case 'start':
        draft.value = initialAsk
        break
      case 'bot':
        break
      case 'handoff':
        requestTransfer('按登录 Spec 把前后端做完并验收。内部替补名单只留在这里。')
        break
      case 'conflict':
        add('decision', 3)
        break
      case 'offline':
        add('lost', 4)
        break
      case 'missing':
        add('missing', 5)
        break
      case 'parallel':
        add('paused', 1, '联系人搜索', 1, '接着完成联系人搜索的前后端验证。')
        add('paused', 2)
        s.selected = 0
        draft.value = '继续'
        break
      case 'revision':
        s.follow = true
        s.change = true
        add('done', 5)
        break
      default:
        add('done', 5)
    }
  }
  init()
  function start(request: string, version = 3, from = -1) {
    const t = add(
      membersMissing(room.value.team).length ? 'member' : 'grant',
      0,
      version === 1 ? '联系人搜索' : specName,
      version,
      request,
      from,
    )
    s.focusKey++
    return t
  }
  function confirmTransfer(summary: string) {
    const person = s.person
    if (!transferPending.value || s.suspended || !s.rooms[s.transferRoom]?.project || !summary.trim()) return
    channelView(s.transferRoom)
    const previous = works.value.find(
      (t) => t.title === specName && t.version === 3 && !['stopped', 'revoked'].includes(t.status),
    )
    const current = previous ?? start(summary.trim(), 3, person)
    s.links[person] = current.id
    s.selected = current.id
    if (previous) {
      line(summary.trim(), true)
      line('已找到同一版工作，沿用原进展，未重复派发。')
    }
  }
  function updateRoom(r: Channel, create: boolean) {
    if (create) {
      s.rooms.push(r)
      channelView(s.rooms.length - 1)
      return
    }
    delete s.savedDrafts[s.room]
    s.panel = ''
    s.rooms[s.room] = r

    for (const t of works.value) {
      t.quiet = r.quiet
      if (['member', 'grant', 'blocked'].includes(t.status)) {
        t.actorIds = r.team.filter((i) => i < 4)
        t.needs = membersMissing(r.team)
        t.approved = t.approved.filter((i) => r.team.includes(i))
        if (t.needs.length) t.status = 'member'
        else if (t.status === 'member') t.status = 'grant'
      }
    }
    if (r.project && s.pending[s.room]) {
      const request = s.pending[s.room]
      delete s.pending[s.room]
      start(request, /联系人/.test(request) ? 1 : 3)
    }
    close()
  }
  function resume(t: Work) {
    if (!s.suspended && canResume(t)) {
      change(t, 'run')
      log(t, '原版本、授权和已有结果核对一致。')
    }
  }
  const choices = computed(() =>
    s.ambig ? works.value.filter((t) => s.candidates.includes(t.id) && canResume(t)) : works.value,
  )
  function choose(t: Work) {
    const pending = s.ambig && s.candidates.includes(t.id)
    jump(t)
    if (pending && canResume(t) && !s.suspended) {
      resume(t)
      line('已接回“' + t.title + '”。其他工作保持原样。')
    }
  }
  function follow(v: boolean) {
    s.follow = v
    if (!v) {
      s.change = false
      s.revisionLater = false
    }
    close()
  }
  function nextRevision() {
    if (!s.follow || !s.change || s.chosenNew) return
    s.chosenNew = true
    s.change = false
    channelView(0)
    start('继续按第 4 版开发，复用已有成果，补测过期链接。', 4)
  }
  function stopReply() {
    if (reply.value) reply.value.remaining = 0
  }
  function retryReply() {
    if (reply.value && !s.suspended) reply.value.remaining = 16
  }
  function answer(text: string) {
    if (!dm.value) return line(text)
    s.replies[s.person] = { text, remaining: 16 }
  }
  function send(queryOnly = false) {
    if (dm.value && (s.suspended || sending.value)) return
    const value = queryOnly ? '现在进度怎么样？' : draft.value.trim()
    if (!value) return
    if (dm.value) delete s.replies[s.person]
    if (!queryOnly) s.ambig = false
    if (!queryOnly && !dm.value && mentioned.value >= 0) {
      const person = mentioned.value
      if (!room.value.team.includes(person)) {
        open('mention')
        return
      }
      mentioned.value = -1
      draft.value = ''
      line('@' + people[person].short + ' ' + value, true)
      line(
        people[person].short +
          ' · ' +
          (/开发|实现|做完/.test(value)
            ? '你仅点名了我。若需多人办理，请在频道明确交办，未扩大接收范围。'
            : '我只核对当前范围。第 3 版要求邮件停用时隐藏自助入口。'),
      )
      return
    }
    if (!queryOnly) draft.value = ''
    if (!queryOnly && s.composing) s.composing = false
    const current = work.value
    const namedSearch = /联系人/.test(value)
    const namedLogin = /登录|密码/.test(value)
    const version = Number(value.match(/第\s*(\d+)\s*版/)?.[1] ?? 0)
    const targetNamed = namedLogin || namedSearch || !!version
    const pool = dm.value ? (current ? [current] : []) : works.value
    const matches = pool.filter(
      (a) =>
        (!version || a.version === version) &&
        (namedLogin === namedSearch || a.title === (namedSearch ? '联系人搜索' : specName)),
    )
    const t = targetNamed ? (matches.length === 1 ? matches[0] : undefined) : current
    const append = () => line(value, true)
    const noAction = () => {
      append()
      line('这条消息没有改变执行状态。请在原事项中明确选择要执行的操作。')
    }
    // Questions and negated decisions must never act as permission to proceed.
    if (
      /只看|只查|到哪|进度如何|进展如何|^(查|查询|查看)?(进度|进展|状态)|怎么样|完成了[吗么]|只问/.test(value)
    ) {
      append()
      line(
        t
          ? t.title + ' · 第 ' + t.version + ' 版 · ' + states[t.status] + '。' + explain(t)
          : '当前可见的在办工作有 ' + matches.filter((a) => !closed(a)).length + ' 件。没有发起新执行。',
      )
      return
    }
    if (/问一下|怎么|为什么|是否|能否|可不可以|吗|[?？]|先别决定|暂不决定|只(讨论|解释|分析)/.test(value)) {
      append()
      if (/继续|恢复|接着/.test(value)) {
        if (!t) line('请先选定要了解的事项。本次没有恢复任何工作。')
        else if (canResume(t)) {
          const next = s.suspended
            ? '服务中断，恢复服务后才能继续。'
            : '若要继续，请在原回执选择“恢复自动推进”。'
          line(t.title + ' · 第 ' + t.version + ' 版' + states[t.status] + '。' + next)
        } else line(t.title + ' · ' + states[t.status] + '。' + explain(t))
        return
      }
      answer(
        t?.status === 'decision'
          ? '确认版要求邮件停用时隐藏入口，补充说明相反。还在等你决定。'
          : '按第 3 版，邮件停用时要隐藏自助入口，并提示联系管理员。这里只说明规则，未发起修改。',
      )
      return
    }
    if (/^(只|仅)?(帮我)?(再)?(复测|重测|再测)|只.*(复测|测试)/.test(value)) {
      append()
      line(
        t?.status === 'done'
          ? '只复测第 ' + t.version + ' 版。模拟验证已结束，未修改业务文件。可在原回执查看对应组合。'
          : '尚无可供复测的已交付组合，未启动开发。',
      )
      return
    }
    if (/先给方案|不要.*(开发|执行|改代码)|别动代码|先不要做|不动代码|仅讨论|只给|方案/.test(value)) {
      append()
      if (t?.status === 'run' && !dm.value) {
        change(t, 'paused')
        line('后续写入已暂停，先核对在途结果。')
      } else answer('按第 3 版，邮件停用时要隐藏自助入口。这里只说明规则，未发起修改。')
      return
    }
    // A transfer gives the private topic a progress link, never channel controls.
    if (dm.value) {
      if (current) {
        append()
        line('已有接手的工作。请点“查看进度”，在原频道的工作回执里处理。')
      } else if (
        !namedSearch &&
        (!version || version === 3) &&
        /(开发|做完|实现|验收|修复|推进)/.test(value) &&
        /登录|密码|spec/i.test(value)
      ) {
        requestTransfer(value)
        open('handoff')
      } else noAction()
      return
    }
    if (/^(继续|接着|恢复)/.test(value)) {
      if (/别|不|先等|暂缓|稍后|取消|假如|假设|如果|解释|影响|还是|或者|是否/.test(value)) return noAction()
      if (
        s.follow &&
        s.change &&
        s.room === 0 &&
        !s.chosenNew &&
        !s.revisionLater &&
        !namedSearch &&
        (!version || version === 4) &&
        current?.version === 3 &&
        current.status === 'done'
      ) {
        append()
        nextRevision()
        return
      }
      if (s.suspended) {
        append()
        line('本机服务中断，请先恢复服务并核对原执行。')
        return
      }
      const eligible = matches.filter(canResume)
      if (!t && eligible.length > 1) {
        append()
        s.candidates = eligible.map((a) => a.id)
        s.ambig = true
        s.selected = 0
        s.composing = false
        return
      }
      const selected = t ?? (!current && !targetNamed && eligible.length === 1 ? eligible[0] : undefined)
      if (!selected || (namedLogin && namedSearch)) return noAction()
      if (selected.id !== s.selected) jump(selected)
      append()
      if (canResume(selected)) {
        resume(selected)
        line('已接回“' + selected.title + '”。其他工作保持原样。')
      } else if (['grant', 'blocked'].includes(selected.status)) open('grant', selected)
      else line('没有可直接恢复的工作，请查看原工作或说明要做的目标。')
      return
    }
    if (
      t?.status === 'decision' &&
      /^(确认|同意|请)?(按|沿用)?第?\s*(三|3)\s*版(隐藏(自助)?入口)?[。！]?$|^隐藏(自助)?入口[。！]?$/.test(
        value,
      )
    ) {
      if (s.suspended) return noAction()
      if (t !== current) jump(t)
      append()
      decide(t)
      return
    }
    if (/^(暂停|先停一下)/.test(value) && t?.status === 'run') {
      append()
      change(t, 'paused')
      return
    }
    if (/(开发|做完|实现|验收|修复|推进)/.test(value) && /登录|密码|spec|联系人/i.test(value)) {
      if (namedLogin && namedSearch) return noAction()
      const candidates = matches.filter(
        (a) =>
          a.title === (namedSearch ? '联系人搜索' : specName) && !['stopped', 'revoked'].includes(a.status),
      )
      const match = candidates.length === 1 ? candidates[0] : candidates.find((a) => a.id === current?.id)
      if (match) {
        if (match.id !== s.selected) jump(match)
        append()
        line('已定位到第 ' + match.version + ' 版原工作，未重复派发。' + explain(match))
        return
      }
      if (candidates.length > 1 || (version && version !== (namedSearch ? 1 : 3))) return noAction()
      if (!room.value.project) {
        if (s.pending[s.room] && s.pending[s.room] !== value) {
          draft.value = value
          line('已有一份交办等待选择工程，请先处理或取消它。本条已保留在输入框。')
          return
        }
        append()
        s.pending[s.room] = value
        line('当前只使用对话材料。请先在频道设置选择工程，保存后接回原交办。')
        return
      }
      start(value, namedSearch ? 1 : 3)
      return
    }
    noAction()
  }
  return {
    s,
    choices,
    reply,
    sending,
    directScope,
    transferPending,
    stopReply,
    retryReply,
    mentioned,
    compose,
    editorUI,
    settingsDirty,
    discardSettings,
    room,
    dm,
    work,
    works,
    viewed,
    draft,
    lines,
    open,
    close,
    direct,
    channelView,
    jump,
    grant,
    review,
    decide,
    change,
    log,
    confirmTransfer,
    updateRoom,
    resume,
    choose,
    follow,
    nextRevision,
    send,
  }
}
export type Workspace = ReturnType<typeof createWorkspace>
const key: InjectionKey<Workspace> = Symbol()
export function provideWorkspace(scene: string) {
  const w = createWorkspace(scene)
  provide(key, w)
  return w
}
export function workspace() {
  return inject(key)!
}

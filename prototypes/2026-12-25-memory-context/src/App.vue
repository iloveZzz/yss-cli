<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import {
  BookOpen,
  Brain,
  Bot,
  ListChecks,
  Files,
  House,
  Folder,
  RotateCcw,
  Search,
  Plus,
  ChevronRight,
  CircleCheck,
  Clock3,
  Archive,
  SlidersHorizontal,
  Layers,
  ArrowUpRight,
  ArrowUp,
  Gauge,
  Check,
  ChevronDown,
  Pin,
  Sparkles,
  History,
  LockKeyhole,
  Monitor,
  SquarePen,
  X,
  FileText,
  CircleUserRound,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import Choice from './Choice.vue'
import CheckDraft from './CheckDraft.vue'
import { capacity, terms, validate } from './guidance'
import { ScanSearch, ClipboardList, Lock, Unlock, TriangleAlert, Info } from '@lucide/vue'
import {
  seed,
  entry,
  always,
  relevant,
  channel,
  primary,
  projectA,
  projectB,
  kinds,
  modes,
  type Row,
} from './demo'

const rows = ref(seed()),
  initial = { ...rows.value[0] }
const page = ref('记忆'),
  project = ref(projectA),
  who = ref(primary),
  filter = ref('全部'),
  query = ref(''),
  selected = ref(initial.id)
const useFilter = ref('全部方式')
const brief = reactive<Record<string, boolean>>({ [primary]: true, 产品助手: true })
const shared = computed(() => who.value === channel)
const owner = computed(() => who.value === primary && project.value === projectA)
const prefs = reactive<Record<string, { read: boolean; write: boolean; blocked: boolean }>>({
  [primary]: { read: true, write: true, blocked: false },
  产品助手: { read: true, write: true, blocked: false },
})
const pref = computed(() => prefs[who.value])
const scope = computed(() =>
  rows.value.filter((r) =>
    r.scope === '工程共享'
      ? r.project === project.value
      : !shared.value && r.who === who.value && (r.scope === '助手通用' || r.project === project.value),
  ),
)
const personal = computed(() =>
  rows.value.filter((r) => r.who === who.value && r.kind === '个人记忆' && r.state !== '待确认'),
)
const active = computed(() => personal.value.filter((r) => r.state === '有效'))
function matches(r: Row, k: string) {
  return (
    k === '全部' ||
    (k === '待确认' || k === '已停用'
      ? r.state === k || (k === '已停用' && r.state === '已替代')
      : r.kind === k)
  )
}
const shown = computed(() =>
  scope.value.filter(
    (r) =>
      matches(r, filter.value) &&
      (useFilter.value === '全部方式' ||
        (useFilter.value === '已锁定' ? r.locked : r.use === useFilter.value)) &&
      [r.title, r.body, r.topic, r.aliases, r.paths, provenance(r)]
        .join(' ')
        .toLowerCase()
        .includes(query.value.trim().toLowerCase()),
  ),
)
const current = computed(() => shown.value.find((r) => r.id === selected.value) ?? shown.value[0])
const pop = ref(false),
  message = ref(''),
  modal = ref(''),
  draft = ref<Row>(),
  undo = ref<Row>(),
  err = ref('')
const mode = ref('自动'),
  temp = ref(false),
  text = ref('请继续核对联系人列表的窄屏显示。'),
  tempText = ref(''),
  excluded = ref<Record<number, number>>({})
const ignored = computed(() => Object.keys(excluded.value).length > 0)
const past = ref<{ label: string; lines: string[] }[]>([])
const viewed = ref('')
const viewedTopic = computed(() => past.value.find((t) => t.label === viewed.value))
const tempSerial = ref(0)
const pendingScope = ref(false)
const errorMessage = computed(() => /失败|未覆盖|请先|已变化|相同|超过|最多|请填写|上限/.test(message.value))
const searchBox = ref<HTMLElement>()
const editOrigin = ref('')
const originText = new Map(rows.value.map((r) => [r.id, r.body]))
const projectSource = new Map(rows.value.filter((r) => r.source !== '手动添加').map((r) => [r.id, r.project]))
const sourceAllowed = computed(
  () =>
    !!current.value &&
    (!projectSource.has(current.value.id) || projectSource.get(current.value.id) === project.value),
)
function provenance(row: Row) {
  return projectSource.has(row.id) && projectSource.get(row.id) !== project.value
    ? '原工程来源受限'
    : row.source
}
const sourceText = computed(() => {
  const r = current.value
  if (!r || !sourceAllowed.value) return ''
  if (!originText.has(r.id)) return '旧来源已移除，仅保留本次手动修订。'
  return r.id === initial.id
    ? '从联系人详情返回时，请保留列表的筛选条件和滚动位置。'
    : (originText.get(r.id) ?? '未保存可核对的原始内容')
})
const turns = ref<
  { label: string; mode: string; body: string; mayLearn: boolean; skip: boolean; eligible: number }[]
>([])
const trace = computed(() => turns.value.find((t) => t.label === old.value))
const turnOptions = computed(() => [
  ...turns.value.map((t) => t.label),
  ...(fresh.value ? [] : ['第 8 轮', '第 7 轮']),
])
const learnFrom = computed(() => {
  const t = turns.value.find((x) => x.mayLearn)
  if (t) return { body: t.body, label: topic.value + ' · ' + t.label }
  if (!fresh.value)
    return { body: '保存新联系人后直接打开该联系人的详情。', label: '联系人列表优化 · 第 8 轮' }
  return null
})
const checking = ref<number>()
const selectedSkip = ref<number>()
const skipped = computed(() =>
  Object.entries(excluded.value).map(([key, version]) => {
    const id = Number(key)
    const row = scope.value.find(
      (r) =>
        r.id === id &&
        r.state === '有效' &&
        r.kind === '个人记忆' &&
        (mode.value === '自动' || r.use === always),
    )
    return { id, row, stale: !row || row.version !== version }
  }),
)
const liveInitial = computed(() => skipped.value.find((i) => i.id === selectedSkip.value)?.row)
const staleIgnore = computed(() => skipped.value.some((i) => i.stale))
const initialSkipped = computed(() => excluded.value[initial.id] != null)
const usage = computed(() => capacity(personal.value, project.value))
const pending = computed(() => scope.value.filter((r) => r.state === '待确认'))
const canCheck = computed(() => owner.value && !temp.value && !pref.value?.blocked)
const trialTitles = ['检查草稿', '试用这条记忆']
const isTrial = computed(() => trialTitles.includes(modal.value))
function checkDraft(row?: Row) {
  if (!canCheck.value || staleIgnore.value) return
  checking.value = row?.id
  modal.value = row ? trialTitles[1] : trialTitles[0]
}
function follow(r: Row) {
  modal.value = ''
  show(r)
}
function inspectGroup(status: string, use = '全部方式') {
  clear()
  page.value = '记忆'
  useFilter.value = use
  filter.value = status
}
function toggleLock(row: Row) {
  row.locked = !row.locked
  row.version++
  message.value = row.locked ? '已锁定，记忆体检将跳过此条。使用方式未改变。' : '已解锁，可参与后续记忆体检。'
}
const tempName = computed(() => '临时话题 ' + tempSerial.value)

const reviewing = ref(false)
const old = ref('第 8 轮'),
  last = ref(''),
  isolated = ref<string[]>([]),
  fresh = ref(false)
const topic = computed(() => (temp.value ? tempName.value : fresh.value ? '新建话题' : '联系人列表优化'))
const currentMode = computed(() => (temp.value ? '临时' : mode.value))
const known = computed(() => !temp.value && !fresh.value && old.value === '第 8 轮')
const available = computed(() =>
  !pref.value?.read || temp.value
    ? 0
    : active.value.filter(
        (r) =>
          (r.project === project.value || r.scope === '助手通用') &&
          (mode.value === '自动' || r.use === always),
      ).length,
)
const canIgnore = computed(
  () =>
    tracedMemory.value?.state === '有效' &&
    tracedMemory.value.version === initial.version &&
    pref.value?.read &&
    mode.value === '自动' &&
    !pref.value?.blocked,
)
const editorText = computed({
  get: () => (temp.value ? tempText.value : text.value),
  set: (s: string) => {
    if (temp.value) tempText.value = s
    else text.value = s
  },
})
const canReview = computed(() => pref.value?.write && !temp.value && !pref.value?.blocked && owner.value)
const canDistill = computed(() => canReview.value && !!learnFrom.value)
const skipDynamic = computed(() => mode.value === '精简' || temp.value)
const remaining = computed(() => Math.max(0, available.value - (temp.value ? 0 : skipped.value.length)))
const reason = computed(() =>
  !pref.value?.read
    ? '已关闭读取'
    : temp.value
      ? '临时隔离'
      : mode.value === '精简'
        ? '仅常驻项'
        : '常驻及适用专题',
)
function skipCurrent(row?: Row) {
  if (!row || !canCheck.value || !pref.value?.read || row.kind !== '个人记忆' || row.state !== '有效') return
  if (!excluded.value[row.id] && skipped.value.length >= 20) {
    modal.value = ''
    message.value = '已达到引用数量上限，请先移除一项。'
    return
  }
  excluded.value[row.id] = row.version
  modal.value = ''
  page.value = '上下文'
}
function unskip(id: number) {
  delete excluded.value[id]
}
function recheck(id: number) {
  selectedSkip.value = id
  modal.value = '重选排除项'
}
function newChat() {
  pref.value.blocked = false
  fresh.value = true
  mode.value = '自动'
  text.value = ''
  turns.value = []
  old.value = ''
  excluded.value = {}
  last.value = ''
  reviewing.value = false
  message.value = '已进入新话题，原会话保持封闭'
}
function scopeReason(row: Row) {
  if (row.state !== '有效') return row.state === '待确认' ? '待确认，暂不使用' : '当前不参与召回'
  if (!owner.value || pref.value?.blocked) return '暂无可用话题'
  if (temp.value) return '临时话题不读取记忆'
  if (row.kind === '个人记忆' && !pref.value?.read) return '已关闭个人记忆读取'
  if (excluded.value[row.id])
    return excluded.value[row.id] !== row.version ? '版本变化，待重新选择' : '下一轮已排除'
  if (mode.value === '精简' && row.use !== always)
    return row.kind === '个人记忆' ? '精简模式排除动态专题' : '精简模式仅主动查询'
  if (row.kind === '工作经验') return '主动检索后核对环境与版本'
  return row.use === always ? '常驻范围内，仍需核验预算' : '相关时才选入'
}
const labels = ['记忆', '上下文', '管理']
function goToOrigin() {
  modal.value = ''
  page.value = '上下文'
  old.value = '第 8 轮'
}
const tracedMemory = computed(() => scope.value.find((x) => x.id === initial.id))
function reset() {
  location.reload()
}
function clear() {
  query.value = ''
  filter.value = '全部'
  useFilter.value = '全部方式'
  message.value = ''
  selected.value = -1
}
watch(
  () => draft.value?.scope,
  () => {
    pendingScope.value = false
    err.value = ''
  },
)
watch([project, who], () => {
  clear()
  modal.value = ''
  undo.value = undefined
  pop.value = false
  reviewing.value = false
  draft.value = undefined
  err.value = ''
})
watch(page, () => {
  message.value = ''
  pop.value = false
})
function show(r: Row) {
  clear()
  selected.value = r.id
  page.value = '记忆'
}
function edit(r?: Row) {
  draft.value = r
    ? { ...r }
    : entry('', '', '个人记忆', '工程私用', relevant, '有效', '手动添加', who.value, project.value)
  editOrigin.value = r?.scope ?? '工程私用'
  pendingScope.value = false
  err.value = ''
  modal.value = r ? '编辑记忆' : '新增记忆'
}
function save() {
  const item = draft.value!
  if (!item.body.trim() || !item.title.trim()) {
    err.value = '请填写标题与内容。'
    document.getElementById(!item.title.trim() ? 'title' : 'body')?.focus()
    return
  }
  if (item.scope !== editOrigin.value && !pendingScope.value) {
    err.value = '请先确认适用范围变化。'
    return
  }
  if (item.scope === '工程私用') item.project = project.value
  const newScope = !!rows.value.find((r) => r.id === item.id && r.scope !== item.scope)
  item.title = item.title.trim()
  item.body = item.body.trim()
  item.topic = item.topic.trim() || (item.use === always ? '默认' : item.title)
  const next = newScope ? { ...item, aliases: '', paths: '' } : item
  err.value = validate(rows.value, next)
  if (err.value) {
    const id = err.value.includes('专题') ? 'topic' : err.value.includes('别名') ? 'aliases' : 'body'
    nextTick(() => document.getElementById(id)?.focus())
    return
  }
  if (newScope) {
    item.aliases = ''
    item.paths = ''
    item.source = '手动修订 · 范围已变更'
    originText.delete(item.id)
  }
  const target = scope.value.find((r) => r.id === item.id)
  if (target) {
    Object.assign(target, item)
    target.version++
  } else {
    rows.value.unshift(item)
    originText.set(item.id, item.body)
  }
  show(item)
  modal.value = ''
  if (newScope && who.value === primary && initial.id === item.id && !fresh.value) {
    pref.value.blocked = true
    excluded.value = {}
  }
  message.value = newScope
    ? '范围已变更，旧来源、别名和路径已移除。请核对受影响话题。'
    : '已保存到' + item.scope
}
function archive(r: Row) {
  undo.value = r
  r.state = '已停用'
  r.version++
  modal.value = ''
  message.value = '已归档，退出后续召回'
}
function restore(r: Row) {
  const conflict = validate(rows.value, r)
  if (conflict) {
    message.value = conflict
    return
  }
  r.state = '有效'
  r.version++
  undo.value = undefined
  show(r)
  message.value = '已恢复使用'
}
function decide(r: Row, accept: boolean) {
  const prev = scope.value.find((x) => x.id === r.old)
  if (accept && r.old && (!prev || prev.locked || prev.version !== 1 || prev.state !== '待复核')) {
    message.value = '原记忆已变化，未覆盖。请核对最新版本。'
    return
  }
  if (accept) {
    const conflict = validate(rows.value, r)
    if (conflict) {
      message.value = conflict
      return
    }
    if (prev) {
      prev.state = '已替代'
      prev.version++
    }
    r.state = '有效'
    r.version++
    show(r)
    message.value = '已确认新建议'
  } else {
    if (prev && prev.state === '待复核') prev.state = '有效'
    rows.value = rows.value.filter((x) => x.id !== r.id)
    clear()
    message.value = prev ? '已拒绝建议，原记忆复核后恢复' : '已拒绝建议'
  }
  modal.value = ''
}
function choose(m: string) {
  pop.value = false
  if (m === '临时') {
    modal.value = '新建临时话题'
    return
  }
  if (mode.value !== m && ignored.value) {
    message.value = '请先移除草稿中的忽略项，再切换模式'
    return
  }
  mode.value = m
  message.value = '后续发送使用' + m + '模式，历史轮次保持原样'
}
function beginTemp() {
  tempSerial.value++
  temp.value = true
  reviewing.value = false
  isolated.value = []
  tempText.value = ''
  modal.value = ''
  message.value = '已另开临时话题，原草稿留在原处'
}
function exitTemp(discard = false) {
  if (tempText.value.trim() && !discard) {
    modal.value = '离开临时话题'
    return
  }
  tempText.value = ''
  modal.value = ''
  if (isolated.value.length) {
    viewed.value = tempName.value
    past.value.unshift({ label: tempName.value, lines: [...isolated.value] })
  }
  temp.value = false
  reviewing.value = false
  message.value = pref.value.blocked ? '原话题已封闭，临时记录仍保留' : '已返回原话题，临时记录仍保留'
}
function pause() {
  pref.value.read = false
  pref.value.blocked = true
  if (who.value === primary) excluded.value = {}
  modal.value = ''
  message.value = '读取已关闭，受影响的旧话题已封闭'
}
function send() {
  if (!editorText.value.trim() || (!temp.value && (staleIgnore.value || pref.value.blocked))) return
  if (temp.value) isolated.value.push(tempText.value)
  else {
    old.value = '模拟第 ' + (turns.value.length + 1) + ' 轮'
    turns.value.unshift({
      label: old.value,
      mode: mode.value,
      body: editorText.value,
      mayLearn: pref.value.write,
      skip: ignored.value,
      eligible: remaining.value,
    })
    last.value = ignored.value
      ? '本轮重建，未自动恢复历史和简报，已排除指定记忆。'
      : '本轮按' + mode.value + '模式提交。'
    excluded.value = {}
  }
  editorText.value = ''
  message.value = '已模拟发送，未调用模型'
}
function propose() {
  const material = learnFrom.value
  if (!canDistill.value || !material) return
  const same =
    pref.value.read &&
    scope.value.find((x) => x.body === material.body && x.kind === '个人记忆' && x.scope === '工程私用')
  if (same) {
    show(same)
    nextTick(() => (message.value = '已有相同内容，未重复生成'))
  } else {
    const r = entry(
      material.body.startsWith('保存新联系人') ? '新增联系人后回到详情' : material.body.slice(0, 18),
      material.body,
      '个人记忆',
      '工程私用',
      relevant,
      '待确认',
      material.label,
    )
    originText.set(r.id, material.body)
    projectSource.set(r.id, project.value)
    rows.value.unshift(r)
    show(r)
    filter.value = '待确认'
  }
  modal.value = ''
}
</script>
<template>
  <div class="shell">
    <header class="strip">
      <b class="brand">Y</b><strong>YSS 工作台</strong><ChevronRight />记忆与上下文<ChevronRight />{{ page
      }}<span class="grow" /> <span class="muted">评审稿 3 · 本地演示</span
      ><Button variant="ghost" @click="reset"><RotateCcw />重置演示</Button>
    </header>
    <div class="mc-layout">
      <aside class="rail">
        <span
          v-for="([icon, name], i) in [
            [House, '工作台'],
            [Files, '规格'],
            [BookOpen, '知识库'],
            [ListChecks, '任务'],
          ]"
          :key="i"
          :title="String(name)"
          ><component :is="icon"
        /></span>
        <Button
          variant="ghost"
          title="Bot · 查看当前话题上下文"
          aria-label="Bot 话题上下文"
          @click="page = '上下文'"
          ><Bot
        /></Button>
        <Button
          variant="ghost"
          class="chosen"
          title="记忆与上下文"
          aria-label="打开记忆库"
          @click="page = '记忆'"
          ><Brain
        /></Button>
        <span class="grow" /><Monitor /><CircleUserRound />
      </aside>
      <main>
        <div class="row heading">
          <h1>记忆与上下文</h1>
          <div class="grow" />
          <Choice v-model="project" label="选择工程" :items="[projectA, projectB]"><Folder /></Choice>
          <Choice v-model="who" label="选择助手或频道" :items="[primary, '产品助手', channel]"
            ><Bot
          /></Choice>
        </div>
        <div class="row tabsbar">
          <Tabs v-model="page"
            ><TabsList
              ><TabsTrigger v-for="(t, i) in labels" :key="t" :value="t"
                ><component :is="[Brain, Layers, SlidersHorizontal][i]" />{{ t }}</TabsTrigger
              ></TabsList
            ></Tabs
          >
          <span class="grow" /><span v-if="shared" class="muted">频道 · 仅查看工程共享资料</span>
          <Button v-else-if="page === '记忆'" class="primary" size="sm" @click="edit()"
            ><Plus />新增记忆</Button
          >
          <Button v-else-if="page === '管理'" variant="outline" @click="page = '记忆'">返回记忆库</Button>
        </div>
        <div
          v-if="message"
          :role="errorMessage ? 'alert' : 'status'"
          class="row notice"
          :class="{ warn: errorMessage }"
        >
          <CircleCheck v-if="!errorMessage" /><TriangleAlert v-else />{{ message
          }}<Button v-if="undo && message.startsWith('已归档')" variant="link" @click="restore(undo)"
            >撤销</Button
          ><span class="grow" /><Button
            size="icon"
            variant="ghost"
            aria-label="关闭提示"
            @click="message = ''"
            ><X
          /></Button>
        </div>
        <template v-if="page === '记忆'">
          <div class="row filters">
            <div class="search" ref="searchBox">
              <Search /><Input
                v-model="query"
                size="lg"
                placeholder="搜索内容、别名、路径或来源"
                aria-label="搜索记忆"
              /><Button
                v-if="query"
                variant="ghost"
                size="icon"
                aria-label="清空搜索"
                @click="
                  () => {
                    query = ''
                    searchBox?.querySelector('input')?.focus()
                  }
                "
                ><X
              /></Button>
            </div>
            <Choice
              v-model="useFilter"
              label="按使用方式筛选"
              :items="shared ? ['全部方式', always, relevant] : ['全部方式', always, relevant, '已锁定']"
            />
            <div class="row chips">
              <Button
                v-for="k in kinds.filter((k) => !shared || !['个人记忆', '待确认', '已停用'].includes(k))"
                :key="k"
                variant="ghost"
                :aria-pressed="filter === k"
                @click="filter = k"
                >{{ k }}<b v-if="k === '待确认'">{{ scope.filter((x) => x.state === k).length }}</b></Button
              >
            </div>
          </div>
          <div class="columns">
            <section class="panel list">
              <div class="row counts">
                <strong>列表 {{ shown.length }} 条</strong><span class="grow" /><template v-if="!shared"
                  >个人 · 已保存 {{ personal.length }}<i />有效 {{ active.length
                  }}<template v-if="owner && !pref.blocked"><i />当前适用 {{ available }}</template>
                  <Button variant="ghost" size="icon" aria-label="查看计数说明" @click="modal = '计数说明'"
                    ><Info /></Button
                ></template>
              </div>
              <div class="tableline headerline">
                <span>记忆内容</span><span>适用范围</span><span>使用方式</span><span>状态</span>
              </div>
              <div class="scroll">
                <Button
                  v-for="r in shown"
                  :key="r.id"
                  variant="ghost"
                  class="tableline record"
                  :aria-pressed="r.id === current?.id"
                  @click="selected = r.id"
                >
                  <span class="row name"
                    ><span
                      :class="[
                        'tile',
                        r.kind === '个人记忆' ? 'mint' : r.kind === '工作经验' ? 'amber' : 'sky',
                      ]"
                      ><component
                        :is="r.kind === '个人记忆' ? Brain : r.kind === '工作经验' ? BookOpen : FileText"
                    /></span>
                    <span class="clip"
                      ><strong
                        ><Lock v-if="r.locked" class="inline-lock" aria-label="已锁定" />{{ r.title }}</strong
                      ><small>{{ r.kind }} · {{ provenance(r) }}</small></span
                    ></span
                  >
                  <span>{{ r.scope }}</span><span class="row"
                    ><Pin v-if="r.use === always" />{{ r.use }}</span
                  >
                  <span
                    :class="['state', r.state === '有效' ? 'good' : r.state === '待确认' ? 'wait' : 'muted']"
                    >{{ r.state }}</span
                  >
                </Button>
                <div v-if="!shown.length" class="empty">
                  <Search />没有匹配的记忆<Button variant="outline" @click="clear">重置筛选</Button>
                </div>
              </div>
            </section>
            <section v-if="current" class="panel detail">
              <div class="row">
                <h2>{{ current.state === '待确认' ? '审核建议' : '记忆详情' }}</h2>
                <span class="grow" /><span class="muted">版本 {{ current.version }}</span>
              </div>
              <template v-if="current.old && current.state === '待确认'"
                ><small>原记忆 · 待复核，已暂停使用</small>
                <p class="callout">{{ scope.find((r) => r.id === current?.old)?.body }}</p>
                <small>新建议</small></template
              >
              <h3>{{ current.title }}</h3>
              <p class="body">{{ current.body }}</p>
              <dl>
                <dt>类别</dt>
                <dd>{{ current.kind }}</dd>
                <dt>范围</dt>
                <dd>{{ current.scope === '助手通用' ? who : project }} · {{ current.scope }}</dd>
                <dt>使用方式</dt>
                <dd>{{ current.use }}</dd>
                <dt v-if="current.locked">保护</dt>
                <dd v-if="current.locked">已锁定 · 体检跳过</dd>
                <dt>当前状态</dt>
                <dd>{{ current.state }}</dd>
              </dl>
              <section v-if="!shared" class="when">
                <div class="row">
                  <strong>什么时候会用？</strong><span class="grow" />
                  <Button
                    v-if="canCheck && current.state === '有效' && (current.kind !== '个人记忆' || pref.read)"
                    :disabled="staleIgnore"
                    variant="link"
                    @click="checkDraft(current)"
                    >试一试<ArrowUpRight
                  /></Button>
                </div>
                <p>{{ scopeReason(current) }}</p>
                <template
                  v-if="current.use === relevant && current.kind !== '工作经验' && current.state === '有效'"
                >
                  <div class="triggers">
                    <span>专题 · {{ current.topic }}</span
                    ><span v-for="a in terms(current.aliases)" :key="a">别名 · {{ a }}</span>
                  </div>
                  <small v-if="current.paths">路径 · {{ current.paths }}</small>
                </template>
                <small v-if="staleIgnore && owner && !temp">先到上下文核对已变化的排除项。</small>
              </section>
              <strong>来源</strong>
              <Button variant="ghost" class="source" :disabled="!sourceAllowed" @click="modal = '查看来源'"
                ><History />{{ provenance(current) }}<ArrowUpRight
              /></Button>
              <p class="muted" v-if="current.state === '待确认'">
                确认前不会使用这条建议。{{ current.old ? '确认后将替代原记忆。' : '' }}
              </p>
              <p v-else-if="current.state === '待复核'" class="muted">
                存在替代建议，两个版本均暂停使用。<Button
                  variant="link"
                  @click="
                    () => {
                      inspectGroup('待确认')
                    }
                  "
                  >查看待确认</Button
                >
              </p>
              <p v-else-if="current.state === '已替代'" class="muted">新版本已生效，原记录仅供核对。</p>
              <p v-else-if="current.kind !== '个人记忆'" class="muted">
                工程共享资料 · 此处只读，沿用原有维护权限。
              </p>
              <div class="row actions" v-if="current.kind === '个人记忆'">
                <template v-if="current.state === '有效'"
                  ><Button size="sm" variant="outline" @click="edit(current)"><SquarePen />编辑</Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    @click="toggleLock(current)"
                    :title="current.locked ? '允许参加体检' : '防止体检修改和候选替代'"
                    ><component :is="current.locked ? Unlock : Lock" />{{
                      current.locked ? '解锁' : '锁定'
                    }}</Button
                  >
                  <Button size="sm" variant="ghost" @click="modal = '归档记忆'"
                    ><Archive />归档</Button
                  ></template
                >
                <template v-if="current.state === '待确认'"
                  ><Button size="sm" class="primary" @click="decide(current, true)">{{
                    current.old ? '确认替换' : '确认保存'
                  }}</Button
                  ><Button size="sm" variant="outline" @click="decide(current, false)">拒绝</Button></template
                >
                <Button v-if="current.state === '已停用'" variant="outline" @click="restore(current)"
                  >恢复使用</Button
                >
              </div>
            </section>
          </div>
        </template>
        <template v-else-if="page === '上下文'">
          <div v-if="!owner" class="panel empty">
            <Layers />当前范围没有可查看的普通单聊<Button
              variant="outline"
              @click="
                () => {
                  project = projectA
                  who = primary
                }
              "
              >查看 SCRM 前端助手示例</Button
            >
          </div>
          <div v-else-if="pref.blocked && !temp" class="panel empty">
            <LockKeyhole />旧单聊已封闭，恢复读取也不会重新开放。
            <Button class="primary" @click="newChat">新建干净话题</Button>
          </div>
          <template v-else>
            <div class="row topic">
              <Bot /><strong>{{ topic }}</strong
              ><span class="grow" />
              <Button v-if="temp" variant="outline" @click="exitTemp()">返回原话题</Button>
              <Button variant="ghost" v-if="!temp && past.length" @click="reviewing = !reviewing">{{
                reviewing ? '收起记录' : '回看临时记录'
              }}</Button>
              <Popover v-if="!temp" v-model:open="pop"
                ><PopoverTrigger as-child
                  ><Button size="lg" variant="outline" aria-label="选择上下文模式"
                    ><Gauge />下一轮 · {{ mode }}<ChevronDown /></Button
                ></PopoverTrigger>
                <PopoverContent align="end" class="modes"
                  ><h2>上下文模式</h2>
                  <Button v-for="[m, hint] in modes" :key="m" variant="ghost" class="mode" @click="choose(m)"
                    ><Check :style="{ opacity: mode === m ? 1 : 0 }" /><span
                      >{{ m }}<small>{{ hint }}</small></span
                    ></Button
                  >
                  <div class="divider" />
                  <Button variant="ghost" @click="page = '记忆'">管理记忆</Button></PopoverContent
                ></Popover
              >
            </div>
            <div class="columns">
              <section class="panel detail">
                <div class="callout" v-if="reviewing && !temp">
                  <div class="row">
                    <strong class="grow">临时记录 · 仅回看</strong
                    ><Choice v-model="viewed" label="选择临时话题" :items="past.map((t) => t.label)" />
                  </div>
                  <p v-for="(m, i) in viewedTopic?.lines" :key="i">{{ m }}</p>
                </div>
                <div class="row">
                  <h2>使用明细</h2>
                  <span class="grow" /><Choice
                    v-if="!temp && turnOptions.length"
                    label="选择轮次"
                    v-model="old"
                    :items="turnOptions"
                  />
                </div>
                <template v-if="!temp && trace">
                  <p class="callout">{{ trace.body }}</p>
                  <dl>
                    <dt>发送模式</dt>
                    <dd>{{ trace.mode }}</dd>
                    <dt>可参与选择</dt>
                    <dd>个人 {{ trace.eligible }} 条 · 未模拟实际命中</dd>
                    <dt>历史</dt>
                    <dd>{{ trace.skip ? '单轮排除，跳过自动历史' : '未模拟宿主续接' }}</dd>
                    <dt>生成候选</dt>
                    <dd>{{ trace.mayLearn ? '发送时允许，仍需复核' : '当时已关闭，不自动补提' }}</dd>
                    <dt>实际占用</dt>
                    <dd>未采集</dd>
                  </dl>
                  <small>本次演练没有模型请求。查看历史样例请切换到第 8 轮（如有）。</small>
                </template>
                <template v-else-if="known">
                  <div class="row">
                    <strong>末次占用 · 62%</strong><span class="grow" />124,000 / 200,000 tokens
                  </div>
                  <meter min="0" max="100" value="62" aria-label="末次占用 62%" />
                  <dl>
                    <dt>当时模式</dt>
                    <dd>自动 · 第 8 轮结束时</dd>
                    <dt>历史</dt>
                    <dd>原生续接 · 已有常驻内容未重复加入</dd>
                    <dt>动态选入</dt>
                    <dd>个人 1 条 · 工程 1 条 · 引用未核实</dd>
                    <dt>工具结果</dt>
                    <dd>已收起 8 项，取回 2 次，合并 3 次</dd>
                    <dt>整理收益</dt>
                    <dd>缺少整理前读数，暂无法核对</dd>
                  </dl>
                  <div class="divider" />
                  <h2>动态选入依据</h2>
                  <div class="row evidence trace-memory">
                    <Brain /><span class="grow"
                      >{{ initial.title }}<small>个人记忆 · 专题命中「联系人」· 版本 1</small></span
                    >
                    <Button v-if="tracedMemory" variant="link" @click="show(tracedMemory)">查看记忆</Button>
                    <Button
                      v-if="canIgnore"
                      variant="outline"
                      @click="initialSkipped ? unskip(initial.id) : skipCurrent(tracedMemory)"
                      >{{ initialSkipped ? '移除忽略' : '下一轮忽略' }}</Button><small v-else
                      >当前不可忽略</small
                    >
                  </div>
                  <div class="row evidence">
                    <FileText /><span
                      >联系人分配须核对归属<small>工程事实 · 专题命中「分配」· 版本 1</small></span
                    >
                  </div>
                </template>
                <div class="empty" v-else>
                  <Clock3 />{{ temp || fresh ? '暂无宿主读数' : '第 7 轮 · 未采集占用与选入明细' }}
                </div>
              </section>
              <section class="panel detail">
                <div class="row">
                  <h2>下一轮</h2>
                  <span class="grow" /><b class="good">{{ currentMode }}</b>
                </div>
                <p class="callout">
                  {{
                    temp
                      ? '仅保留本话题内的交流。聊天记录可回看，不读长期记忆、不生成候选。'
                      : mode === '精简'
                        ? '保留目标、决定和必要回执。不自动加载动态专题、近期简报或其他话题。'
                        : '按当前工程和权限自动选择材料，优先续接可用会话。'
                  }}
                </p>
                <dl>
                  <dt>个人记忆</dt>
                  <dd>{{ temp || !pref.read ? '关闭' : mode === '精简' ? '仅适用常驻项' : '按需使用' }}</dd>
                  <dt>可参与选择</dt>
                  <dd>
                    {{ staleIgnore && !temp ? '待核对排除项' : '个人 ' + remaining + ' 条 · ' + reason }}
                  </dd>
                  <dt>工程资料</dt>
                  <dd>{{ temp ? '不自动使用' : skipDynamic ? '常驻事实，其他仅主动查' : '按需使用' }}</dd>
                  <dt>近期简报</dt>
                  <dd>{{ skipDynamic || ignored || !brief[who] ? '不自动带入' : '新会话按需使用' }}</dd>
                  <dt>生成候选</dt>
                  <dd>{{ canReview ? '允许，需确认' : '关闭' }}</dd>
                </dl>
                <div v-if="ignored && !temp" class="warn">
                  <strong v-if="staleIgnore" role="alert">排除项已变化，草稿保留。发送前请核对。</strong>
                  <span v-else>仅下一轮重建，跳过自动历史恢复和近期简报。</span>
                  <div v-for="i in skipped" :key="i.id" class="row skip">
                    <span class="grow">{{ i.row?.title || '原项已不可用' }}</span>
                    <Button v-if="i.stale && i.row" variant="outline" @click="recheck(i.id)"
                      >核对新版本</Button
                    >
                    <Button variant="link" @click="unskip(i.id)">{{
                      i.stale ? '移除排除项' : '移除忽略'
                    }}</Button>
                  </div>
                </div>
                <small v-if="mode === '精简' && !temp"
                  >首次收窄范围可能重建。实际消耗需结合后续调用核对。</small
                >
                <small v-if="last && !temp" class="muted">上次模拟 · {{ last }}</small>
                <p v-for="(m, i) in temp ? isolated : []" :key="i" class="callout">{{ m }}</p>
                <div class="row">
                  <Label class="grow" for="draft">模拟草稿</Label
                  ><Button
                    v-if="!temp"
                    variant="outline"
                    :disabled="staleIgnore || !editorText.trim()"
                    @click="checkDraft()"
                    ><ScanSearch />检查草稿</Button
                  >
                </div>
                <Textarea id="draft" v-model="editorText" placeholder="输入一条消息，演练本轮行为" />
                <div class="row">
                  <Button v-if="!temp && !fresh" variant="outline" @click="modal = '整理交接'"
                    >整理交接</Button
                  ><span class="grow" /><Button
                    class="primary"
                    :disabled="!editorText.trim() || (!temp && staleIgnore)"
                    @click="send"
                    >模拟发送<ArrowUp
                  /></Button>
                </div>
              </section>
            </div>
          </template>
        </template>
        <div v-else class="columns manage">
          <section class="panel detail">
            <h2>{{ shared ? '频道范围' : who + ' · 个人记忆' }}</h2>
            <p v-if="shared" class="callout">
              频道仅使用获准的工程共享资料。个人记忆设置仅在助手单聊中提供。
            </p>
            <template v-else>
              <p class="muted">适用于本助手在各工程的普通单聊。临时话题始终关闭两项。</p>
              <div class="option">
                <Checkbox
                  id="read"
                  :model-value="pref.read"
                  @update:model-value="
                    (v) => {
                      if (v) pref.read = true
                      else modal = '关闭个人记忆读取'
                    }
                  "
                />
                <div>
                  <Label for="read">使用已有个人记忆</Label
                  ><small>不影响工程共享事实、手选历史和近期工作简报。</small>
                </div>
              </div>
              <div class="option">
                <Checkbox
                  id="write"
                  :model-value="pref.write"
                  @update:model-value="
                    (v) => {
                      pref.write = !!v
                      message = '候选设置已更新，已有候选保留'
                    }
                  "
                />
                <div>
                  <Label for="write">允许生成个人候选</Label
                  ><small>仅允许提出待审建议，不会启动定时提炼。</small>
                </div>
              </div>
              <div class="option">
                <Checkbox id="brief" v-model="brief[who]" />
                <div>
                  <Label for="brief">新会话使用最近 48 小时的工作简报</Label>
                  <small>只在自动模式且符合恢复条件时带入，不影响个人记忆开关。</small>
                </div>
              </div>
              <div class="row callout">
                <CircleCheck />{{ pref.read ? '允许读取' : '暂停读取' }} ·
                {{ pref.write ? '可生成待确认建议' : '不生成新候选' }}
              </div>
              <p v-if="pref.blocked" class="warn">受影响的旧话题已封闭。请在上下文页新建干净话题。</p>
              <Button v-if="owner" variant="outline" @click="page = '上下文'"
                >查看话题状态<ChevronRight
              /></Button>
            </template>
          </section>
          <section class="panel detail">
            <template v-if="!shared">
              <div class="row">
                <h2>个人记忆容量</h2>
                <span class="grow" /><Button variant="link" @click="modal = '计数说明'">如何计算</Button>
              </div>
              <div class="capacity">
                <div class="row">
                  <strong>助手各工程</strong><span class="grow" />{{ usage.count }} / 64 条
                </div>
                <meter min="0" max="64" :value="usage.count" aria-label="个人记忆名额" />
                <div class="row">
                  <strong>当前工程常驻</strong><span class="grow" />{{ usage.lines }} / 200 行 ·
                  {{ usage.bytes }} / 24,576 字节
                </div>
                <meter
                  min="0"
                  max="100"
                  :value="100 * Math.max(usage.lines / 200, usage.bytes / 24576)"
                  aria-label="当前工程常驻容量"
                />
                <small>{{
                  usage.warning
                    ? '已达预警线，建议将低频项改为相关时使用。'
                    : '含助手通用和本工程私用，不含共享资料。'
                }}</small>
              </div>
              <div class="row shortcuts">
                <Button variant="outline" @click="inspectGroup('个人记忆', always)">查看常驻项</Button>
                <Button v-if="pending.length" class="primary" @click="inspectGroup('待确认')"
                  ><ClipboardList />处理待确认 · {{ pending.length }}</Button
                >
              </div>
              <div class="divider" />
            </template>
            <h2>维护与检索</h2>
            <dl>
              <dt>基础检索</dt>
              <dd class="good">本机可用</dd>
              <dt>语义增强</dt>
              <dd>当前工程未启用</dd>
              <template v-if="!shared"
                ><dt>待确认</dt>
                <dd>{{ scope.filter((r) => r.state === '待确认').length }} 条</dd></template
              >
            </dl>
            <small>基础搜索始终可用。增强检索是可选能力，相关线索不会自动成为回答依据。</small>
            <template v-if="owner">
              <div class="divider" />
              <strong>按需使用 AI</strong>
              <p class="muted">实际使用将调用模型。此处仅演示，不发送数据。</p>
              <Button variant="outline" :disabled="!canDistill" @click="modal = '从对话提炼'"
                ><Sparkles />从对话提炼 · 调用模型</Button
              >
              <Button variant="outline" :disabled="!pref.read || temp" @click="modal = '记忆体检'"
                ><Sparkles />记忆体检 · 调用模型</Button
              >
              <small v-if="!canDistill">{{
                !pref.write
                  ? '已关闭生成候选'
                  : temp
                    ? '临时话题不可提炼'
                    : pref.blocked
                      ? '旧话题已封闭'
                      : '本话题暂无可提炼的用户输入'
              }}</small></template
            >
          </section>
        </div>
      </main>
    </div>
  </div>

  <Dialog
    :open="!!modal"
    @update:open="
      (v) => {
        if (!v) modal = ''
      }
    "
  >
    <DialogContent class="box" :class="{ wide: isTrial }"
      ><DialogTitle>{{ modal }}</DialogTitle>
      <DialogDescription>{{
        modal === '新建临时话题'
          ? '原草稿和附件留在当前话题，临时聊天记录仍可回看。'
          : modal === '关闭个人记忆读取'
            ? '此助手在各工程已受影响的单聊将封闭。恢复读取也不会解封。'
            : modal === '归档记忆'
              ? '归档后不再用于后续召回。受影响的旧会话可能需要重建。'
              : modal === '整理交接'
                ? '预填内容可直接核对，历史授权不会转移。'
                : '本地演示 · 更改只在本次页面中生效'
      }}</DialogDescription>
      <CheckDraft
        v-if="isTrial && canCheck"
        :scope="scope"
        :mode="mode"
        :read="pref.read"
        :draft="text"
        :skip="skipped.map((x) => x.id)"
        :focus="checking"
        @view="follow"
        @ignore="skipCurrent"
      />
      <div v-if="modal === '计数说明' && !shared" class="gloss">
        <strong>列表 {{ shown.length }} 条</strong>
        <p>按当前工程和筛选显示，含共享资料、待确认及停用项。</p>
        <strong>助手各工程 · 已保存 {{ personal.length }} 条</strong>
        <p>
          本人有权查看的个人记录，含归档和被替代的历史。有效
          {{ active.length }} 条，仍需按工程、设置和模式判断。
        </p>
        <strong>占用名额 {{ usage.count }} / 64 条</strong>
        <p>已保存且未归档的个人条目，待复核仍占名额，候选不占。</p>
        <strong>当前工程常驻 {{ usage.pinned.length }} 条</strong>
        <p>
          按通用与本工程私用合计，行数或字节达到 80% 时提示。改成相关时使用可减轻常驻容量，不会腾出条目名额。
        </p>
        <p class="callout">当前适用表示可以参与选择。实际带入内容请查看「上下文」中的历史轮次。</p>
      </div>
      <template v-if="draft && ['新增记忆', '编辑记忆'].includes(modal)">
        <Label for="title">标题</Label
        ><Input
          id="title"
          :aria-invalid="!!err && !draft.title.trim()"
          :aria-describedby="err ? 'edit-error' : undefined"
          v-model="draft.title"
          size="lg"
        />
        <Label for="body">内容</Label
        ><Textarea
          id="body"
          :aria-invalid="!!err && !draft.body.trim()"
          :aria-describedby="err ? 'edit-error' : undefined"
          v-model="draft.body"
        />
        <div class="row">
          适用范围<Choice label="适用范围" v-model="draft.scope" :items="['工程私用', '助手通用']" />
        </div>
        <template v-if="draft.scope !== editOrigin"
          ><div class="row warn">
            <Checkbox id="scope-ok" v-model="pendingScope" /><Label for="scope-ok">{{
              draft.scope === '助手通用'
                ? '允许本助手在其他工程使用这条内容'
                : '将使用范围收窄到 ' + project + '，原话题可能需要重建'
            }}</Label>
          </div></template
        >
        <div class="row">
          使用方式<Choice label="使用方式" v-model="draft.use" :items="[always, relevant]" />
        </div>
        <small
          :class="{
            wait: [...draft.body.trim()].length > 500 || draft.body.trim().split(/\r?\n/).length > 4,
          }"
          >内容 {{ [...draft.body.trim()].length }} / 500 字 · 最多 4 行。{{
            draft.use === always ? '占用常驻容量，仍受范围限制。' : '仅匹配时参与选择。'
          }}</small
        >
        <template v-if="draft.use === relevant">
          <Label for="topic">专题</Label
          ><Input id="topic" v-model="draft.topic" placeholder="留空时使用标题" size="lg" />
          <small v-if="draft.scope !== editOrigin && rows.some((x) => x.id === draft?.id)"
            >更改范围后，会清除旧别名、路径与来源关联。受影响的旧单聊需重新开始。</small
          >
          <template v-else>
            <Label for="aliases">别名（选填）</Label
            ><Input id="aliases" v-model="draft.aliases" size="lg" placeholder="例如 通讯录，客户列表" />
            <Label for="paths">路径前缀（选填）</Label
            ><Input id="paths" v-model="draft.paths" size="lg" placeholder="例如 src/views/contacts" />
            <small>多项用逗号分开。别名和路径至少 2 个字符才会匹配。</small>
          </template>
        </template>
        <small v-else-if="draft.scope !== editOrigin && rows.some((x) => x.id === draft?.id)"
          >更改范围会清除旧别名、路径与来源关联。受影响的旧单聊需重新开始。</small
        >
        <p v-if="err" id="edit-error" role="alert" class="warn">{{ err }}</p>
      </template>
      <p v-else-if="modal === '查看来源' && current" class="callout">
        {{ current.source }}<br />{{ sourceText
        }}<small v-if="current.version > 1">来源摘录保留原样，当前内容见记忆详情。</small>
      </p>
      <p v-else-if="modal === '离开临时话题'">
        临时草稿尚未发送。取消可继续编辑，放弃只清除这段草稿，已发送记录仍可回看。
      </p>
      <p v-else-if="modal === '重选排除项' && liveInitial" class="callout">
        版本 {{ liveInitial.version }} · {{ liveInitial.title }}<br />{{ liveInitial.body }}
      </p>
      <p v-else-if="modal === '新建临时话题'">
        不带入历史话题和长期记忆，不能跨话题检索或提炼。工程权限仍然有效。
      </p>
      <p v-else-if="modal === '关闭个人记忆读取'">
        关闭后请新建干净话题。是否允许生成个人候选仍由另一个开关控制。
      </p>
      <p v-else-if="modal === '归档记忆'">{{ current?.title }}</p>
      <template v-else-if="modal === '整理交接'">
        <Button variant="outline" @click="modal = '仅预填事实'">仅预填事实 · 不调用模型</Button>
        <Button variant="outline" @click="modal = '生成摘要'">AI 生成摘要 · 调用模型</Button></template
      >
      <p v-else-if="modal === '仅预填事实'" class="callout">
        目标 · 核对联系人列表<br />已有依据 · 第 8 轮<br />下一步 · 检查窄屏显示<br />原始来源可回查，未携带审批。
      </p>
      <p v-else-if="modal === '从对话提炼'">
        将从「{{ learnFrom?.label }}」生成待审建议。实际操作会调用模型。<small class="callout">{{
          learnFrom?.body
        }}</small>
      </p>
      <p v-else-if="modal === '记忆体检' || modal === '生成摘要'">
        实际操作会调用模型。可演练失败后保留原件。
      </p>
      <div class="row footer">
        <Button variant="outline" @click="modal = ''">{{
          isTrial || ['计数说明', '查看来源', '仅预填事实'].includes(modal) ? '关闭' : '取消'
        }}</Button>
        <Button
          v-if="
            modal === '查看来源' &&
            current?.id === initial.id &&
            sourceAllowed &&
            owner &&
            !temp &&
            !pref.blocked &&
            !fresh
          "
          class="primary"
          @click="goToOrigin"
          >查看第 8 轮</Button
        >
        <Button v-if="['新增记忆', '编辑记忆'].includes(modal)" class="primary" @click="save">保存</Button>
        <Button v-if="modal === '离开临时话题'" variant="destructive" @click="exitTemp(true)"
          >放弃临时草稿并返回</Button
        >
        <Button v-if="modal === '新建临时话题'" class="primary" @click="beginTemp">确认新建</Button>
        <Button v-if="modal === '关闭个人记忆读取'" variant="destructive" @click="pause">确认关闭</Button>
        <Button v-if="modal === '归档记忆' && current" class="primary" @click="archive(current)"
          >确认归档</Button
        >
        <Button
          v-if="modal === '重选排除项'"
          class="primary"
          @click="
            () => {
              skipCurrent(liveInitial)
              modal = ''
            }
          "
          >忽略此版本</Button
        >
        <Button v-if="modal === '从对话提炼'" class="primary" @click="propose">模拟生成候选</Button>
        <Button
          v-if="modal === '记忆体检' || modal === '生成摘要'"
          class="primary"
          @click="
            () => {
              modal = ''
              message = '模拟请求失败，原件未修改。未产生结果，可再次尝试。'
            }
          "
          >模拟失败</Button
        >
      </div></DialogContent
    ></Dialog
  >
</template>

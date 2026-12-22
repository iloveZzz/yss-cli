<script setup lang="ts">
import { computed, h, nextTick, onErrorCaptured, ref, watch } from 'vue'
import { Button as B } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import MarkdownReading from '@/components/MarkdownReading.vue'
import {
  Files,
  PanelRightClose,
  PanelRightOpen,
  FileDiff,
  ChevronDown,
  Search,
  ArrowLeft,
  Columns2,
  AlignJustify,
  Maximize2,
  Minimize2,
  Copy,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderGit2,
  X,
  AlertCircle,
  FileText,
  FileCode2,
  Coffee,
  LockKeyhole,
  FileImage,
} from '@lucide/vue'
import { layoutWidth as viewport, scale } from '@/features/appearance'
import { totals, type Change, type Line, type Row } from '../schemas/turnChanges'
import { reading } from '../hooks/useBotReading'
import './turnChanges.css'

const props = defineProps<{
  files: Change[]
  latest: boolean
  running?: boolean
  visibleOnly?: boolean
  pause?: 'checking' | 'retry'
  member?: boolean
  prompt: string
  time: string
  refresh: () => Promise<boolean>
}>()
const emit = defineEmits<{ review: [open: boolean] }>()
const expanded = ref<boolean>()
const plainText = ref(false)
onErrorCaptured((_, instance) => {
  if (instance?.$options.__name !== 'MarkdownReading') return
  plainText.value = true
  return false
})
const visible = ref(false),
  full = ref(false),
  split = ref(false),
  menu = ref(false),
  width = ref(300)
const compact = computed(() => viewport.value < 900)
const hideDirectory = ref(false)
const drawerWidth = computed(() => compact.value || full.value ? viewport.value : viewport.value * 0.8)
// Reserve space for both line-number gutters and the diff before docking the 300px directory.
const maxDirectory = computed(() => Math.min(420, Math.floor(drawerWidth.value - 5 - (split.value ? 820 : 620))))
const canDock = computed(() => !compact.value && maxDirectory.value >= 300)
const docked = computed(() => canDock.value && !hideDirectory.value)
const sideWidth = computed(() => Math.min(width.value, Math.max(220, maxDirectory.value)))
const selected = ref(''),
  filter = ref(''),
  openDocs = ref<string[]>([]),
  folded = ref<string[]>([]),
  more = ref<string[]>([])
const pane = ref<HTMLElement>(),
  directory = ref<HTMLElement>(),
  returnTo = ref<HTMLElement>(),
  card = ref<HTMLElement>()
const copyHint = ref(''), copyFallback = ref('')
const recovery = ref<HTMLElement>()
const files = computed(() => props.files)
const later = computed(() => files.value.some(f => f.later))
const label = computed(() => props.visibleOnly ? '可见变更' : props.running ? '截至目前' : props.member ? '成员成果' : '本轮变更')
const grouped = (list: Change[]) =>
  Array.from(new Set(list.map((f) => f.group)), (group) => ({ group, items: list.filter((f) => f.group === group) }))
const groups = computed(() => grouped(files.value))
const summary = computed(() => totals(files.value))
const countLabel = computed(() =>
  files.value.length + ' 个文件' + (groups.value.length > 1 ? ' · ' + groups.value.length + ' 个工程' : ''),
)
const searching = computed(() => filter.value.trim().toLowerCase())
const matching = computed(() =>
  files.value.filter((f) => {
    const q = searching.value
    if (!q || f.id.toLowerCase().includes(q) || f.from?.toLowerCase().includes(q)) return true
    return (
      !f.unavailable &&
      f.rows.some((r) => !r.same && [r.left, r.right].some((l) => l?.value.toLowerCase().includes(q)))
    )
  }),
)
const allClosed = computed(() => matching.value.length > 0 && matching.value.every((f) => folded.value.includes(f.id)))
function toggle(list: string[], key: string, on: boolean) {
  if (on && !list.includes(key)) list.push(key)
  if (!on && list.includes(key)) list.splice(list.indexOf(key), 1)
}
function fileOpen(file: Change, on: boolean) {
  if (file.id === selected.value) readingRow = undefined
  toggle(folded.value, file.id, !on)
}
function toggleAll() {
  const on = allClosed.value
  matching.value.forEach((f) => fileOpen(f, on))
  nextTick(() => keepSelected())
}
function target(id: string) {
  return Array.from(pane.value?.querySelectorAll<HTMLElement>('.tc-file') ?? []).find((el) => el.dataset.key === id)
}
function mark(id: string) {
  selected.value = id
  const link = Array.from(directory.value?.querySelectorAll<HTMLElement>('.tc-link') ?? []).find(
    (el) => el.dataset.key === id,
  )
  if (link && directory.value) {
    const box = directory.value.getBoundingClientRect(),
      row = link.getBoundingClientRect()
    if (row.top < box.top + 32 * scale.value / 100 || row.bottom > box.bottom) {
      directory.value.scrollTop += (row.top - box.top) * 100 / scale.value - 45
    }
  }
}
// Wait for collapsibles and responsive layout to settle before reading positions.
let positioning = 0
// Reflow changes the height of every wrapped line above the reader.
let readingRow: string | undefined
function rememberRow(box: HTMLElement, file?: HTMLElement) {
  const header = file?.querySelector('.tc-filehead')
  if (!file || !header) return
  const bounds = box.getBoundingClientRect()
  if (file.getBoundingClientRect().top >= bounds.top) return
  const hit = document.elementFromPoint(bounds.left + 12, header.getBoundingClientRect().bottom + 1)
  const row = hit?.closest<HTMLElement>('[data-diff-row]')
  if (row && file.contains(row)) readingRow = row.dataset.diffRow
}
function keepSelected(restoreFocus = false, alignTop = false) {
  const id = selected.value
  if (!visible.value || menu.value) return
  if (!id) {
    if (restoreFocus) nextTick(() => document.getElementById('tc-search')?.focus())
    return
  }
  if (positioning) cancelAnimationFrame(positioning)
  positioning = requestAnimationFrame(() => {
    positioning = 0
    const box = pane.value
    const file = target(id)
    if (!visible.value || menu.value || !box || !file || id !== selected.value) return
    const { top, height } = box.getBoundingClientRect()
    const bounds = file.getBoundingClientRect()
    const needed = Math.min(bounds.height, height)
    const row = readingRow && file.querySelector(`[data-diff-row="${readingRow}"]`)
    const header = file.querySelector('.tc-filehead')
    if (!alignTop && row && header) {
      box.scrollTop += (row.getBoundingClientRect().top - top - header.getBoundingClientRect().height) * 100 / scale.value
    } else if (alignTop || bounds.bottom < top + 44 || bounds.top + needed > top + height + 1) {
      box.scrollTop += (bounds.top - top) * 100 / scale.value
    }
    mark(id)
    if (restoreFocus) focusTitle(id)
  })
}
function focusTitle(id: string) {
  target(id)?.querySelector<HTMLElement>('.tc-title')?.focus({ preventScroll: true })
}
function scroll() {
  const box = pane.value
  if (!box || positioning || menu.value) return
  const { top, bottom } = box.getBoundingClientRect()
  const prev = target(selected.value)?.getBoundingClientRect()
  readingRow = undefined
  if (prev && prev.top >= top - 1 && prev.top < bottom - 42) return
  const item = Array.from(box.querySelectorAll<HTMLElement>('.tc-file')).find(
    (el) => el.getBoundingClientRect().bottom > top + 28,
  )
  if (item?.dataset.key && item.dataset.key !== selected.value) mark(item.dataset.key)
  rememberRow(box, item)
}
async function jump(file: Change, focus = true) {
  readingRow = undefined
  menu.value = false
  fileOpen(file, true)
  await nextTick()
  const el = target(file.id)
  if (!pane.value || !el) return
  mark(file.id)
  pane.value.scrollTop += (el.getBoundingClientRect().top - pane.value.getBoundingClientRect().top) * 100 / scale.value
  if (focus) focusTitle(file.id)
  keepSelected(false, true)
}
let originScroll = 0
function documentAction(file: Change) {
  if (file.unavailable || !/\.(?:md|markdown|mdx|txt)$/i.test(file.name)) return ''
  return file.kind === '删除' ? '删除前正文' : '查看正文'
}
async function review(file: Change, event: MouseEvent, readDocument = false) {
  const origin = event.currentTarget as HTMLElement
  if (!await allowed(file)) return
  returnTo.value = origin
  originScroll = card.value?.querySelector('.tc-list')?.scrollTop ?? 0
  selected.value = file.id
  limits.value = {}
  filter.value = ''
  menu.value = false
  full.value = false
  hideDirectory.value = false
  split.value = false
  folded.value = []
  const current = files.value.find(item => item.receipt === file.receipt && item.id === file.id)
  openDocs.value = readDocument && current && documentAction(current) ? [current.id] : []
  more.value = []
  copyHint.value = ''
  copyFallback.value = ''
  visible.value = true
}
function loaded(e: Event) {
  e.preventDefault()
  const current = files.value.find((f) => f.id === selected.value)
  if (current) void jump(current)
}
function back(e: Event) {
  e.preventDefault()
  if (visible.value) return
  // An interrupted read remounts the list. Restore the original row if it is still permitted.
  const origin = returnTo.value
  const list = card.value?.querySelector('.tc-list')
  if (list) list.scrollTop = originScroll
  const row = origin?.classList.contains('tc-row')
    ? Array.from(list?.querySelectorAll<HTMLElement>('.tc-row') ?? []).find(el => el.dataset.receipt === origin.dataset.receipt)
    : undefined
  const fallback = row ?? card.value?.querySelector<HTMLElement>('.tc-review') ?? card.value
  const trigger = origin?.isConnected ? origin : fallback
  trigger?.focus({ preventScroll: true })
  returnTo.value = undefined
}
function escape(e: KeyboardEvent) {
  if (e.isComposing) {
    e.preventDefault()
    return
  }
  if (menu.value) {
    e.preventDefault()
    menu.value = false
    nextTick(() => document.getElementById('tc-picker')?.focus())
  } else if (filter.value) {
    e.preventDefault()
    filter.value = ''
    nextTick(() => document.getElementById('tc-search')?.focus())
  }
}
function showMenu() {
  menu.value = !menu.value
  if (menu.value)
    nextTick(() => {
      const nav = directory.value
      ;(
        nav?.querySelector<HTMLElement>('[aria-current="true"]') ?? nav?.querySelector<HTMLElement>('.tc-link')
      )?.focus()
    })
}
watch([compact, canDock, docked, split, full, sideWidth, viewport, menu], ([small, available], [wasSmall, wasAvailable]) => {
  if (!visible.value) return
  const active = document.activeElement
  const hidden = (small !== wasSmall && !!active?.matches('[data-wide]')) ||
    (available !== wasAvailable && !!active?.matches('.tc-handle, #tc-picker, .tc-directory-toggle, .tc-link'))
  if (available !== wasAvailable) menu.value = false
  keepSelected(hidden)
})
watch(searching, () => {
  if (!visible.value || props.pause) return
  const first = matching.value.find(f => f.id === selected.value) ?? matching.value[0]
  if (first) void jump(first, false)
  else selected.value = ''
})
async function allowed(file: Change) {
  return await props.refresh() && files.value.some(item => item.receipt === file.receipt && item.id === file.id)
}
async function locate(file: Change) {
  if (await allowed(file) && visible.value) await jump(file)
}
async function showDoc(file: Change) {
  if (await allowed(file) && visible.value && files.value.some(f => f.id === file.id && !f.unavailable))
    toggle(openDocs.value, file.id, !openDocs.value.includes(file.id))
}
// Clear search, excerpts and copied paths as soon as a grant disappears.
watch([files, () => props.pause], ([now, pause], [old, previousPause]) => {
  if (!visible.value) return
  if (!pause && !previousPause && !old.some(f => !now.some(n =>
    n.receipt === f.receipt && n.id === f.id && (!n.unavailable || f.unavailable)))) return
  copyRequest++
  limits.value = {}
  filter.value = ''
  openDocs.value = []
  more.value = []
  folded.value = []
  copyFallback.value = ''
  copyHint.value = ''
  menu.value = false
  if (pause) {
    if (pause === 'retry') nextTick(() => recovery.value?.querySelector('button')?.focus())
    return
  }
  if (!now.length) visible.value = false
  else void jump(now.find(f => f.id === selected.value) ?? now[0])
})
function clearSearch() {
  filter.value = ''
  nextTick(() => document.getElementById('tc-search')?.focus())
}
function resize(e: PointerEvent) {
  const bar = e.currentTarget as HTMLElement
  bar.setPointerCapture(e.pointerId)
  const x = e.clientX,
    n = sideWidth.value
  bar.onpointermove = (ev) => {
    width.value = Math.max(220, Math.min(maxDirectory.value, n + (x - ev.clientX) * 100 / scale.value))
  }
  bar.onlostpointercapture = () => {
    bar.onpointermove = null
  }
}
let copyRequest = 0
const copyButton = ref<HTMLElement>()
async function copy(file: Change) {
  if (!await allowed(file) || !visible.value) return
  const request = ++copyRequest
  copyButton.value = document.activeElement as HTMLElement
  copyHint.value = ''
  copyFallback.value = ''
  try {
    await navigator.clipboard.writeText(file.path)
    if (request === copyRequest && visible.value) copyHint.value = '已复制相对路径'
  } catch {
    if (request === copyRequest && visible.value) {
      copyFallback.value = file.path
      copyHint.value = '请选中下方相对路径手动复制'
    }
  }
  await nextTick()
  if (request === copyRequest && copyHint.value) {
    controls.value?.querySelector('.tc-copy')?.scrollIntoView({ block: 'nearest' })
  }
}
const controls = ref<HTMLElement>()
watch(visible, (open) => {
  emit('review', open)
  if (!open) {
    copyRequest++
    cancelAnimationFrame(positioning)
    positioning = 0
    readingRow = undefined
  }
})
const Stats = ({ n }: { n: { add: number; del: number } }) =>
  !n.add && !n.del
    ? h('span', { class: 'tc-stats tc-zero' }, '0 行')
    : h('span', { class: 'tc-stats' }, [
        n.add || !n.del ? h('span', { class: 'tc-pos' }, '+' + n.add) : null,
        n.del ? h('span', { class: 'tc-neg' }, '−' + n.del) : null,
      ])
const TypeIcon = ({ file }: { file: Change }) => {
  const ext = file.name.split('.').at(-1)!.toLowerCase().replace(/[^a-z0-9]/g, '')
  const label: Record<string, string> = { ts: 'TS', vue: 'V', md: 'M↓', yml: 'Y', json: '{}' }
  return h(
    'span',
    { class: 'tc-icon tc-' + ext, 'aria-hidden': 'true' },
    Object.hasOwn(label, ext) ? label[ext] : h(ext === 'java' ? Coffee : ext === 'png' ? FileImage : FileCode2),
  )
}
const Code = ({ line }: { line: Line }) =>
  h('code', {}, [
    line.n === 1 && line.value.startsWith('\uFEFF') ? h('small', { class: 'tc-bom' }, 'BOM') : null,
    line.parts?.map((p) => (p.changed ? h('mark', {}, p.value) : p.value)) ?? line.value,
    line.ending ? h('small', { class: 'tc-ending' }, line.ending) : null,
  ])
function gapKey(f: Change, r: Row) {
  return f.id + '#' + r.gap?.[0].left?.n
}
// Keep large additions readable without mounting thousands of lines at once.
const pageSize = 500
const limits = ref<Record<string, number>>({})
function limit(f: Change) {
  return limits.value[f.id] ?? pageSize
}
function rowCount(f: Change) {
  return f.rows.reduce((count, r) =>
    count + (r.gap && more.value.includes(gapKey(f, r)) ? r.gap.length : 1), 0)
}
function displayRows(f: Change) {
  const result: Row[] = []
  const max = limit(f)
  for (const row of f.rows) {
    if (result.length >= max) break
    if (row.gap && more.value.includes(gapKey(f, row))) result.push(...row.gap.slice(0, max - result.length))
    else result.push(row)
  }
  return result
}
function hideCopy() {
  copyHint.value = ''
  copyFallback.value = ''
  if (copyButton.value?.isConnected) copyButton.value.focus()
  else document.getElementById('tc-search')?.focus()
}
async function reloadFile(f: Change) {
  await props.refresh()
  await nextTick()
  focusTitle(f.id)
}
async function changeContext(f: Change, row?: Row) {
  readingRow = undefined
  if (row) toggle(more.value, gapKey(f, row), true)
  else more.value = more.value.filter((key) => !key.startsWith(f.id + '#'))
  await nextTick()
  const button = target(f.id)?.querySelector<HTMLElement>('.tc-gap')
  if (button) button.focus()
  else focusTitle(f.id)
}
</script>
<template>
  <div ref="card" tabindex="-1" class="tc-anchor">
    <Collapsible v-if="files.length" class="tc-card" :open="expanded ?? latest" @update:open="expanded = $event">
      <div class="tc-bar">
        <CollapsibleTrigger as-child>
          <B variant="ghost" class="tc-toggle"
            ><ChevronDown /><strong>{{ label }}</strong>
            <span>{{ countLabel }}</span>
            <Stats v-if="summary.count" :n="summary" />
            <small v-if="summary.count && summary.count < files.length">行数仅计 {{ summary.count }} 项</small>
          </B>
        </CollapsibleTrigger>
        <B variant="outline" size="sm" class="tc-review" @click="review(files[0], $event)"
          ><FileDiff />{{ member ? '审阅来源' : '审阅变更' }}</B
        >
      </div>
      <CollapsibleContent class="tc-list" tabindex="0" role="region" aria-label="变更文件清单">
        <template v-for="g in groups" :key="g.group">
          <div class="tc-group">
            <FolderGit2 />{{ g.group }}<span>· {{ g.items.length }} 个文件</span>
          </div>
          <B
            v-for="f in g.items"
            :key="f.receipt"
            :data-receipt="f.receipt"
            class="tc-row"
            variant="ghost"
            :title="f.id"
            :aria-label="
              (documentAction(f) || '审阅变更') + '，' + f.kind +
              ' ' +
              f.id +
              (f.unavailable ? '，' + f.unavailable : '，新增 ' + f.add + ' 行，删除 ' + f.del + ' 行')
            "
            @click="review(f, $event, !!documentAction(f))"
          >
            <TypeIcon :file="f" /><span class="tc-identity"
              ><b>{{ f.name }}</b
              ><small>{{ f.from ? '原名 ' + f.from : f.dir }}</small></span
            >
            <span :class="['tc-kind', { 'tc-pos': f.kind === '新增', 'tc-neg': f.kind === '删除' }]">
              <template v-if="documentAction(f)">{{ documentAction(f) }} · </template>{{ f.kind }}
            </span>
            <span v-if="f.unavailable" class="tc-reason">{{ f.unavailable.split('，')[0] }}</span>
            <Stats v-else :n="f" />
          </B>
        </template>
      </CollapsibleContent>
      <div v-if="later" class="tc-warning" role="status"><AlertCircle />文件随后已修改 · 此处保留原轮版本</div>
      <div v-if="visibleOnly" class="tc-warning" role="status"><LockKeyhole />仅显示当前允许查看的文件。</div>
    </Collapsible>
    <div v-else-if="visibleOnly" role="status" class="tc-warning"><LockKeyhole />当前权限下无法展示本轮文件。</div>
    <Sheet v-model:open="visible">
      <SheetContent
        side="right"
        :layer-z-index="90"
        class="tc-workspace"
        :data-full="compact || full"
        :data-reading="reading"
        :style="{ '--tc-side': sideWidth + 'px' }"
        :show-close-button="false"
        @open-auto-focus="loaded"
        @close-auto-focus="back"
        @escape-key-down="escape"
      >
        <SheetDescription class="sr-only"
          >只读审阅当轮变更，按 Escape 退出。只显示本轮保存的版本。</SheetDescription
        >
        <header class="tc-head">
          <B variant="ghost" size="sm" @click="visible = false"><ArrowLeft />返回对话</B>
          <span class="tc-tag"
            >{{ label }} ·
            {{ time }}</span
          >
          <SheetTitle class="tc-prompt" :title="visibleOnly || pause ? undefined : prompt">{{ pause ? '审阅变更' : visibleOnly ? '仅展示当前可见范围' : prompt }}</SheetTitle>
          <span v-if="!pause" class="tc-count">{{ countLabel }}</span>
          <Stats v-if="summary.count" :n="summary" />
          <small v-if="summary.count && summary.count < files.length">仅计 {{ summary.count }} 项</small>
          <B
            v-if="!compact"
            variant="ghost"
            size="icon-sm"
            data-wide
            :aria-label="full ? '还原窗口' : '最大化'"
            :title="full ? '还原窗口' : '最大化'"
            @click="full = !full"
            ><Minimize2 v-if="full" /><Maximize2 v-else
          /></B>
        </header>
        <div v-if="pause" ref="recovery" class="tc-empty" role="status">
          <template v-if="pause === 'retry'">
            <AlertCircle />暂时无法读取原轮版本
            <B variant="outline" size="sm" @click="refresh()">重新读取</B>
          </template>
          <template v-else>正在核对当前可见范围…</template>
        </div>
        <div v-else ref="controls" class="tc-controls">
          <div class="tc-tools">
            <B v-if="!canDock" id="tc-picker" aria-controls="tc-index" variant="outline" size="sm" :aria-expanded="menu" @click="showMenu"
              ><Files />文件<ChevronDown
            /></B>
            <div class="tc-find">
              <Search /><Input
                id="tc-search"
                v-model="filter"
                placeholder="搜索文件、路径或变更内容"
                aria-label="搜索文件、路径或变更内容"
              />
              <B v-if="filter" variant="ghost" size="icon-xs" aria-label="清除搜索" @click="clearSearch"><X /></B>
            </div>
            <span v-if="searching" role="status">{{ matching.length }} 个匹配文件</span>
            <span class="tc-space" />
            <B variant="ghost" size="sm" :disabled="!matching.length" @click="toggleAll"
              ><ChevronsUpDown v-if="allClosed" /><ChevronsDownUp v-else />{{ allClosed ? '全部展开' : '全部折叠' }}</B
            >
            <B v-if="!compact" data-wide variant="ghost" size="sm" :aria-pressed="split" @click="split = !split"
              ><AlignJustify v-if="split" /><Columns2 v-else />{{ split ? '单栏显示' : '并排比较' }}</B
            >
            <B v-if="canDock" class="tc-directory-toggle" aria-controls="tc-index" variant="ghost" size="icon-sm"
              :aria-expanded="docked" :title="docked ? '收起文件目录' : '展开文件目录'"
              :aria-label="docked ? '收起文件目录' : '展开文件目录'" @click="hideDirectory = !hideDirectory">
              <PanelRightClose v-if="docked" /><PanelRightOpen v-else />
            </B>
          </div>
          <div v-if="copyHint" class="tc-copy" role="status">
            {{ copyHint }} <code v-if="copyFallback">{{ copyFallback }}</code><B
              variant="ghost"
              size="icon-xs"
              aria-label="关闭复制提示"
              @click="hideCopy"
              ><X
            /></B>
          </div>
        </div>
        <div v-if="!pause" class="tc-body">
          <div
            v-show="!menu"
            ref="pane"
            class="tc-patches"
            role="region"
            aria-label="本轮文件差异"
            tabindex="0"
            @scroll.passive="scroll"
          >
            <div v-if="!matching.length" class="tc-empty">
              <Search />没有匹配文件<B variant="outline" size="sm" @click="clearSearch">清除条件</B>
            </div>
            <Collapsible
              class="tc-file"
              v-for="f in matching"
              :key="f.id"
              :data-key="f.id"
              :open="!folded.includes(f.id)"
              @update:open="fileOpen(f, $event)"
            >
              <div class="tc-filehead">
                <CollapsibleTrigger as-child>
                  <B class="tc-title" variant="ghost" :aria-label="f.id"
                    ><ChevronDown /><TypeIcon :file="f" />
                    <span class="tc-identity"
                      ><b>{{ f.name }}</b
                      ><small>{{ [f.group, f.dir].filter(Boolean).join(' / ') }}</small></span
                    >
                    <span class="tc-kind">{{ f.kind }}</span><Stats v-if="!f.unavailable" :n="f" />
                  </B>
                </CollapsibleTrigger>
                <B
                  v-if="!f.unavailable && !folded.includes(f.id)"
                  variant="ghost"
                  size="sm"
                  @click="showDoc(f)"
                >
                  <FileText />{{ openDocs.includes(f.id) ? '查看差异' : f.kind === '删除' ? '删除前正文' : '查看正文' }}
                </B>
                <B variant="ghost" size="icon-sm" title="复制相对路径" :aria-label="'复制路径 ' + f.id" @click="copy(f)"
                  ><Copy
                /></B>
              </div>
              <CollapsibleContent>
                <div v-if="f.candidate" class="tc-note">{{ f.candidate }} · 仅审阅该轮版本</div>
                <div v-if="f.later" class="tc-note">随后有变化，当前显示原轮版本</div>
                <div v-if="f.from" class="tc-note">{{ f.from }} → {{ f.path }}{{ !f.unavailable && !f.add && !f.del ? ' · 内容一致' : '' }}</div>
                <div v-if="f.unavailable" class="tc-note"><AlertCircle />{{ f.unavailable }}
                  <B variant="outline" size="sm" @click="reloadFile(f)">重新读取</B>
                </div>
                <article v-else-if="openDocs.includes(f.id)" class="tc-doc bot-document">
                  <small>{{ f.kind === '删除' ? '删除前' : '当轮结果' }} · {{ f.path }}</small>
                  <MarkdownReading v-if="!plainText && /\.(md|markdown)$/i.test(f.name)" :source="f.after ?? f.before ?? ''" />
                  <pre v-else>{{ f.after ?? f.before }}</pre>
                </article>
                <div v-else-if="!f.from && !f.rows.length" class="tc-note">空文件 · 无文本行</div>
                <div v-else-if="!f.from || f.add || f.del" class="tc-diff" :class="{ 'tc-split': split && !compact }">
                  <B
                    v-if="f.rows.some((r) => r.gap && more.includes(gapKey(f, r)))"
                    variant="ghost"
                    class="tc-gap"
                    @click="changeContext(f)"
                    >收起未修改行</B
                  >
                  <template v-for="(r, j) in displayRows(f)" :key="j">
                    <B v-if="r.gap" variant="ghost" class="tc-gap" @click="changeContext(f, r)"
                      >展开 {{ r.gap.length }} 行上下文</B
                    >
                    <div v-else-if="split && !compact" class="tc-pair" :data-diff-row="j">
                      <div
                        v-for="(l, k) in [r.left, r.right]"
                        :key="k"
                        :class="['tc-line', !l ? 'tc-blank' : r.same ? '' : k ? 'tc-plus' : 'tc-minus']"
                      >
                        <template v-if="l"
                          ><span>{{ l.n }}</span
                          ><i>{{ r.same ? '' : k ? '+' : '−' }}</i
                          ><Code :line="l"
                        /></template>
                      </div>
                    </div>
                    <div v-else-if="r.same" class="tc-line" :data-diff-row="j">
                      <span>{{ r.left?.n }}</span><span>{{ r.right?.n }}</span
                      ><i /><Code v-if="r.left" :line="r.left" />
                    </div>
                    <template v-else>
                      <div v-if="r.left" class="tc-line tc-minus" :data-diff-row="j">
                        <span>{{ r.left.n }}</span><span /><i>−</i><Code :line="r.left" />
                      </div>
                      <div v-if="r.right" class="tc-line tc-plus" :data-diff-row="j">
                        <span /><span>{{ r.right.n }}</span
                        ><i>+</i><Code :line="r.right" />
                      </div>
                    </template>
                  </template>
                  <B v-if="rowCount(f) > limit(f)" variant="ghost" class="tc-gap" @click="limits[f.id] = limit(f) + pageSize">
                    继续显示 · 剩余 {{ rowCount(f) - limit(f) }} 行
                  </B>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
          <div
            v-if="docked"
            class="tc-handle"
            role="separator"
            tabindex="0"
            aria-label="文件目录宽度"
            aria-orientation="vertical"
            :aria-valuenow="sideWidth"
            :aria-valuemin="220"
            :aria-valuemax="maxDirectory"
            @pointerdown="resize"
            @keydown.left.prevent="width = Math.min(maxDirectory, sideWidth + 10)"
            @keydown.right.prevent="width = Math.max(220, sideWidth - 10)"
          />
          <nav v-show="docked || menu" id="tc-index" :data-picker="menu" ref="directory" class="tc-index" aria-label="文件目录">
            <div class="tc-directory">文件目录 · {{ matching.length }}</div>
            <div v-if="!matching.length" class="tc-note">没有匹配文件</div>
            <template v-for="g in grouped(matching)" :key="g.group">
              <div class="tc-group">
                <FolderGit2 />{{ g.group }}<span>· {{ g.items.length }}</span>
              </div>
              <B
                variant="ghost"
                v-for="f in g.items"
                :key="f.id"
                :data-key="f.id"
                class="tc-link"
                :aria-current="f.id === selected"
                :aria-label="'定位 ' + f.id"
                :title="f.id"
                @click="locate(f)"
              >
                <TypeIcon :file="f" /><span class="tc-identity"
                  ><b>{{ f.name }}</b
                  ><small v-if="g.items.some((other) => other !== f && other.name === f.name)">{{ f.dir }}</small></span
                >
                <Stats v-if="!f.unavailable" :n="f" />
              </B>
            </template>
          </nav>
        </div>
      </SheetContent>
    </Sheet>
  </div>
</template>

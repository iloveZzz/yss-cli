<script setup lang="ts">
import { layoutWidth as viewport, scale } from '@/features/appearance'
import { computed, ref, shallowRef, watch, nextTick, onBeforeUnmount } from 'vue'
import { useLocalStorage, useEventListener } from '@vueuse/core'
import { ChevronDown, ChevronUp, ChevronRight, ExternalLink, LockKeyhole, LocateFixed } from '@lucide/vue'
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { Button } from '@/components/ui/button'
import MarkdownReading from '@/components/MarkdownReading.vue'
import { errorMessage, loadSource } from '@/services/workbench'
import {
  loadSpecClauses,
  loadTeamSpecClauses,
  AUTHORITY_SOURCE_LABELS,
  DRIFT_LABELS,
  OQ_STATE_LABELS,
  type SpecClausesResponse,
} from '@/services/workbench-clauses'
import { status, type GlobalClause } from './clauseStatus'
const props = defineProps<{
  row: GlobalClause
  includeInactive: boolean
  link: string
  position: number
  total: number
  busy: boolean
  error: string
  trigger?: HTMLElement
}>()
const emit = defineEmits<{
  close: []
  move: [step: number]
  detail: [spec: string | null, team: string | null, id: string, dim: 'fr' | 'ac']
  locate: [spec: string, id: string, heading: string]
}>()
const body = ref<HTMLElement>()
const tab = ref('详情')
const related = ref('')
const projection = shallowRef<SpecClausesResponse>()
const message = ref('')
const source = ref('')
const retry = ref(0)
const team = computed(() => (props.row.kind === 'ac' ? props.row.teamSpecId : null))
const current = computed(() => {
  const doc = projection.value
  if (!doc) return
  const isAc = related.value ? props.row.kind === 'fr' : props.row.kind === 'ac'
  return (isAc ? doc.acs : doc.frs).find((x) => x.id === (related.value || props.row.id))
})
const ac = computed(() => (current.value && 'bucket' in current.value ? current.value : null))
const fr = computed(() => (current.value && 'acRefs' in current.value ? current.value : null))
const links = computed(() =>
  (ac.value?.frRefs ?? fr.value?.acRefs ?? []).map((id) => {
    const target = (ac.value ? projection.value?.frs : projection.value?.acs)?.find((x) => x.id === id)
    return { id, target }
  }),
)
function jump(id: string) {
  if (related.value && id !== props.row.id) {
    emit('detail', props.row.specId, team.value, id, ac.value ? 'fr' : 'ac')
    return
  }
  related.value = id === props.row.id ? '' : id
  tab.value = '详情'
  if (body.value) body.value.scrollTop = 0
}
watch(
  [() => props.row.key, retry],
  async (_, __, cleanup) => {
    const controller = new AbortController()
    cleanup(() => controller.abort())
    projection.value = undefined
    message.value = ''
    tab.value = '详情'
    related.value = props.link
    if (body.value) body.value.scrollTop = 0
    try {
      const doc = props.row.specId
        ? await loadSpecClauses(props.row.specId, { includeInactive: props.includeInactive }, controller.signal)
        : await loadTeamSpecClauses(team.value!, controller.signal)
      if (!controller.signal.aborted) projection.value = doc
    } catch (e) {
      if (!controller.signal.aborted) message.value = errorMessage(e)
    }
  },
  { immediate: true },
)
watch([tab, current], async (_, __, cleanup) => {
  source.value = ''
  const item = current.value
  if (tab.value !== '正文' || !props.row.specId || !item?.line) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  try {
    const doc = await loadSource(props.row.specId, controller.signal)
    if (controller.signal.aborted) return
    const line = doc.text.split(/\r?\n/)[item.line - 1]
    source.value = line && doc.digest === projection.value?.sourceDigest ? line : '正文已变化，请重新定位正文。'
  } catch (e) {
    if (!controller.signal.aborted) source.value = errorMessage(e)
  }
})
function restore() {
  if (props.trigger?.isConnected) props.trigger.focus({ preventScroll: true })
}
onBeforeUnmount(() => {
  nextTick(restore)
})
const preferredWidth = useLocalStorage('yss.workbench.clauses.drawerWidth', 0)
const minWidth = 460
const maxWidth = computed(() => Math.floor(viewport.value * 0.9))
const clamp = (w: number) => Math.min(maxWidth.value, Math.max(minWidth, Math.round(w)))
const drawerWidth = computed(() =>
  viewport.value <= 680
    ? viewport.value
    : clamp(preferredWidth.value || Math.max(640, Math.min(960, viewport.value * 0.48))),
)
const drag = ref<{ id: number; start: number; width: number } | null>(null)
function startResize(e: PointerEvent) {
  if (e.button !== 0 || drag.value) return
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  drag.value = { id: e.pointerId, start: e.clientX, width: drawerWidth.value }
}
function resize(e: PointerEvent) {
  if (drag.value?.id !== e.pointerId) return
  preferredWidth.value = clamp(drag.value.width + (drag.value.start - e.clientX) * 100 / scale.value)
}
function resizeKey(e: KeyboardEvent) {
  const widths: Record<string, number> = {
    ArrowLeft: drawerWidth.value + 24,
    ArrowRight: drawerWidth.value - 24,
    Home: minWidth,
    End: maxWidth.value,
    Enter: 0,
  }
  if (!Object.hasOwn(widths, e.key)) return
  e.preventDefault()
  preferredWidth.value = widths[e.key] ? clamp(widths[e.key]) : 0
}
useEventListener(window, 'blur', () => (drag.value = null))
watch(viewport, () => {
  drag.value = null
})
const dialogOpen = shallowRef(true)
</script>
<template>
  <Sheet v-model:open="dialogOpen">
    <SheetContent
      class="drawer clauses-sheet"
      :style="{ maxWidth: '100%', padding: 0, width: drawerWidth + 'px' }"
      :class="{ resizing: drag }"
      @close-auto-focus.prevent="if (!dialogOpen) emit('close'); restore()"
    >
      <div
        v-if="viewport > 680"
        class="splitter"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        aria-label="调整详情宽度"
        :aria-valuemin="minWidth"
        :aria-valuemax="maxWidth"
        :aria-valuenow="drawerWidth"
        title="左右拖动调整宽度，双击恢复自动宽度"
        @pointerdown="startResize"
        @pointermove="resize"
        @lostpointercapture="drag = null"
        @dblclick="preferredWidth = 0"
        @keydown="resizeKey"
      />
      <div class="drawer-body" ref="body">
        <SheetTitle
          ><Button v-if="related" variant="link" @click="jump(row.id)">返回 {{ row.id }}</Button
          ><template v-else>{{ row.kind === 'ac' ? '验收' : '规则' }}详情</template> <span class="grow" /><small
            >{{ position + 1 }} / {{ total }}</small
          >
          <Button variant="ghost" aria-label="上一条" :disabled="busy || position === 0" @click="emit('move', -1)"
            ><ChevronUp
          /></Button>
          <Button
            variant="ghost"
            aria-label="下一条"
            :disabled="busy || position + 1 >= total"
            @click="emit('move', 1)"
            ><ChevronDown /></Button
        ></SheetTitle>
        <SheetDescription>{{ row.projectName }} / {{ row.specTitle }} / {{ related || row.id }}</SheetDescription>
        <div v-if="error" role="alert" class="hint">{{ error }} 请重试下一条。</div>
        <div v-if="message" role="alert">
          {{ message }}<Button variant="outline" @click="retry++">重试</Button>
        </div>
        <template v-else-if="current">
          <h1>{{ current.title }}</h1>
          <div>
            <span class="status" :style="{ '--tone': status(current).tone[0] }"
              ><component :is="status(current).tone[1]" />{{ status(current).label }}</span
            >　{{ AUTHORITY_SOURCE_LABELS[current.authoritySource] }}
          </div>
          <div class="seg">
            <Button
              v-for="t in ['详情', '正文', '验收依据']"
              :key="t"
              variant="ghost"
              :aria-pressed="tab === t"
              @click="tab = t"
              >{{ t }}</Button
            >
          </div>
          <article v-if="tab === '详情'">
            <p v-if="ac?.decisionSummary" class="reason" :style="{ '--tone': status(ac).tone[0] }">
              {{ ac.decisionSummary }}
            </p>
            <h3>{{ ac ? '验收标准' : '业务规则' }}</h3>
            <MarkdownReading :source="current.summary || current.title" />
            <h3>{{ ac ? '关联规则' : '关联验收项' }} · {{ links.length }}</h3>
            <Button
              v-for="{ id, target } in links"
              :key="id"
              class="relation"
              variant="ghost"
              :disabled="!target"
              @click="jump(id)"
              >{{ id }}　{{ target?.title || '未解析' }}<ChevronRight
            /></Button>
            <p v-if="!links.length">暂无关联条款</p>
            <p v-if="ac && ac.driftState !== 'none'" class="hint">
              {{ DRIFT_LABELS[ac.driftState] }} {{ ac.adoptedSummary }}
            </p>
            <p v-else-if="fr && projection?.hasDrift" class="hint">
              {{ projection.driftReason || '所属规格存在版本差异' }}
            </p>
            <p v-for="oq in current.pendingOqs" :key="oq.questionId" class="hint">
              {{ oq.questionId }} · {{ OQ_STATE_LABELS[oq.state] }} · {{ oq.title }}
            </p>
          </article>
          <article v-else-if="tab === '正文'">
            <h3>{{ current.sectionHeading }}</h3>
            <p v-if="row.specId && current.line" class="quote">{{ source || '读取正文中…' }}</p>
            <p v-else>当前条款没有本地正文，以下为可查阅的摘要。</p>
            <MarkdownReading :source="current.summary || current.title" />
          </article>
          <article v-else>
            <h3>{{ projection?.authorityLabel }}</h3>
            <template v-if="ac">
              <p v-if="ac.originRestricted">凭证原件访问受限</p>
              <p v-if="ac.decisionSummary">{{ ac.decisionSummary }}</p>
              <p>
                {{
                  ac.evidenceSummary ||
                  (ac.evidenceCount
                    ? '已有 ' + ac.evidenceCount + ' 份凭证，详情请查看原办理入口。'
                    : '暂无可查看的验收凭证')
                }}
              </p>
              <p v-if="ac.exclusionReason">{{ ac.exclusionReason }}</p>
              <p v-if="ac.historicalPassedNote">{{ ac.historicalPassedNote }}</p>
            </template>
            <template v-else-if="fr"
              ><p>
                已通过 {{ fr.passedCount }} 条 · 适用 {{ fr.applicableCount }} 条 · 已排除
                {{ fr.excludedCount }} 条 · 正文新增 {{ fr.unadoptedAddedCount }} 条
              </p>
              <Button
                v-for="{ id, target } in links"
                :key="id"
                class="relation"
                variant="ghost"
                :disabled="!target"
                @click="jump(id)"
                >{{ id }}　{{ target ? status(target).label : '未解析' }}<ChevronRight /></Button
            ></template>
          </article>
          <footer>
            <LockKeyhole />只读<span class="grow" />
            <Button
              v-if="row.specId && current.line"
              variant="outline"
              @click="emit('locate', row.specId, current.id, current.sectionHeading)"
              ><LocateFixed />定位正文</Button
            >
            <Button @click="emit('detail', row.specId, team, current.id, ac ? 'ac' : 'fr')"
              ><ExternalLink />进入 Spec 详情</Button
            >
          </footer>
        </template>
        <p v-else>{{ projection ? '未找到对应条款，请返回列表并刷新。' : '正在读取条款…' }}</p>
      </div></SheetContent
    ></Sheet
  >
</template>

<style scoped>
.drawer-body {
  --ink: #192943;
  --mut: #62728b;
  --line: #e2e8f1;
  --blue: #335cdb;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.grow {
  flex: 1;
}
svg {
  width: 16px;
  height: 16px;
  flex: none;
}
small,
.refresh,
.info,
footer {
  font-size: 12px;
  color: var(--mut);
  font-weight: 400;
}
.seg {
  background: #eef2f8;
  padding: 3px;
  border-radius: 8px;
  gap: 2px;
}
.seg button {
  height: 27px;
  font-size: 13px;
  padding: 0 13px;
  gap: 7px;
  color: #52607b;
}
.seg button[aria-pressed='true'] {
  background: white;
  box-shadow: 0 1px 4px #25304b20;
  color: var(--blue);
}
.seg small {
  color: inherit;
}
.status {
  background: color-mix(in srgb, var(--tone) 10%, white);
  color: color-mix(in srgb, var(--tone) 76%, #122443);
  display: inline-flex;
  align-items: center;
  font-size: 12px;
  gap: 5px;
  border-radius: 6px;
  font-weight: 550;
  padding: 3px 8px;
}
.status svg {
  width: 14px;
  height: 14px;
}
footer {
  padding: 10px 20px;
  border-top: 1px solid var(--line);
  gap: 6px;
}
footer svg {
  width: 13px;
}
.notice,
.hint {
  background: #fff6e3;
  color: #916019;
  padding: 6px 14px;
  border-radius: 7px;
}
:global(.clauses-sheet[data-slot]) {
  padding: 0;
  max-width: 100%;
  background: white;
}
.splitter {
  position: absolute;
  inset: 0 auto 0 -6px;
  width: 14px;
  cursor: ew-resize;
  display: grid;
  place-items: center;
  touch-action: none;
  z-index: 2;
}
.splitter::before {
  content: '';
  width: 6px;
  height: 52px;
  border-radius: 8px;
  background: #93a6c5;
  box-shadow:
    0 0 0 3px white,
    0 2px 8px #18325333;
}
.splitter:hover::before,
.splitter:focus-visible::before,
.resizing .splitter::before {
  background: var(--blue);
}
.resizing {
  user-select: none;
}
.drawer-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  padding: 22px 30px;
  overflow-wrap: anywhere;
  overflow: auto;
  gap: 18px;
}
.drawer-body [data-slot='sheet-title'] {
  padding-right: 32px;
  font-size: 16px;
}
.drawer-body h1 {
  font-size: 20px;
}
.drawer-body article {
  line-height: 1.9;
  color: #43526c;
}
.drawer-body h3 {
  margin: 16px 0 8px;
  color: var(--ink);
  font-size: 14px;
}
.drawer-body footer {
  margin-top: auto;
  padding-left: 0;
}
.drawer-body article p {
  margin-bottom: 12px;
}
.reason,
.quote {
  padding: 13px;
  border-radius: 8px;
}
.quote {
  background: #edf3ff;
}
.relation {
  width: 100%;
  color: var(--blue);
}
.drawer-body [data-slot='sheet-title'],
.relation,
.seg,
footer {
  display: flex;
  align-items: center;
  gap: 8px;
}
.drawer-body .relation {
  justify-content: space-between;
  white-space: normal;
  height: auto;
  text-align: left;
  padding: 8px;
}
.drawer-body h1 {
  font-size: 19px;
}
.reason {
  background: color-mix(in srgb, var(--tone) 9%, white);
}
.splitter {
  -webkit-app-region: no-drag;
}
@media (max-width: 680px) {
  .drawer-body {
    padding: 16px;
  }
}
</style>

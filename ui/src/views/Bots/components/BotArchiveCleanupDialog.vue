<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef } from 'vue'
import { CheckCircle2, CircleAlert, RotateCw, Trash2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { ArchiveItem, ArchivePreview, ArchiveResult } from '@yss/protocol/contracts/bot-archive-cleanup'

const props = defineProps<{
  activeAssistants?: boolean
  preview: () => Promise<ArchivePreview>
  execute: (version: number, targets: ArchiveItem[]) => Promise<ArchiveResult>
}>()
const emit = defineEmits<{ close: []; returnFocus: [event: Event] }>()
const snapshot = shallowRef<ArchivePreview>()
const result = shallowRef<ArchiveResult>()
const selected = ref(new Set<string>())
const checking = shallowRef(false)
const submitting = shallowRef(false)
const failure = shallowRef('')
const footer = ref<HTMLElement>()
const kinds = ['assistant', 'channel'] as const
const groups = computed(() => kinds.map(kind => {
  const rows = snapshot.value?.items.filter(i => i.kind === kind) ?? []
  const eligible = rows.filter(i => !i.reason)
  const count = eligible.filter(i => selected.value.has(i.id)).length
  return { kind, label: kind === 'assistant' ? '助手' : '频道', rows, eligible, count,
    checked: count === 0 ? false : count === eligible.length ? true : 'indeterminate' as const }
}).filter(g => g.rows.length))
const blocked = computed(() => snapshot.value?.items.filter(i => !!i.reason) ?? [])
const targets = computed(() => snapshot.value?.items.filter(i => !i.reason && selected.value.has(i.id)) ?? [])
const summary = computed(() => groups.value.filter(g => g.count).map(g => g.count + ' 个' + g.label).join('、'))
const uncheckedCount = computed(() => props.activeAssistants
  ? groups.value.reduce((total, group) => total + group.eligible.length - group.count, 0) : 0)
const skipped = computed(() => [...blocked.value, ...(result.value?.skipped ?? [])])

function toggle(items: ArchiveItem[], checked: boolean) {
  for (const item of items) {
    if (checked) selected.value.add(item.id)
    else selected.value.delete(item.id)
  }
}
async function inspect() {
  if (checking.value || submitting.value) return
  checking.value = true
  failure.value = ''
  try {
    const data = await props.preview()
    // Rechecking must not add new rows to a previously reviewed selection.
    selected.value = new Set(data.items.filter(i => !i.reason && (snapshot.value
      ? selected.value.has(i.id) : i.kind === 'assistant')).map(i => i.id))
    snapshot.value = data
  } catch (error) {
    failure.value = error instanceof Error ? error.message : '无法读取清理名单，请重新检查。'
  } finally { checking.value = false }
}
async function confirm() {
  if (!snapshot.value || !targets.value.length || checking.value || submitting.value || failure.value || result.value) return
  submitting.value = true
  try {
    result.value = await props.execute(snapshot.value.version, targets.value)
  } catch (error) {
    failure.value = error instanceof Error ? error.message : '清理结果待核对，请重新检查。'
  } finally {
    submitting.value = false
    await nextTick()
    footer.value?.querySelector('button')?.focus({ preventScroll: true })
  }
}
function focusCancel(event: Event) {
  event.preventDefault()
  footer.value?.querySelector('button')?.focus()
}
onMounted(inspect)
const dialogOpen = shallowRef(true)
</script>

<template>
  <Dialog :open="dialogOpen" @update:open="value => { if (!submitting) dialogOpen = value }">
    <DialogContent class="bot-dialog bot-cleanup" :show-close-button="false" @interact-outside.prevent
      @open-auto-focus="focusCancel" @close-auto-focus="if (!dialogOpen) emit('close'); emit('returnFocus', $event)"
      @escape-key-down="event => { if (submitting) event.preventDefault() }">
      <DialogHeader class="bot-dialog-header">
        <div class="bot-dialog-heading-row">
          <span class="bot-dialog-icon" :data-danger="!result || undefined" aria-hidden="true">
            <CheckCircle2 v-if="result" :size="16" /><Trash2 v-else :size="16" />
          </span>
          <div class="min-w-0 grid gap-0.5">
            <DialogTitle class="bot-dialog-title">{{ result ? '删除结果' : activeAssistants ? '批量删除助手' : '清理已归档' }}</DialogTitle>
            <DialogDescription class="bot-dialog-description">
              <span v-if="result" role="status">已删除 {{ result.deleted.length }} 项，跳过 {{ skipped.length }} 项<span v-if="uncheckedCount">，另有 {{ uncheckedCount }} 项未勾选</span>。</span>
              <template v-else-if="activeAssistants">请核对助手和关联频道。永久删除后无法恢复。</template>
              <template v-else>选中的对象及其相关数据将永久删除，无法恢复。</template>
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>
      <div class="cleanup-list" :aria-busy="checking || submitting">
        <template v-if="result">
          <p v-for="item in skipped" :key="item.id" class="cleanup-result"><CircleAlert />{{ item.name }} · {{ item.reason }}</p>
          <p v-for="item in result.deleted" :key="item.id" class="cleanup-result"><CheckCircle2 />{{ item.name }} · 已删除</p>
        </template>
        <template v-else>
          <p v-if="checking && !snapshot" role="status">{{ activeAssistants ? '正在检查所选助手…' : '正在检查归档对象…' }}</p>
          <p v-else-if="snapshot && !groups.length">{{ activeAssistants ? '没有可选的助手。' : '暂无已归档的助手或频道。' }}</p>
          <section v-for="group in groups" :key="group.kind">
            <label class="cleanup-group">
              <Checkbox class="batch-checkbox" :aria-label="'全选' + group.label" :model-value="group.checked"
                :disabled="!group.eligible.length || submitting || checking || !!failure"
                @update:model-value="toggle(group.eligible, $event === true)" />
              {{ group.label }} <small class="ms-auto">{{ group.rows.length }} 个</small>
            </label>
            <label v-for="row in group.rows" :key="row.id" class="cleanup-row" :data-blocked="!!row.reason">
              <Checkbox class="batch-checkbox" :aria-label="row.name" :model-value="selected.has(row.id)"
                :disabled="!!row.reason || submitting || checking || !!failure" @update:model-value="toggle([row], $event === true)" />
              <span class="min-w-0">
                {{ row.name }}
                <small v-if="row.reason" class="block">{{ row.reason }}</small>
                <small v-else-if="row.memberOf.length" class="block">关联频道 · {{ row.memberOf.join('、') }}</small>
                <small v-if="!row.reason && row.coordinatorOf?.length" class="block cleanup-warning">
                  删除后需为「{{ row.coordinatorOf.join('、') }}」重新指定协调员。
                </small>
              </span>
              <small v-if="!row.reason" class="ms-auto shrink-0">{{ row.conversationCount }} 个话题</small>
            </label>
          </section>
          <div v-if="snapshot" class="cleanup-note">
            <p v-if="targets.some(i => i.kind === 'assistant')">助手的设置、记忆、单聊、草稿及执行记录将被删除。保留的频道会移除这些助手，历史消息不受影响。</p>
            <p>工程文件和本机宿主会话文件保留。</p>
          </div>
        </template>
      </div>
      <div ref="footer" class="cleanup-footer">
        <p v-if="failure" role="alert" class="text-destructive">{{ failure }}</p>
        <p v-else-if="!result && targets.some(i => i.kind === 'channel')" class="cleanup-warning">将删除频道的全部话题、草稿及执行记录，成员助手不会被连带删除。</p>
        <p v-if="!result && !failure" role="status">
          {{ summary ? '将删除 ' + summary : '未选择对象' }}<span v-if="blocked.length">，{{ blocked.length }} 项暂时无法删除</span>
        </p>
        <DialogFooter class="bot-dialog-footer">
          <Button type="button" variant="outline" :disabled="submitting" @click="dialogOpen = false">{{ result ? '完成' : '取消' }}</Button>
          <template v-if="!result">
            <Button type="button" variant="ghost" class="cleanup-refresh" :disabled="checking || submitting" @click="inspect">
              <RotateCw />{{ checking ? '检查中' : '重新检查' }}
            </Button>
            <Button type="button" variant="destructive" :disabled="checking || submitting || !!failure || !targets.length" @click="confirm">
              {{ submitting ? '正在删除…' : '永久删除 ' + targets.length + (activeAssistants ? ' 个助手' : ' 项') }}
            </Button>
          </template>
        </DialogFooter>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style>
.bot-cleanup.bot-dialog[data-slot=dialog-content] {
  width:min(460px, calc(100vw - 24px)); max-width:460px; height:480px; max-height:calc(100dvh - 32px);
  grid-template-rows:auto minmax(0,1fr) auto; overflow:hidden;
}
.bot-cleanup .bot-dialog-header { padding-right:18px; text-align:left; }
.bot-cleanup .cleanup-list { overflow:auto; overscroll-behavior:contain; min-height:0; scrollbar-gutter:stable; padding:12px 18px; overflow-wrap:anywhere; }
.bot-cleanup .cleanup-list section + section { margin-top:8px; }
.bot-cleanup .cleanup-list label { display:flex; gap:10px; align-items:center; padding:7px 10px; cursor:pointer; border-radius:7px; }
.bot-cleanup .cleanup-list label:has([disabled]) { cursor:default; }
.bot-cleanup .cleanup-group { background:var(--brand-color-bg-layout); font-weight:600; }
.bot-cleanup .cleanup-list .cleanup-row { padding-left:26px; }
.bot-cleanup .cleanup-row:not([data-blocked=true]):hover { background:color-mix(in srgb, var(--yss-color-primary-control) 6%, transparent); }
.bot-cleanup .cleanup-row[data-blocked=true], .bot-cleanup .cleanup-list small, .bot-cleanup .cleanup-note { color:var(--brand-color-text-secondary); font-size:12px; font-weight:400; }
.bot-cleanup .cleanup-note { margin-top:10px; line-height:1.6; }
.bot-cleanup .cleanup-result { display:flex; align-items:center; gap:8px; padding-block:6px; }
.bot-cleanup .cleanup-result svg { width:15px; height:15px; flex:none; }
.bot-cleanup .cleanup-footer { border-top:1px solid var(--yss-colors-border); padding:12px 18px 16px; }
.bot-cleanup .cleanup-footer p { margin-bottom:10px; font-size:12px; font-weight:500; }
.bot-cleanup .cleanup-footer .bot-dialog-footer { padding:0; border:none; background:transparent; flex-flow:row wrap; align-items:center; justify-content:flex-end; gap:6px; }
.bot-cleanup .cleanup-footer .cleanup-warning, .bot-cleanup .cleanup-list .cleanup-warning { color:var(--brand-color-error-active); font-weight:400; }
.bot-cleanup .cleanup-footer .cleanup-refresh { order:-1; margin-right:auto; color:var(--brand-color-text-secondary); }
@media (max-width:400px), (max-height:440px) {
  .bot-cleanup .cleanup-list, .bot-cleanup .cleanup-footer, .bot-cleanup .bot-dialog-header { padding:10px; }
  .bot-cleanup .cleanup-footer .bot-dialog-footer [data-slot=button] { min-width:0; padding-inline:6px; font-size:12px; }
  .bot-cleanup .cleanup-footer p { margin-bottom:5px; }
  .bot-cleanup .cleanup-refresh svg { display:none; }
}
@media (pointer:coarse) {
  .bot-cleanup .cleanup-list label, .bot-cleanup .cleanup-footer .bot-dialog-footer [data-slot=button] { min-height:44px; }
}
</style>

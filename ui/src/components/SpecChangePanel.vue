<script setup lang="ts">
import MarkdownReading from '@/components/MarkdownReading.vue'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogFooter, DialogHeader } from '@/components/ui/dialog'
import SingleSelect from '@/components/SingleSelect.vue'
import { apiRequest, errorMessage, type SpecView } from '@/services/workbench'
import {
  botSendScope,
  getBotHomeWorkspace,
  type BotHomeWorkspace,
  getBotCatalog,
  getBotConfiguration,
  limitBotPermission,
  getBotConversation,
  botConversationCommand,
  sendBotTurn,
  checkBotReceipt,
} from '@/services/workbench-bots'

import { useWorkbenchHomes } from '@/hooks/useWorkbenchHomes'

type Clause = { id: string; line: number; refs: string[]; title: string; markdown?: string; headerLine?: number }
type Receipt = {
  operationId: string
  completed: boolean
  authorization?: string
  groups: Array<{
    id: string
    state: string
    reason?: string
    files: { path: string; written: boolean }[]
    impact?: { changed: string[]; reverify: string[]; retained: string[]; review: string[]; excluded: string[] }
  }>
}
type Context = {
  owner: string
  sourcePath: string
  sourceDigest: string
  baseDigest: string | null
  checkoutDigest?: string
  clauses: Clause[]
  tableHeaders?: Record<number, string[]>
  latest?: Receipt
  accepted?: { scope: string; text: string; changed: string[]; unavailable: string[] }
}
const props = defineProps<{ spec: SpecView; selection?: string; owner?: string }>()
const emit = defineEmits<{ adopted: [] }>()
const endpoint = computed(() => '/api/specs/' + encodeURIComponent(props.spec.record.id) + '/changes')
const context = shallowRef<Context>()
const busy = ref(false)
const problem = ref('')
const open = ref(false)
const mode = ref<'agent' | 'manual'>('manual')
const chosen = ref<string[]>([])
const text = ref('')
const receipt = shallowRef<Receipt>()
const preview = shallowRef<Receipt>()
const operation = ref('')
const agents = ref<{ label: string; value: string }[]>([])
const conversation = ref('')
const dispatched = ref('')
const sentId = ref('')
const { selectedHomeId } = useWorkbenchHomes()
const workspace = shallowRef<BotHomeWorkspace | null>()
const scopeError = ref('')
type Dispatch = {
  id: string
  requestId: string
  hash: string
  version: number
  baseline: string
  scope: ReturnType<typeof botSendScope>
  checking: boolean
}
const attempt = shallowRef<Dispatch>()
const dispatchKey = computed(() => 'yss.spec.dispatch.' + context.value?.owner + '.' + props.spec.record.id)
function remember(item?: Dispatch) {
  attempt.value = item
  try {
    if (item) sessionStorage.setItem(dispatchKey.value, JSON.stringify(item))
    else sessionStorage.removeItem(dispatchKey.value)
  } catch { /* Current tab can still recover in memory. */ }
}
function baseline(ctx: Context) {
  return JSON.stringify([ctx.sourceDigest, ctx.baseDigest, ctx.checkoutDigest, ctx.sourcePath])
}
async function promptHash(prompt: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(prompt))
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('')
}
const scopeReload = ref(0)
watch([conversation, selectedHomeId, open, scopeReload], ([id, home, visible], _, cleanup) => {
  workspace.value = undefined
  scopeError.value = ''
  if (!id || !visible || mode.value !== 'agent' || dispatched.value) return
  const controller = new AbortController()
  cleanup(() => controller.abort())
  void getBotHomeWorkspace(id, home, controller.signal).then(value => {
    if (!controller.signal.aborted) workspace.value = value
  }).catch(error => {
    if (!controller.signal.aborted) scopeError.value = errorMessage(error)
  })
}, { flush: 'sync' })
function confirmCurrentScope() {
  const item = attempt.value
  if (!item || item.checking || !workspace.value || item.id !== conversation.value || !context.value) return
  if (item.baseline !== baseline(context.value)) {
    problem.value = '规格基线已变化，请先核对原会话草稿。'
    return
  }
  remember({ ...item, scope: botSendScope(workspace.value, selectedHomeId.value) })
  problem.value = '已更新为当前目录范围，请核对后发送。'
}
async function reconcile(item: Dispatch) {
  const current = () => attempt.value?.requestId === item.requestId && conversation.value === item.id
  try {
    const check = await checkBotReceipt(item.id, item.requestId)
    if (!current()) return
    if (check.state === 'accepted') {
      sentId.value = item.requestId
      dispatched.value = item.id
      text.value = problem.value = ''
      await load()
      return
    }
    if (check.state === 'pending') {
      remember({ ...item, checking: true })
      problem.value = '原请求仍在办理，请核对发送结果。'
      return
    }
    const { conversation: c } = await getBotConversation(item.id)
    const matches = c.draft.version === item.version && await promptHash(c.draft.text) === item.hash
    if (!current()) return
    if (!matches) {
      remember()
      problem.value = '原请求未受理，原会话草稿已变化，请核对。'
      return
    }
    if (!text.value) text.value = c.draft.text.split('\n').slice(3).join('\n')
    remember({ ...item, checking: false })
  } catch {
    if (!current()) return
    remember({ ...item, checking: true })
    problem.value = '发送结果待核对，请勿重复发送。'
  }
}
const filter = ref('')
const adoptedOpen = ref(false)
watch(open, () => { adoptedOpen.value = false })
const rows = computed(() => {
  const query = filter.value.trim().toLowerCase()
  const clauses = context.value?.clauses ?? []
  return query ? clauses.filter(c => (c.markdown ?? c.title).toLowerCase().includes(query)) : clauses
})
const selectedCount = computed(() => {
  const selected = new Set(chosen.value)
  return rows.value.filter(row => selected.has(row.id)).length
})
const allSelected = computed(() => rows.value.length > 0 && selectedCount.value === rows.value.length)
function toggleAll() {
  const selected = new Set(chosen.value)
  const clear = allSelected.value
  for (const row of rows.value) {
    if (clear) selected.delete(row.id)
    else selected.add(row.id)
  }
  chosen.value = [...selected]
}
const ready = computed(() => preview.value?.groups.every(group => group.state === 'ready'))
const display = computed(() => {
  const latest = context.value?.latest
  if (mode.value === 'agent') return sentId.value && receipt.value?.operationId === sentId.value ? receipt.value : undefined
  return preview.value ?? receipt.value ?? latest
})
const labels: Record<string, string> = {
  adopted: '本机已采用',
  ready: '可以采用',
  blocked: '待补齐',
  pending: '正在办理',
  ledgerPending: '账本待落盘',
}
const details = computed(() => context.value?.accepted)
const changeCount = computed(() => display.value?.groups.reduce((n, g) => n + (g.impact?.changed.length ?? 0), 0) ?? 0)
let generation = 0
function reset() {
  open.value = false
  text.value = conversation.value = dispatched.value = sentId.value = operation.value = problem.value = filter.value = ''
  attempt.value = undefined
  agents.value = []
  chosen.value = []
  receipt.value = preview.value = undefined
}
async function load() {
  const seq = ++generation
  try {
    const value = await apiRequest<Context>(endpoint.value)
    if (seq !== generation) return
    if (context.value && context.value.owner !== value.owner) reset()
    if (context.value?.sourceDigest !== value.sourceDigest || context.value?.baseDigest !== value.baseDigest)
      preview.value = undefined
    context.value = value
    const op = mode.value === 'agent' ? sentId.value : operation.value
    if (op && value.latest?.operationId === op) receipt.value = value.latest
    else if (op && sentId.value === op && open.value) {
      const found = await apiRequest<Receipt>(endpoint.value + '/' + encodeURIComponent(op)).catch(() => undefined)
      if (seq === generation && sentId.value === op && value.owner === context.value?.owner) receipt.value = found
    }
    if (!open.value && !sentId.value) receipt.value = undefined
  } catch (cause) {
    if (seq !== generation) return
    problem.value = errorMessage(cause)
  }
}
onMounted(load)
watch([endpoint, () => props.owner], () => {
  reset()
  context.value = undefined
  void load()
})
useEventListener(window, 'focus', load)
watch(() => props.spec.content.observedArtifactDigest, load)
watch(
  chosen,
  () => {
    preview.value = undefined
    operation.value = ''
  },
  { deep: true },
)
async function begin(kind: 'agent' | 'manual') {
  const owner = context.value?.owner
  await load()
  if (!context.value || context.value.owner !== owner || (props.owner && owner !== props.owner)) return
  if (mode.value !== kind) {
    preview.value = undefined
    receipt.value = undefined
    if (kind === 'manual') operation.value = ''
  }
  mode.value = kind
  problem.value = ''
  open.value = true
  if (kind !== 'agent') return
  if (dispatched.value) {
    await load()
    return
  }
  if (!attempt.value) {
    try {
      const item: Dispatch | null = JSON.parse(sessionStorage.getItem(dispatchKey.value) ?? 'null')
      if (item?.id && item.requestId && item.hash && item.scope) attempt.value = item
    } catch { /* Ignore invalid local receipts. */ }
  }
  if (attempt.value) {
    conversation.value = attempt.value.id
    await reconcile(attempt.value)
    if (dispatched.value || owner !== context.value?.owner) return
  }
  if (props.selection?.trim() && !text.value.trim()) text.value = props.selection
  try {
    const data = await getBotCatalog()
    if (owner !== context.value?.owner) return
    const choices = new Map(data.catalog.assistants.filter((a) => !a.archived).map((a) => [a.id, a.settings.name]))
    agents.value = data.conversations
      .filter((c) => !c.archived && choices.has(c.ownerId))
      .map((c) => ({
        value: c.id,
        label: choices.get(c.ownerId) + ' · ' + c.title,
      }))
  } catch {
    agents.value = []
  }
}
async function handle(action: 'preview' | 'apply' | 'resume') {
  const ctx = context.value
  if (!ctx || busy.value) return
  busy.value = true
  problem.value = ''
  try {
    const operationId = action === 'resume' ? display.value?.operationId : (operation.value ||= crypto.randomUUID())
    if (!operationId) return
    const body =
      action === 'resume'
        ? { operationId, resume: true }
        : {
            operationId,
            decisionId: 'local-' + operationId,
            baseDigest: ctx.baseDigest,
            sourceDigest: ctx.sourceDigest,
            checkoutDigest: ctx.checkoutDigest,
            groups: [{ id: 'selected', clauses: chosen.value }],
            ...(action === 'apply' ? { authorization: preview.value?.authorization } : {}),
          }
    const result = await apiRequest<Receipt>(endpoint.value + (action === 'preview' ? '/preview' : ''), {
      body,
      trackIntent: false,
      retryUncertain: false,
    })
    if (context.value?.owner !== ctx.owner) return
    if (action === 'preview') {
      preview.value = result
      return
    }
    receipt.value = result
    preview.value = undefined
    if (result.groups.some((g) => g.state === 'adopted')) emit('adopted')
    await load()
    if (result.completed) chosen.value = []
  } catch (cause) {
    problem.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
function dispatchPrompt(ctx: Context, requestId: string, instruction: string) {
  return [
    '请按本次明确决定办理规格调整。仅在原授权内更新正文、验收及必要的交互与原型，保留其他编辑。遇到新增后果只问缺口。',
    '规格 ' + props.spec.record.id + ' · ' + ctx.sourcePath,
    '用 yss workbench spec-change status 核实本机来源和基线，使用操作和决定标识 ' +
      requestId +
      '。只采用本次明确范围，返回回执。未授予团队提交、工程实施或发布权限。',
    instruction.trim(),
  ].join('\n')
}
async function send() {
  const id = conversation.value
  const ctx = context.value
  const previous = attempt.value
  const key = dispatchKey.value
  const active = () => key === dispatchKey.value && id === conversation.value && context.value?.owner === ctx?.owner
  if (!ctx || busy.value || !id || dispatched.value) return
  busy.value = true
  problem.value = ''
  try {
    if (previous?.checking) return await reconcile(previous)
    if (!text.value.trim() || workspace.value === undefined || scopeError.value) return
    const scope = previous?.scope ?? botSendScope(workspace.value, selectedHomeId.value)
    const { conversation: c } = await getBotConversation(id)
    if (!active()) return
    const draft = c.draft
    if (c.archived || c.unavailableProject || c.checkout?.projectId !== props.spec.record.projectId ||
        c.permission === 'readOnly' || c.delegationIsolated || workspace.value?.permission === 'readOnly')
      throw new Error('请在原会话核实工程与编辑权限，未发送任何内容。')
    if (previous && (previous.id !== id || previous.version !== draft.version ||
        previous.hash !== await promptHash(draft.text) || previous.baseline !== baseline(ctx)))
      throw new Error('原草稿或规格基线已变化，请在原会话核对。')
    const otherContent = draft.images?.length || draft.reference || draft.composerReferences?.length ||
      draft.expectedDelivery?.length || draft.needsRecipient
    // A previous client could save this exact prompt but lose its receipt metadata.
    // Never adopt an arbitrary existing draft, or silently send it after a reload.
    if (!previous && !otherContent && draft.text && draft.assistantId === c.ownerId) {
      const oldId = /使用操作和决定标识 ([0-9a-f-]{36})。/.exec(draft.text)?.[1]
      if (oldId && draft.text === dispatchPrompt(ctx, oldId, text.value)) {
        const hash = await promptHash(draft.text)
        if (!active()) return
        const item = { id, requestId: oldId, version: draft.version, hash, scope, baseline: baseline(ctx), checking: true }
        remember(item)
        await reconcile(item)
        if (active() && !dispatched.value && attempt.value && !attempt.value.checking)
          problem.value = '已找回内容相同的原草稿。请核对当前规格和目录范围后再发送。'
        return
      }
    }
    if ((!previous && draft.text) || otherContent)
      throw new Error('该会话有未发送内容，请先在原会话处理。')
    const config = await getBotConfiguration(c.ownerId, c.checkout.projectId, undefined, undefined, false, true)
    if (config.scope.reason || limitBotPermission(c.permission, config.options.permission) === 'readOnly')
      throw new Error('当前助手没有本工程的编辑权限，未发送任何内容。')
    if (!active()) return
    const current = await apiRequest<Context>(endpoint.value)
    if (
      current.owner !== ctx.owner ||
      context.value?.owner !== ctx.owner ||
      !active() || baseline(current) !== baseline(ctx)
    )
      throw new Error('账号、正文或采用范围已变化，请重新核对。')
    const requestId = previous?.requestId ?? crypto.randomUUID()
    const prompt = dispatchPrompt(ctx, requestId, text.value)
    const hash = await promptHash(prompt)
    if (!active()) return
    const reuse = previous && hash === previous.hash
    const intent = { id, requestId, version: draft.version + 1, hash, scope, baseline: baseline(ctx), checking: true }
    if (!reuse) remember(intent)
    const { conversation: saved } = reuse ? { conversation: c } : await botConversationCommand({
      action: 'saveDraft',
      id,
      version: draft.version,
      text: prompt,
      assistantId: c.ownerId,
      selectRecipient: false,
      reference: null,
      expectedDelivery: [],
      composerReferences: [],
      images: [],
    }).catch(async cause => {
      if (active()) await reconcile(intent)
      throw cause
    })
    if (!active()) return
    const item = { id, requestId, version: saved.draft.version, hash, scope, baseline: baseline(ctx), checking: false }
    if (saved.draft.text === prompt) remember(item)
    if (
      saved.archived ||
      saved.unavailableProject ||
      saved.delegationIsolated ||
      limitBotPermission(saved.permission, config.options.permission) === 'readOnly' ||
      saved.checkout?.projectId !== c.checkout.projectId ||
      saved.checkout?.digest !== c.checkout.digest ||
      saved.ownerId !== c.ownerId ||
      saved.draft.text !== prompt ||
      current.owner !== context.value?.owner
    )
      throw new Error('原会话已变化，保留草稿，请核实。')
    const fresh = await apiRequest<Context>(endpoint.value)
    if (!active() || fresh.owner !== ctx.owner || baseline(fresh) !== baseline(ctx))
      throw new Error('规格、检出或采用范围已变化，草稿已保留。')
    remember({ ...item, checking: true })
    try {
      await sendBotTurn(id, {
        ...scope,
        specChange: { specId: props.spec.record.id, sourceDigest: ctx.sourceDigest },
        requestId,
        prompt,
        assistantId: c.ownerId,
        version: saved.version,
        draftVersion: saved.draft.version,
        expectedRuntime: saved.runtime ?? undefined,
        grantId: null,
      })
    } catch (cause) {
      if (!active()) return
      await reconcile(item)
      if (!dispatched.value && !attempt.value?.checking) scopeReload.value++
      if (dispatched.value || attempt.value?.checking) return
      throw cause
    }
    if (!active()) return
    sentId.value = requestId
    dispatched.value = id
    text.value = ''
  } catch (cause) {
    if (active()) problem.value = errorMessage(cause)
  } finally {
    busy.value = false
  }
}
function nextChange() {
  remember()
  conversation.value = ''
  dispatched.value = sentId.value = ''
  receipt.value = undefined
  void begin('agent')
}
</script>

<template>
  <div v-if="context" class="inline-actions change-panel">
    <Button size="sm" variant="outline" @click="begin('agent')">交给 Agent 调整</Button>
    <Button size="sm" variant="outline" @click="begin('manual')">{{ details ? '查看本次变化' : '按条款采用' }}</Button>
    <span v-if="display && !preview" role="status" class="muted">
      {{ display.completed ? '本机已采用' : '还有未完成的调整' }} · 变化 {{ changeCount }} 条
      <template v-if="details?.changed.length"> · {{ details.changed.length }} 条文件变化未纳入</template>
    </span>
    <Dialog v-model:open="open">
      <DialogContent class="change-dialog">
        <DialogHeader>
          <DialogTitle>{{ mode === 'agent' ? '交给 Agent 调整' : '本次变化与采用范围' }}</DialogTitle>
          <DialogDescription><MarkdownReading mode="summary" :source="spec.record.title" /> · 本机采用与团队纳入分别核对</DialogDescription>
        </DialogHeader>
        <div class="change-body">
          <template v-if="mode === 'agent'">
            <template v-if="dispatched">
              <p role="status">原会话已受理。{{ display ? '下方为本机采用回执。' : '暂未取得本机采用回执。' }}</p>
              <RouterLink :to="{ name: 'workbench-bots', query: { conversation: dispatched } }">查看原会话</RouterLink>
            </template>
            <template v-else>
              <Textarea
                v-model="text"
                :disabled="busy || attempt?.checking"
                :maxlength="8000"
                rows="5"
                aria-label="明确的业务调整"
                placeholder="说明本次确定的业务变化。草稿只带入选中的文字。"
              />
              <SingleSelect
                v-if="agents.length"
                :disabled="busy || !!attempt"
                v-model="conversation"
                :options="agents"
                placeholder="选择已授权本工程的原会话"
              />
              <p v-if="scopeError" role="alert">
                {{ scopeError }}
                <Button variant="outline" size="sm" :disabled="busy" @click="scopeReload++">重试加载</Button>
              </p>
              <p v-else-if="conversation && workspace === undefined" role="status">正在核对会话目录…</p>
              <p v-else-if="workspace" class="muted" role="status">
                {{ workspace.homeCount ? '本工程及已授权关联目录' : '当前工程范围' }} ·
                {{ workspace.permission === 'readOnly' ? '只读' : workspace.permission === 'requestEdit' ? '写入前询问' : '可编辑' }}
              </p>
              <Button v-if="attempt && !attempt.checking && workspace && attempt.scope.scopeRef !== workspace.scopeRef"
                variant="outline" size="sm" :disabled="busy || workspace.permission === 'readOnly'" @click="confirmCurrentScope">
                改用当前目录范围
              </Button>
              <RouterLink v-if="conversation && problem" :to="{ name: 'workbench-bots', query: { conversation } }">查看原会话草稿</RouterLink>
              <p class="muted">
                {{
                  agents.length
                    ? '只发送上面的文字、规格标识和路径。沿用原助手与工程权限。'
                    : '暂无可用会话。可先用已有编辑工具更新文件，再按条款采用。'
                }}
              </p>
            </template>
          </template>
          <template v-else>
            <details v-if="details" @toggle="adoptedOpen = ($event.target as HTMLDetailsElement).open">
              <summary>本机采用范围 · {{ details.scope }}</summary>
              <MarkdownReading v-if="adoptedOpen" :source="details.text" />
            </details>
            <p v-if="details?.unavailable.length" role="alert">原材料待核实 {{ details.unavailable.join('、') }}</p>
            <p v-if="details?.changed.length">尚未纳入 {{ details.changed.join('、') }}</p>
            <p>当前文件 · 仅选择本次明确的范围。其他编辑会留在原文件中。</p>
            <input
              v-model="filter"
              class="rounded-md border px-2 py-1"
              aria-label="筛选条款"
              placeholder="按编号或内容筛选"
            />
            <div class="flex items-center justify-between gap-2">
              <label class="clause-choice">
                <input
                  type="checkbox"
                  :checked="allSelected"
                  :indeterminate="selectedCount > 0 && !allSelected"
                  :disabled="busy || !rows.length"
                  @change="toggleAll"
                />
                {{ filter.trim() ? '全选筛选结果' : '全选' }}
              </label>
              <span class="muted" aria-live="polite">
                <template v-if="filter.trim()">匹配 {{ rows.length }} 条 · </template>
                已选 {{ chosen.length }} / {{ context.clauses.length }} 条
              </span>
            </div>
            <div class="clause-list">
              <MarkdownReading
                v-for="item in rows" :key="item.id" :source="item.markdown ?? item.title"
                :headers="item.headerLine ? context.tableHeaders?.[item.headerLine] : undefined"
                :label="item.id" mode="clause"
              >
                <label class="clause-choice">
                  <input v-model="chosen" type="checkbox" :disabled="busy" :value="item.id" />
                  <MarkdownReading mode="summary" :source="item.markdown ?? item.title" />
                </label>
              </MarkdownReading>
              <p v-if="!rows.length" class="muted">没有匹配的编号条款，可按原入口核对完整委托。</p>
            </div>
          </template>
          <section v-if="display" class="change-results" aria-live="polite">
            <strong>{{ preview ? '本次预览' : '办理结果' }}</strong>
            <div v-for="group in display.groups" :key="group.id" class="py-1">
              <p>{{ labels[group.state] }} · {{ group.id === 'selected' ? '所选范围' : group.id }}</p>
              <MarkdownReading v-if="group.reason" mode="disclosure" :source="group.reason" label="办理说明" />
              <p v-for="file in group.files" :key="file.path">{{ file.written ? '已写入' : '待写入' }} {{ file.path }}</p>
              <template v-if="group.impact">
                <p v-if="group.impact.changed.length">变化 {{ group.impact.changed.join('、') }}</p>
                <p v-if="group.impact.reverify.length">需要复验 {{ group.impact.reverify.join('、') }}</p>
                <p v-if="group.impact.retained.length">采用内容不变 {{ group.impact.retained.join('、') }}</p>
                <p v-if="group.impact.review.length">影响待核对 {{ group.impact.review.join('、') }}</p>
              </template>
            </div>
            <p class="muted">团队轮次请在生命周期中查看受理情况。</p>
          </section>
          <p v-if="problem" role="alert">{{ problem }}</p>
        </div>
        <DialogFooter class="flex-wrap">
          <Button v-if="mode !== 'agent' || dispatched" variant="outline" :disabled="busy" @click="load">核对回执</Button>
          <Button
            v-if="display && !display.completed && !preview"
            variant="outline"
            :disabled="busy"
            @click="handle('resume')"
            >继续未完成部分</Button
          >
          <Button v-if="mode === 'agent' && dispatched" variant="outline" :disabled="busy" @click="nextChange"
            >发起另一项调整</Button
          >
          <Button v-if="mode === 'agent' && !dispatched" :disabled="busy || !conversation || (!attempt?.checking && (!text.trim() || workspace === undefined || workspace?.permission === 'readOnly'))" @click="send"
            >{{ attempt?.checking ? '核对发送结果' : '发送给所选会话' }}</Button
          >
          <p v-if="mode === 'manual' && chosen.length > 500" role="alert">每次最多核对 500 条，请缩小选择范围。</p>
          <Button
            v-if="mode === 'manual' && !ready"
            :disabled="busy || !chosen.length || chosen.length > 500"
            @click="handle('preview')"
            >{{ preview ? '重新核对' : '核对' }} {{ chosen.length }} 条变化</Button
          >
          <Button
            v-if="mode === 'manual' && ready"
            :disabled="busy"
            @click="handle('apply')"
            >采用所选范围</Button
          >
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
/* DialogContent teleports outside the scoped component root. */
:global([data-slot="dialog-content"].change-dialog) {
  width: min(94vw, 42rem);
  max-width: 94vw;
  max-height: 91dvh;
  overflow: hidden;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
}
.change-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: auto;
  min-height: 0;
  min-width: 0;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
}
.change-body > * { flex-shrink: 0; }
.change-body input:not([type='checkbox']) {
  width: 100%;
  min-height: 30px;
}
.change-results {
  border-top: 1px solid var(--border);
  padding-top: 10px;
  line-height: 1.7;
}
.clause-list {
  max-height: 40dvh;
  overflow: auto;
}
.clause-choice {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: baseline;
  gap: 8px;
  padding: 5px 3px;
  cursor: pointer;
}
.clause-choice input { flex: none; }
.clause-choice .md-inline {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.clause-choice:hover {
  background: var(--muted);
}
.change-panel {
  flex-wrap: wrap;
}
</style>

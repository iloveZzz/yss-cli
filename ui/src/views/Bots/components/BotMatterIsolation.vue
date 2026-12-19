<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useIntervalFn, useNow } from '@vueuse/core'
import { Check, Download, LockKeyhole, ShieldCheck } from '@lucide/vue'
import { isolationPlan, pendingRules, selectedIsolationSteps } from '@yss/protocol/contracts/bot-channel-plan.js'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { errorMessage } from '@/services/workbench'
import { inspectIsolation, type ChannelMatter, type IsolationPreview, type IsolationArtifacts, type MatterCommand } from '@/services/workbench-matters'

const props = defineProps<{
  item: ChannelMatter
  manage: boolean
  busy: boolean
  submit: (command: MatterCommand) => Promise<ChannelMatter>
}>()
const now = useNow({ scheduler: tick => useIntervalFn(tick, 1000) })
const modal = ref<'approve' | 'withdraw' | 'artifacts'>()
const preview = shallowRef<IsolationPreview>()
const artifacts = shallowRef<IsolationArtifacts>()
const selected = ref<string[]>([])
const reconfirmed = ref<string[]>([])
const independent = ref(false)
const background = ref(false)
const reuse = ref<string[]>([])
function toggleReuse(projectId: string, checked: boolean) {
  reuse.value = checked ? [...new Set([...reuse.value,projectId])] : reuse.value.filter(id => id !== projectId)
  if (checked) selected.value = [...new Set([...selected.value,...pending.value.filter(s => s.projectId === projectId).map(s => s.id)])]
}
const loading = ref(false)
const version = ref(0)
const error = ref('')
const grant = computed(() => props.item.isolation)
const live = computed(() => props.manage && isolationPlan(props.item) &&
  !['completed','terminated','stopping'].includes(props.item.status) && !grant.value?.revokedAt)
const expired = (at: string) => Date.parse(at) <= now.value.getTime()
const valid = computed(() => !!grant.value && !grant.value.suspended && !expired(grant.value.expiresAt))
const targetIds = ref<string[]>()
const rejecting = ref(false)
const allPending = computed(() => props.item.scopes.filter(s => !s.withdrawnAt && s.status === 'pending'))
const pending = computed(() => allPending.value.filter(s => !targetIds.value || targetIds.value.includes(s.id)))
const unavailable = (id: string) => preview.value?.unavailable?.find(row => row.scopeId === id)?.reason
const test = computed(() => preview.value?.verification.find(v => v.independent))
const selectedRows = computed(() => pending.value.filter(s => selected.value.includes(s.id)))
const approved = computed(() => props.item.scopes.filter(s => !s.withdrawnAt && s.status === 'approved'))
const renewing = computed(() => !!grant.value && (!valid.value || preview.value?.reconfirm))
const reconfirm = computed(() => renewing.value ? approved.value : [])
const retainedTest = computed(() => valid.value && !renewing.value && grant.value?.independent)
const full = computed(() => !allPending.value.length && retainedTest.value &&
  (!grant.value?.stepKeys || props.item.plan?.steps.every(s => grant.value?.stepKeys?.includes(s.key))))
const activeSteps = computed(() => {
  const m = props.item
  const current = m.isolation
  if (!current) return []
  const allowed = selectedIsolationSteps(m,current.scopeIds,current.independent)
  return m.plan?.steps.filter(s => current.stepKeys?.includes(s.key) && allowed.includes(s.key)) ?? []
})
const confirmed = computed(() => reconfirm.value.every(s => reconfirmed.value.includes(s.id)) &&
  !selectedRows.value.some(s => unavailable(s.id)) && (!independent.value || !!test.value))
const steps = computed(() => selectedIsolationSteps(props.item,
  [...approved.value,...selectedRows.value].map(s => s.id), independent.value))
const runnable = computed(() => props.item.plan?.steps.filter(s => s.write && steps.value.includes(s.key)) ?? [])
const ready = computed(() => confirmed.value && runnable.value.length > 0)
const partial = computed(() => steps.value.length !== props.item.plan?.steps.length)
const requiresNewStep = computed(() => !!grant.value?.stepKeys &&
  steps.value.some(key => !grant.value!.stepKeys!.includes(key)))
const count = computed(() => selectedRows.value.length + reconfirmed.value.length + Number(independent.value && !retainedTest.value))
const startLabel = computed(() => {
  if (!ready.value) return '仅确认所选'
  if (partial.value) return '仅推进已确认部分'
  return count.value ? '同意所列 ' + count.value + ' 项并开始' : '按当前许可继续'
})
const canApprove = computed(() => live.value && !props.item.writeHolds?.length && !props.item.takenOver &&
  !props.item.readOnly && !props.item.deferred && !grant.value?.verifying && !full.value &&
  props.item.plan?.confirmation !== 'required' && (approved.value.length || allPending.value.length) &&
  !props.item.rounds.some(r => !r.endedAt))
const disabled = computed(() => loading.value || props.busy || version.value !== props.item.version)
const member = (id: string) => props.item.audience?.members.find(m => m.id === id)
const name = (id: string) => member(id)?.name || id
const project = (id: string) => props.item.home?.members.find(p => p.projectId === id)?.name || id
const time = (value: string) => new Date(value).toLocaleString('zh-CN',{ hour12: false })
const description = computed(() => {
  const m = props.item
  if (!m.isolation) return ''
  if (m.isolation.suspended) return ''
  if (!valid.value) return '本次许可已到期，重新核对后才能继续。'
  if (!full.value) {
    const projects = activeSteps.value.filter(s => s.write).map(s => project(s.projectId))
    return projects.length
      ? projects.join('、') + (m.isolation.background ? ' · 允许限时后台' : ' · 仅限前台') + '，有效至 ' + time(m.isolation.expiresAt) + '。其余步骤待核对。'
      : '已保留所选许可，仍需补齐本次隔离修改或独立验证范围。'
  }
  return (m.isolation.background ? '本机服务在线时可继续' : '仅在本事项窗口打开时继续') + '，有效至 ' + time(m.isolation.expiresAt)
})
const feedback = computed(() => props.item.version !== version.value ? '原事项已变化，请关闭后重新核对。' : error.value)

let request = 0
function close() {
  request++
  loading.value = false
  modal.value = undefined
  preview.value = undefined
  artifacts.value = undefined
  error.value = ''
}
watch([() => props.item.id, () => props.manage], close)
onScopeDispose(close)
watch(ready, value => { if (!value) background.value = false })
function chooseRequired() {
  selected.value = pending.value.filter(s => !unavailable(s.id)).map(s => s.id)
  reconfirmed.value = reconfirm.value.map(s => s.id)
  if (!targetIds.value) independent.value = !!test.value
}
async function open(action: NonNullable<typeof modal.value>) {
  if (loading.value || props.busy) return
  close()
  const token = request
  version.value = props.item.version
  modal.value = action
  if (action === 'withdraw') return
  loading.value = true
  try {
    if (action === 'artifacts') {
      const result = await inspectIsolation(props.item,action)
      if (token === request && result.matterId === props.item.id) artifacts.value = result
    } else {
      rejecting.value = false
      selected.value = []
      reconfirmed.value = []
      reuse.value = grant.value?.reuseProjectIds ?? []
      independent.value = false
      background.value = false
      const result = await inspectIsolation(props.item,'preview')
      if (token !== request) return
      preview.value = result
      selected.value = pending.value.filter(s => !unavailable(s.id)).map(s => s.id)
      independent.value = !!retainedTest.value || (!targetIds.value && !renewing.value && !!test.value)
    }
  } catch (cause) {
    if (token === request) error.value = errorMessage(cause)
  } finally {
    if (token === request) loading.value = false
  }
}
function openApproval(ids?: string[]) {
  if (!canApprove.value || loading.value || props.busy) return
  targetIds.value = ids?.length ? [...ids] : undefined
  void open('approve')
}
function openArtifacts() {
  if (!props.manage || props.item.status !== 'completed' || !grant.value || loading.value || props.busy) return false
  void open('artifacts')
  return true
}
defineExpose({ openApproval, openArtifacts })

async function confirm(action: 'approveScope' | 'rejectScope' | 'terminate') {
  if (disabled.value) return
  const token = request
  const choice = preview.value
  const common = { requestId: crypto.randomUUID(), matterId: props.item.id, version: version.value }
  loading.value = true
  error.value = ''
  try {
    if (action === 'terminate') await props.submit({ ...common, action, withdraw: true })
    else if (action === 'rejectScope') {
      if (!rejecting.value || !selectedRows.value.length) return
      await props.submit({ ...common, action, scopeIds: selectedRows.value.map(s => s.id) })
    }
    else if (choice && !expired(choice.expiresAt)) await props.submit({
      ...common, action, scopeIds: selectedRows.value.map(s => s.id), isolation: {
        digest: choice.digest, expiresAt: choice.expiresAt, independent: independent.value,
        applicationDigest: independent.value ? (retainedTest.value ? grant.value?.application?.digest : choice.application?.digest) : undefined,
        reuseProjectIds: [...reuse.value], reconfirmScopeIds: [...reconfirmed.value],
        runSelected: ready.value, background: ready.value && background.value,
      },
    })
    if (token === request) close()
  } catch (cause) {
    if (token === request) error.value = errorMessage(cause)
  } finally {
    if (token === request) loading.value = false
  }
}

async function keepRule(questionId: string) {
  const m = props.item
  if (loading.value || props.busy || !m.ruleQuestion) return
  loading.value = true
  error.value = ''
  const token = request
  try {
    await props.submit({ action: 'decision', requestId: crypto.randomUUID(), matterId: m.id,
      version: m.version, keepRuleId: questionId, reason: '按确认版继续' })
  } catch (cause) {
    if (token === request) error.value = errorMessage(cause)
  } finally {
    if (token === request) loading.value = false
  }
}

async function download() {
  if (disabled.value) return
  const token = request
  loading.value = true
  error.value = ''
  try {
    // Check access again at handoff. Do not fall back to a previously loaded preview.
    const result = await inspectIsolation(props.item,'artifacts')
    if (token !== request || result.matterId !== props.item.id || props.item.version !== version.value) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{ type: 'application/json' }))
    link.download = 'YSS-' + result.spec.version.slice(0,10) + '-' + result.deliveryId.slice(0,10) + '.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10000)
  } catch (cause) {
    if (token === request) {
      artifacts.value = undefined
      error.value = errorMessage(cause)
    }
  } finally {
    if (token === request) loading.value = false
  }
}

const { pause, resume } = useIntervalFn(async () => {
  try { await inspectIsolation(props.item,'heartbeat') }
  catch { /* Only the server may resume or suspend work. */ }
}, 4000, { immediate: false })
watch(() => live.value && valid.value && (full.value || activeSteps.value.length > 0) && !grant.value?.background && !props.item.takenOver && !props.item.writeHolds?.length,
  active => active ? resume() : pause(), { immediate: true })
</script>

<template>
  <div v-if="manage && (live || (item.status === 'completed' && grant))" class="flex flex-wrap items-center gap-2 text-xs">
    <template v-if="live">
      <section v-for="q in pendingRules(item)" :key="q.id" class="w-full space-y-1.5 rounded-md border p-3 leading-5">
        <strong>{{ q.checkId }} · 需要我决定</strong>
        <p>确认版要求 · {{ q.expected }}</p>
        <p>补充说明 · {{ q.supplement }}</p>
        <p class="text-muted-foreground">已暂停 {{ q.affected.map(project).join('、') }} 的相关工作。建议保留确认版，按原授权复验。其他结果保留。</p>
        <Button size="sm" :disabled="busy || loading" @click="keepRule(q.id)">按确认版继续</Button>
      </section>
      <p v-if="error && !modal" role="alert" class="text-destructive">{{ error }}</p>
      <span v-if="description" class="text-muted-foreground">{{ description }}</span>
      <Button v-if="canApprove" type="button" size="sm" :disabled="busy" @click="openApproval()">
        <ShieldCheck />{{ grant ? '核对剩余许可' : '核对并授权' }}
      </Button>
      <Button v-if="grant" type="button" size="sm" variant="outline" :disabled="busy" @click="open('withdraw')">撤回授权并终止</Button>
    </template>
    <Button v-else type="button" size="sm" :variant="grant?.application ? 'outline' : 'default'" :disabled="busy" @click="open('artifacts')">
      <Download />取回变更
    </Button>
    <Dialog :open="!!modal" @update:open="v => { if (!v) close() }">
      <DialogContent :layer-z-index="220" class="max-h-[88dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{{ modal === 'withdraw' ? '撤回本次授权并终止' : modal === 'artifacts' ? '受测版本与变更' : '核对本次许可' }}</DialogTitle>
          <DialogDescription class="break-words">
            {{ item.specSource?.title }} · 确认版 {{ item.specSource?.version.slice(0,10) }}
            <span v-if="item.home"> · Home {{ item.home.name }}</span>
          </DialogDescription>
        </DialogHeader>
        <p v-if="loading" role="status" class="text-sm text-muted-foreground">正在核对原件与执行状态…</p>
        <p v-if="feedback" role="alert" class="text-sm text-destructive">{{ feedback }}</p>
        <p v-if="modal === 'withdraw'" class="text-sm leading-6">撤回本事项的修改、独立验证和限时后台许可，停止新派工。已产生成果和历史记录保留。执行端未确认退出前仍显示正在停止。</p>
        <div v-if="modal === 'approve' && preview && !rejecting" class="space-y-3 text-sm">
          <p class="text-xs leading-5 text-muted-foreground">
            {{ item.checks.length }} 项验收 · 剩余 {{ Math.max(0,item.budget.maxRounds-item.budget.usedRounds) }} 轮，
            累计可用 {{ Math.max(0,Math.ceil((item.budget.maxActiveMs-item.budget.usedActiveMs)/60000)) }} 人分钟
            <br>有效至 {{ time(preview.expiresAt) }}
          </p>
          <p v-if="valid && !renewing && (approved.length || retainedTest)" class="text-xs leading-5 text-muted-foreground">
            已确认
            <span v-for="s in approved" :key="s.id" class="break-all"> · {{ name(s.assistantId) }} / {{ project(s.projectId) }} / {{ s.scope }}</span>
            <span v-if="retainedTest"> · {{ name(preview.reviewerId) }} 独立验证</span>
          </p>
          <div class="flex items-center justify-between">
            <strong>{{ targetIds ? '当前成员的申请' : '本次需要的许可' }}</strong>
            <Button v-if="targetIds" variant="ghost" size="sm" @click="openApproval()">查看全部申请</Button>
            <Button variant="ghost" size="sm" type="button" :disabled="disabled" @click="chooseRequired">勾选必需项</Button>
          </div>
          <div class="divide-y rounded-lg border">
            <Label v-for="s in reconfirm" :key="'renew-' + s.id" class="flex cursor-pointer gap-3 px-3 py-2.5">
              <span class="min-w-0 flex-1 leading-5 break-words">
                重新核对 · {{ name(s.assistantId) }} · {{ project(s.projectId) }}
                <small class="block break-all text-muted-foreground">{{ member(s.assistantId)?.service }} · {{ reuse.includes(s.projectId) ? '只读复用' : '仅改隔离副本' }} / {{ s.scope }}</small>
                <small class="block text-muted-foreground">{{ s.impact }}</small>
              </span>
              <Checkbox :model-value="reconfirmed.includes(s.id)" :disabled="disabled"
                @update:model-value="v => reconfirmed = v === true ? [...reconfirmed,s.id] : reconfirmed.filter(id => id !== s.id)" />
            </Label>
            <Label v-for="r in preview.reusable.filter(r => pending.some(s => s.projectId === r.projectId) &&
              !allPending.some(s => s.projectId === r.projectId && (unavailable(s.id) || !pending.includes(s))))" :key="'reuse-' + r.projectId" class="flex cursor-pointer gap-3 px-3 py-2.5">
              <span class="min-w-0 flex-1 leading-5 break-words">
                仅复用 {{ project(r.projectId) }} · {{ r.branch || '当前检出' }}
                <small class="block break-all text-muted-foreground">核验 {{ r.head.slice(0,10) }} 的 {{ r.files.join('、') }} 并交给独立测试。此工程不授权修改。</small>
              </span>
              <Checkbox :model-value="reuse.includes(r.projectId)" :disabled="disabled || grant?.reuseProjectIds?.includes(r.projectId)"
                @update:model-value="v => toggleReuse(r.projectId,v === true)" />
            </Label>
            <Label v-for="s in pending" :key="s.id" class="flex cursor-pointer gap-3 px-3 py-2.5">
              <span class="min-w-0 flex-1 leading-5 break-words">
                {{ name(s.assistantId) }} · {{ project(s.projectId) }}
                <small class="block break-all text-muted-foreground">{{ member(s.assistantId)?.service }} · {{ reuse.includes(s.projectId) ? '只读复用' : '仅改隔离副本' }} / {{ s.scope }}</small>
                <small v-if="unavailable(s.id)" class="block text-destructive">{{ unavailable(s.id) }}可先办理其他工程。</small>
                <small v-else class="block text-muted-foreground">{{ s.impact }} · {{ preview.verification.filter(v => v.projectId === s.projectId && !v.independent).map(v => v.name).join('、') }}</small>
              </span>
              <Checkbox :model-value="selected.includes(s.id)" :disabled="disabled || reuse.includes(s.projectId)"
                @update:model-value="v => selected = v === true ? [...selected,s.id] : selected.filter(id => id !== s.id)" />
            </Label>
            <Label v-if="!retainedTest && !targetIds" class="flex cursor-pointer gap-3 px-3 py-2.5">
              <span class="min-w-0 flex-1 leading-5 break-words">
                {{ name(preview.reviewerId) }} · {{ member(preview.reviewerId)?.project || (test && project(test.projectId)) || '验收工程' }}
                <small class="block text-muted-foreground">{{ member(preview.reviewerId)?.service }} · 读取各端候选，独立联调与复验</small>
                <small v-if="test" class="block text-muted-foreground">{{ test.name }} · {{ preview.reviewerHead.slice(0,10) }}</small>
                <small v-else class="block text-destructive">{{ preview.applicationIssue || '需要一个启用的逐条验收验证器。' }}可先办理已就绪的工程。</small>
                <small v-if="test && preview.application" class="block text-foreground">{{ preview.application.name }} · 按本次授权在本机隔离构建、启动和实测，不访问业务库。</small>
              </span>
              <Checkbox v-model="independent" :disabled="disabled || !test" />
            </Label>
            <Label class="flex cursor-pointer gap-3 px-3 py-2.5">
              <ShieldCheck class="size-4" />
              <span class="min-w-0 flex-1 leading-5">
                关闭窗口后继续 <small class="font-normal text-muted-foreground">可选</small>
                <small class="block text-muted-foreground">仅限本机服务在线，交付、撤回或到期即结束。</small>
              </span>
              <Checkbox v-model="background" :disabled="disabled || !ready" />
            </Label>
          </div>
          <p class="flex items-center gap-1 text-xs text-muted-foreground"><LockKeyhole class="size-3.5" />不写回原工程，不提交、不发布。新工作单独核权。</p>
          <p role="status" class="text-xs text-muted-foreground">
            {{ expired(preview.expiresAt) ? '许可已到期，请关闭后重新核对。' : ready ? (background ? '限时后台' : '仅限前台') + ' · ' + runnable.map(s => project(s.projectId)).join('、') : '仅保存本次选择，范围齐备后再执行。' }}
            <span v-if="partial">未选申请保持待处理，待决定的步骤不会自动获得后台许可。</span>
          </p>
        </div>
        <div v-if="artifacts" class="min-w-0 space-y-2 text-sm">
          <p class="break-all text-xs">交付版本 {{ artifacts.deliveryId }}</p>
          <p class="text-muted-foreground">{{ artifacts.evidence.length }} 项实测。下载文件包含受测变更前后内容、适用基线和实测依据。原工程未修改。</p>
          <section v-for="c in artifacts.candidates" :key="c.id" class="min-w-0 rounded-md border p-3">
            <strong>{{ project(c.projectId) }} · {{ name(c.author) }}{{ c.sourceKind === 'baseline' ? ' · 复用原分支' : '' }}</strong>
            <p class="my-1 break-all text-xs text-muted-foreground">基线 {{ c.baseline }}<br>候选 {{ c.id }}</p>
            <p v-if="c.inherited" class="break-all text-xs text-muted-foreground">
              沿用交付版 {{ c.inherited.deliveryId.slice(0,10) }} · {{ c.inherited.paths.join('、') }}
            </p>
            <details v-for="f in c.files" :key="f.path" class="mt-2">
              <summary class="cursor-pointer break-all">{{ c.sourceKind === 'baseline' ? '复用' : f.after ? (f.before ? '修改' : '新增') : '删除' }} · {{ f.path }}</summary>
              <template v-for="key in (['before','after'] as const)" :key="key">
                <small>{{ key === 'before' ? '变更前' : '受测内容' }}{{ f[key]?.executable ? ' · 可执行' : '' }}</small>
                <pre class="max-h-44 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap break-all">{{ f[key]?.text ?? '无此文件' }}</pre>
              </template>
            </details>
          </section>
        </div>
        <DialogFooter class="gap-2">
          <template v-if="modal === 'approve' && rejecting">
            <p class="text-sm break-all" role="alert">仅拒绝 {{ selectedRows.map(s => name(s.assistantId) + ' / ' + project(s.projectId) + ' / ' + s.scope).join('、') }}。其余申请和已有授权保持不变。</p>
            <Button variant="outline" @click="rejecting = false">返回</Button>
            <Button variant="destructive" :disabled="disabled || !selectedRows.length" @click="confirm('rejectScope')">确认拒绝所选</Button>
          </template>
          <template v-else>
            <Button v-if="modal === 'approve' && preview && selectedRows.length" variant="ghost" :disabled="disabled" @click="rejecting = true">拒绝所选修改</Button>
            <Button variant="outline" @click="close">{{ modal === 'artifacts' ? '关闭' : modal === 'approve' ? '稍后处理' : '取消' }}</Button>
            <Button v-if="modal === 'approve' && preview" :disabled="disabled || !confirmed || expired(preview.expiresAt) || (!count && !requiresNewStep)" @click="confirm('approveScope')">
              <Check />{{ startLabel }}
            </Button>
          </template>
          <Button v-if="modal === 'withdraw'" variant="destructive" :disabled="disabled" @click="confirm('terminate')">确认撤回并终止</Button>
          <Button v-if="artifacts" :disabled="disabled" @click="download"><Download />下载受测成果</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

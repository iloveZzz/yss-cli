<script setup lang="ts">
import { ArrowDownToLine, ArrowUpFromLine, Check, CircleAlert, ClipboardList, GitBranch, GitCompareArrows, History, Link2, Monitor, Wifi, WifiOff } from '@lucide/vue'
import { computed, nextTick, reactive, shallowRef, watch } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { demo, deviceLabels, projects, type Decision, type ProgressRecord, type RestoredWorkspace } from '@/demo'
import { useSyncDemo, type SyncScenario } from '@/useSyncDemo'

const props = defineProps<{ restored: RestoredWorkspace | null }>()
const sync = useSyncDemo()
const { device, scenario, local, matchingCheckout, conflict, publishable } = sync
watch(() => props.restored, (restored) => {
  if (restored) sync.adoptRestored(restored.olderCheckout)
})

const scenarios: { id: SyncScenario; name: string }[] = [
  { id: 'normal', name: '同步可用' },
  { id: 'writeDenied', name: '分支只有读权限' },
  { id: 'readDenied', name: '仓库不可读取' },
  { id: 'lostReply', name: '发布后响应中断' },
  { id: 'bindingAmbiguous', name: '同名 Spec 登记歧义' },
  { id: 'newRound', name: '另一端已开启新一轮' },
]
function chooseScenario(value: unknown) {
  const selected = scenarios.find(({ id }) => id === value)
  if (selected) sync.setScenario(selected.id)
}

const latestDecision = computed(() => [...local.value.known, ...local.value.pending].reverse().find(
  (record) => record.round === local.value.round && record.kind !== 'report',
))
const firstRound = computed(() => local.value.round === demo.round)
const verifiedDecision = computed(() => {
  if (conflict.value) return '决定待处理'
  if (!matchingCheckout.value || !firstRound.value) return '证据待核实'
  const last = latestDecision.value
  if (last?.kind === 'decision' || last?.kind === 'resolution') return last.decision === '确认' ? '验收已确认' : '已退回'
  return '待确认'
})
const currentReports = computed(() => local.value.known.filter((item) => item.round === local.value.round))
const oldReports = computed(() => local.value.known.filter((item) => item.round !== local.value.round))
const revisionLabel = computed(() => local.value.seenRevision === null ? '尚未读取共享进度' : `r${String(local.value.seenRevision).padStart(2, '0')}`)
const workbenchPath = computed(() => device.value === 'windows' && props.restored ? props.restored.directory : '')
const localProjectPath = computed(() => device.value === 'windows' ? projects[0].path : projects[0].source)

type DialogKind = 'bind' | 'report' | 'decision' | 'publish' | 'conflict'
const dialog = shallowRef<DialogKind | null>(null)
const trigger = shallowRef<HTMLElement | null>(null)
const draft = reactive({ report: '', decision: '', selected: '确认' as Decision })
const fieldError = shallowRef('')
const previewRecords = shallowRef<ProgressRecord[]>([])
const previewRevision = shallowRef<number | null>(null)
const previewHasHeldRecords = shallowRef(false)
const dialogCopy: Record<DialogKind, { title: string; description: string }> = {
  bind: { title: '核对同步绑定', description: '核对本机登记、主文件和共享位置。' },
  report: { title: '记录进展', description: '进展先保存到本机。联网后可发布到同步分支。' },
  decision: { title: '记录验收决定', description: '这条决定采用当前轮次和已核实证据。' },
  publish: { title: '发布进度', description: '这些记录将对拥有 Spec 仓读权限的成员可见。' },
  conflict: { title: '处理验收决定', description: '两条决定来自同一轮、同一验收范围。选择适用的结论后，可另行发布。' },
}

function openDialog(kind: DialogKind, event: MouseEvent) {
  trigger.value = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  fieldError.value = ''
  if (kind === 'publish') {
    previewRecords.value = [...publishable.value]
    previewRevision.value = local.value.seenRevision
    previewHasHeldRecords.value = previewRecords.value.length < local.value.pending.length
  }
  dialog.value = kind
}

function returnFocus(event: Event) {
  event.preventDefault()
  const original = trigger.value
  void nextTick(() => {
    if (original?.isConnected && !original.matches(':disabled, [aria-disabled="true"]')) original.focus()
    else document.getElementById('sync-heading')?.focus()
  })
}

function save() {
  const mode = dialog.value
  if (mode !== 'report' && mode !== 'decision') return
  const text = draft[mode].trim()
  if (!text) {
    fieldError.value = mode === 'report' ? '请输入进展摘要。' : '请输入验收决定的依据。'
    document.getElementById('record-summary')?.focus()
    return
  }
  if (mode === 'report') sync.saveReport(text)
  else sync.saveDecision(draft.selected, text)
  draft[mode] = ''
  dialog.value = null
}

function publish() {
  sync.publish(previewRecords.value.map(({ id }) => id), previewRevision.value)
  dialog.value = null
}

function chooseDecision(choice: 'shared' | 'pending') {
  if (sync.resolveConflict(choice)) dialog.value = null
  else fieldError.value = local.value.feedback
}

function kindLabel(item: ProgressRecord) {
  if (item.kind === 'report') return '实施进展'
  if (item.kind === 'resolution') return `决定已处理 · ${item.decision}`
  return `验收决定 · ${item.decision}`
}
</script>

<template>
  <header class="page-header spec-page-header">
    <div>
      <p class="breadcrumb">规格管理 <span>/</span> 生命周期</p>
      <h1 id="sync-heading" tabindex="-1">{{ demo.specTitle }}</h1>
      <p class="page-description"><code>{{ demo.specId }}</code> <span class="separator" aria-hidden="true"></span> <span>{{ demo.specPath }}</span></p>
    </div>
    <Badge variant="outline" class="device-tag"><Monitor aria-hidden="true" /> {{ deviceLabels[device] }}</Badge>
  </header>

  <div class="task-grid sync-grid">
    <div class="main-stack">
      <section v-if="local.round" class="panel" aria-labelledby="round-heading">
        <div class="section-heading">
          <div class="section-icon"><ClipboardList aria-hidden="true" /></div>
          <div><h2 id="round-heading">本轮生命周期</h2><p>完成客户标签批量调整和验收</p></div>
          <Badge variant="secondary" class="version-tag">{{ local.round }}</Badge>
        </div>
        <div v-if="workbenchPath" class="message success"><Check aria-hidden="true" /><span>从归档打开 <code>{{ workbenchPath }}</code>。原 Spec 与历史已恢复。</span></div>
        <dl class="phase-lines">
          <div><dt>规格</dt><dd><Badge variant="secondary" :class="firstRound ? 'state-good' : 'state-attention'">{{ firstRound ? '已确认' : '待核实' }}</Badge><span>{{ firstRound ? '原规格范围和验收引用可回看' : '按本轮范围核实' }}</span></dd></div>
          <div><dt>实施</dt><dd><Badge variant="secondary" :class="firstRound && matchingCheckout ? 'state-blue' : 'state-attention'">{{ firstRound && matchingCheckout ? '进行中' : '证据待核实' }}</Badge><span>{{ !firstRound ? '待补本轮证据' : matchingCheckout ? '当前检出与已有报告匹配' : `当前检出 ${local.checkout}，报告采用 ${demo.checkout}` }}</span></dd></div>
          <div><dt>验证</dt><dd><Badge variant="secondary" :class="verifiedDecision === '验收已确认' ? 'state-good' : 'state-attention'">{{ verifiedDecision }}</Badge><span>{{ firstRound ? demo.evidence : '待核实本轮验收引用' }}</span></dd></div>
        </dl>
        <div v-if="!matchingCheckout" class="message attention" role="status"><CircleAlert aria-hidden="true" /><span>当前检出与报告采用版本不同。原确认历史可读。切回匹配检出后重新核实。</span></div>
        <div class="action-row">
          <Button type="button" variant="outline" class="control" @click="openDialog('report', $event)">记录进展</Button>
          <Button type="button" variant="outline" class="control" :disabled="!!conflict || !matchingCheckout || !firstRound || local.pending.some((item) => item.kind !== 'report' && item.round === local.round)" @click="openDialog('decision', $event)">记录验收决定</Button>
        </div>
      </section>
      <section v-else class="panel empty-panel" aria-labelledby="no-round">
        <div class="section-icon"><GitBranch aria-hidden="true" /></div>
        <h2 id="no-round">尚未读取共享进度</h2>
        <p>本机主 Spec 可读。{{ local.bound ? '从同步分支拉取目标和历史。' : '先核对同步绑定，再拉取原目标和记录。' }}</p>
      </section>

      <section v-if="conflict" class="panel conflict-panel" aria-labelledby="conflict-heading">
        <div class="section-heading">
          <div class="section-icon amber"><GitCompareArrows aria-hidden="true" /></div>
          <div><h2 id="conflict-heading">验收决定待处理</h2><p>{{ local.round }} · 验证 · {{ demo.evidence }}</p></div>
          <Badge variant="secondary" class="state-attention">有冲突</Badge>
        </div>
        <div class="decision-grid">
          <div class="decision-source"><span>共享记录 · {{ deviceLabels[conflict.shared.device] }}</span><strong>{{ conflict.shared.decision }}</strong><p>{{ conflict.shared.summary }}</p></div>
          <div class="decision-source"><span>本机待发布 · {{ deviceLabels[conflict.pending.device] }}</span><strong>{{ conflict.pending.decision }}</strong><p>{{ conflict.pending.summary }}</p></div>
        </div>
        <Button type="button" variant="outline" class="control" @click="openDialog('conflict', $event)">核对并处理</Button>
      </section>

      <section v-if="local.round" class="panel" aria-labelledby="history-heading">
        <div class="section-heading">
          <div class="section-icon"><History aria-hidden="true" /></div>
          <div><h2 id="history-heading">进展与确认历史</h2><p>按记录所属轮次查看</p></div>
        </div>
        <ul class="history-list">
          <li v-for="item in currentReports" :key="item.id" class="history-row">
            <div><strong>{{ kindLabel(item) }}</strong><p>{{ item.summary }}</p><p v-if="item.kind === 'resolution'" class="note">原决定 · {{ item.candidates.map((source) => `${deviceLabels[source.device]} ${source.decision} · ${source.summary}`).join(' / ') }}</p></div>
            <Badge variant="outline">{{ deviceLabels[item.device] }}</Badge>
          </li>
          <li v-for="item in oldReports" :key="item.id" class="history-row">
            <div><strong>原轮 {{ item.round }} · {{ kindLabel(item) }}</strong><p>{{ item.summary }}</p></div><Badge variant="outline">历史</Badge>
          </li>
          <li class="history-row">
            <div><strong>原人工确认 · 规格范围</strong><p>{{ demo.round }} · 保留确认时的规格范围及来源</p></div>
            <Badge variant="secondary" class="state-good">已确认</Badge>
          </li>
        </ul>
      </section>
    </div>

    <aside class="support-stack" aria-label="同步进度和模拟条件">
      <section class="panel sync-panel" aria-labelledby="publish-heading">
        <div class="section-heading">
          <div class="section-icon blue"><GitBranch aria-hidden="true" /></div>
          <div><h2 id="publish-heading">跨设备同步</h2><p>{{ demo.repository }} <span aria-hidden="true">/</span> {{ demo.branch }}</p></div>
        </div>
        <div v-if="!local.bound" class="binding-empty"><p>将本机登记绑定到共享进度。</p><Button type="button" class="control" @click="openDialog('bind', $event)"><Link2 aria-hidden="true" /> 配置同步</Button></div>
        <template v-else>
          <dl class="details-list">
            <div><dt>上次读取</dt><dd>{{ revisionLabel }}</dd></div>
            <div><dt>本机待发布</dt><dd class="pending-count">{{ local.pending.length }} 条</dd></div>
          </dl>
          <ul v-if="local.pending.length" class="pending-list" aria-label="本机待发布记录">
            <li v-for="item in local.pending" :key="item.id"><strong>{{ kindLabel(item) }} <span v-if="item.round !== local.round">· 原轮 {{ item.round }}</span></strong><p>{{ item.summary }}</p></li>
          </ul>
          <div class="action-row sync-actions">
            <Button type="button" variant="outline" class="control" @click="sync.pull"><ArrowDownToLine aria-hidden="true" /> {{ local.unknownResult ? '核对发布结果' : '拉取进度' }}</Button>
            <Button type="button" class="control" :disabled="!publishable.length || local.unknownResult" @click="openDialog('publish', $event)"><ArrowUpFromLine aria-hidden="true" /> 发布进度</Button>
          </div>
        </template>
        <div v-if="local.feedback" class="message sync-feedback" :class="local.feedbackTone" :role="local.feedbackTone === 'error' ? 'alert' : 'status'">
          <Check v-if="local.feedbackTone === 'success'" aria-hidden="true" /><CircleAlert v-else aria-hidden="true" /><span>{{ local.feedback }}</span>
        </div>
      </section>
      <section class="panel support-panel scenario-panel" aria-labelledby="simulation-heading">
        <h2 id="simulation-heading">原型中的设备和条件</h2>
        <div class="device-switch" role="group" aria-label="设备">
          <Button v-for="(label, key) in deviceLabels" :key="key" type="button" variant="outline" class="control" :class="{ 'option-selected': device === key }" :aria-pressed="device === key" @click="device = key">{{ label }}</Button>
        </div>
        <div class="sim-fields">
          <Button type="button" variant="outline" class="control network-toggle" @click="local.online = !local.online">
            <Wifi v-if="local.online" aria-hidden="true" /><WifiOff v-else aria-hidden="true" /> 网络 · {{ local.online ? '在线' : '离线' }}
          </Button>
          <div class="field-stack">
            <Label for="checkout-select">本机检出</Label>
            <Select v-model="local.checkout">
              <SelectTrigger id="checkout-select" class="control scenario-select"><SelectValue /></SelectTrigger>
              <SelectContent position="popper"><SelectItem :value="demo.checkout">匹配版本 {{ demo.checkout }}</SelectItem><SelectItem :value="demo.oldCheckout">较早版本 {{ demo.oldCheckout }}</SelectItem></SelectContent>
            </Select>
          </div>
          <div class="field-stack">
            <Label for="sync-scenario">同步条件</Label>
            <Select :model-value="scenario" @update:model-value="chooseScenario">
              <SelectTrigger id="sync-scenario" class="control scenario-select"><SelectValue /></SelectTrigger>
              <SelectContent position="popper"><SelectItem v-for="item in scenarios" :key="item.id" :value="item.id">{{ item.name }}</SelectItem></SelectContent>
            </Select>
          </div>
        </div>
      </section>
    </aside>
  </div>

  <Dialog :open="dialog !== null" @update:open="(open) => { if (!open) dialog = null }">
    <DialogContent v-if="dialog" class="review-dialog" :show-close-button="false" @close-auto-focus="returnFocus">
      <DialogHeader>
        <DialogTitle>{{ dialogCopy[dialog].title }}</DialogTitle>
        <DialogDescription>{{ dialogCopy[dialog].description }}</DialogDescription>
      </DialogHeader>
      <div v-if="dialog === 'bind'" class="dialog-body">
        <dl class="details-list">
          <div><dt>同步分支</dt><dd><code>{{ demo.repository }} / {{ demo.branch }}</code></dd></div>
          <div><dt>主 Spec</dt><dd>{{ demo.specTitle }} <code>{{ demo.specId }}</code><p><code>{{ demo.specPath }}</code></p></dd></div>
          <div><dt>本机工程</dt><dd><code>{{ localProjectPath }}</code></dd></div>
        </dl>
      </div>
      <form v-else-if="dialog === 'report' || dialog === 'decision'" id="record-form" class="dialog-body field-stack" @submit.prevent="save">
        <template v-if="dialog === 'decision'">
          <div class="record-context"><span>目标版本 <code>{{ local.round }}</code></span><span>{{ demo.evidence }}</span></div>
          <div class="action-row decision-choice" role="group" aria-label="验收决定">
            <Button v-for="choice in (['确认', '退回'] as const)" :key="choice" type="button" variant="outline" class="control" :class="{ 'option-selected': draft.selected === choice }" :aria-pressed="draft.selected === choice" @click="draft.selected = choice">{{ choice }}</Button>
          </div>
        </template>
        <Label for="record-summary">{{ dialog === 'report' ? '进展摘要' : '决定依据' }}</Label>
        <Textarea id="record-summary" v-model="draft[dialog]" rows="3" :aria-invalid="!!fieldError" :aria-describedby="fieldError ? 'record-error' : undefined" @update:model-value="fieldError = ''" />
        <p v-if="fieldError" id="record-error" class="field-error" role="alert">{{ fieldError }}</p>
      </form>
      <div v-else-if="dialog === 'publish'" class="dialog-body">
        <dl class="details-list">
          <div><dt>发布到</dt><dd><code>{{ demo.repository }} / {{ demo.branch }}</code></dd></div>
          <div><dt>目标版本</dt><dd>{{ local.round }} · 共享基线 {{ revisionLabel }}</dd></div>
        </dl>
        <ul class="pending-list publication-list" aria-label="本次发布记录">
          <li v-for="item in previewRecords" :key="item.id"><strong>{{ kindLabel(item) }} · {{ item.round }}</strong><p>{{ item.summary }}</p></li>
        </ul>
        <p v-if="previewHasHeldRecords" class="note">涉及冲突或需重新核实的记录继续留在本机。</p>
      </div>
      <div v-else-if="dialog === 'conflict' && conflict" class="dialog-body">
        <dl class="details-list">
          <div><dt>轮次与阶段</dt><dd>{{ local.round }} · 验证</dd></div>
          <div><dt>采用证据</dt><dd>{{ demo.evidence }} · <code>{{ demo.evidenceDigest }}</code></dd></div>
        </dl>
        <div class="decision-grid dialog-decisions">
          <div class="decision-source"><span>共享 · {{ deviceLabels[conflict.shared.device] }}</span><strong>{{ conflict.shared.decision }}</strong><p>{{ conflict.shared.summary }}</p></div>
          <div class="decision-source"><span>本机 · {{ deviceLabels[conflict.pending.device] }}</span><strong>{{ conflict.pending.decision }}</strong><p>{{ conflict.pending.summary }}</p></div>
        </div>
        <p v-if="fieldError" class="field-error" role="alert">{{ fieldError }}</p>
      </div>
      <DialogFooter class="review-footer">
        <Button type="button" variant="outline" class="control" @click="dialog = null">{{ dialog === 'conflict' ? '保留待处理' : '取消' }}</Button>
        <Button v-if="dialog === 'bind'" type="button" class="control" @click="sync.bind(); dialog = null">绑定此 Spec</Button>
        <Button v-if="dialog === 'report' || dialog === 'decision'" type="submit" form="record-form" class="control">保存到本机</Button>
        <Button v-if="dialog === 'publish'" type="button" class="control" @click="publish"><ArrowUpFromLine aria-hidden="true" /> 确认发布</Button>
        <template v-if="dialog === 'conflict'">
          <Button type="button" variant="outline" class="control" @click="chooseDecision('shared')">采用共享决定</Button>
          <Button type="button" class="control" @click="chooseDecision('pending')">采用本机决定</Button>
        </template>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

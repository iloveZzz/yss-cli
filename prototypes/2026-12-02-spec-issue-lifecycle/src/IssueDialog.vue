<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import OriginalIssueLink from './OriginalIssueLink.vue'
import { issueCandidates, nextRoundSpecVersion, phaseNames, targetLabels, type Decision, type DemoState } from './model'

export type DialogMode = 'bind' | 'next' | 'decision' | 'issue' | 'previous' | 'legacy' | 'progress' | 'publish'

const props = defineProps<{ open: boolean; mode: DialogMode; state: DemoState; drift: boolean }>()
const emit = defineEmits<{
  'update:open': [open: boolean]
  bind: [issue: string]
  next: [issue: string]
  decision: [kind: Decision, reason: string]
  progress: [summary: string]
  publish: []
  'return-focus': []
}>()

const candidateIssue = shallowRef('')
const decision = shallowRef<Decision>('reject')
const reason = shallowRef('')
const invalid = shallowRef('')
const isIssueSelection = computed(() => props.mode === 'bind' || props.mode === 'next')
const isForm = computed(() => isIssueSelection.value || ['decision', 'progress', 'publish'].includes(props.mode))
const reportRound = computed(() => props.mode === 'previous' ? props.state.previous : props.state.current)
const candidates = computed(() => issueCandidates[props.state.platform])
const titles: Record<DialogMode, string> = {
  bind: '绑定远程工单',
  next: '开启独立新轮',
  decision: '记录人工决定',
  issue: '查看工单状态',
  previous: '查看原轮记录',
  legacy: '查看切换前记录',
  progress: '记录本机进展',
  publish: '发布进度预览',
}
const descriptions: Record<DialogMode, string> = {
  bind: '核对工单与本轮范围，绑定生效后使用远程共享进度。',
  next: '新轮沿用主 Spec，选择另一条可用工单。',
  decision: '记录对当前轮和采用版本实际作出的决定。',
  issue: '查看最近一次读取的平台状态和 YSS 核对结果。',
  previous: '原工单保留结案、成果和晚到的检查结果。',
  legacy: '本轮切换前的本机目标、待发布记录和已共享记录。',
  progress: '保存本轮发生的进展，可从 Git 分支同步预览。',
  publish: '核对本轮拟写入 Git 分支的记录。',
}
const submitLabels = { bind: '确认绑定', next: '开启新轮', decision: '核对并保存', progress: '保存进展', publish: '确认发布' } as const
const submitLabel = computed(() => submitLabels[props.mode as keyof typeof submitLabels])

watch(() => props.mode, () => {
  candidateIssue.value = ''
  reason.value = ''
  invalid.value = ''
})
watch(() => props.open, (open) => {
  if (!open) return
  invalid.value = ''
  if (!reason.value) decision.value = props.drift ? 'cancel' : props.state.hold ? 'clear' : 'reject'
})

function submit() {
  invalid.value = ''
  if (isIssueSelection.value) {
    const candidate = candidates.value.find(item => item.issue === candidateIssue.value)
    if (!candidate || candidate.inUse || candidate.issue === props.state.current.issue) {
      invalid.value = candidate ? '该工单已关联其他轮次，请选择可用工单。' : '请选择一条范围相符的工单。'
      return
    }
    if (props.mode === 'bind') emit('bind', candidate.issue)
    else emit('next', candidate.issue)
  } else if (props.mode === 'decision' || props.mode === 'progress') {
    if (!reason.value.trim()) {
      invalid.value = props.mode === 'decision' ? '请填写实际决定的原因或出处。' : '请填写本次进展。'
      return
    }
    if (props.mode === 'decision') emit('decision', decision.value, reason.value.trim())
    else emit('progress', reason.value.trim())
    reason.value = ''
  } else if (props.mode === 'publish') emit('publish')
  emit('update:open', false)
}
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent
      class="workbench-dialog pi-sheet"
      :show-close-button="false"
      @close-auto-focus.prevent="emit('return-focus')"
      @interact-outside.prevent
    >
      <DialogHeader>
        <DialogTitle>{{ titles[mode] }}</DialogTitle>
        <DialogDescription>{{ descriptions[mode] }}</DialogDescription>
      </DialogHeader>

      <form v-if="isForm" class="dialog-form" @submit.prevent="submit">
        <div class="scope-preview">
          <strong>联系人导出</strong>
          <span>第 {{ mode === 'next' ? state.current.number + 1 : state.current.number }} 轮 · {{ mode === 'next' ? nextRoundSpecVersion : state.current.specVersion }} · AC-03、AC-04</span>
          <span>{{ targetLabels[mode === 'next' ? 'environment' : state.current.target] }}</span>
          <span v-if="drift && mode === 'decision'">平台观测为已关闭，最近核对结果为{{ phaseNames[state.current.phase] }}。</span>
        </div>
        <div v-if="isIssueSelection" class="field">
          <Label for="candidate">关联工单</Label>
          <Select v-model="candidateIssue" @update:model-value="invalid = ''">
            <SelectTrigger id="candidate" :aria-invalid="Boolean(invalid)" :aria-describedby="invalid ? 'action-error' : undefined">
              <SelectValue placeholder="选择已有工单" />
            </SelectTrigger>
            <SelectContent class="agent-select-content pi-sheet">
              <SelectItem v-for="item in candidates" :key="item.issue" :value="item.issue">
                {{ item.label }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div v-else-if="mode === 'publish'" class="scope-preview">
          <strong>产品规格 · yss/workbench-lifecycle</strong>
          <span>拟发布 {{ state.current.branchSync?.pending ?? 0 }} 条本机记录</span>
        </div>
        <div v-else-if="mode === 'progress'" class="field">
          <Label for="local-progress">本次进展</Label>
          <Textarea id="local-progress" v-model="reason" :aria-invalid="Boolean(invalid)" @update:model-value="invalid = ''" />
        </div>
        <template v-else>
          <div class="field">
            <Label for="decision-kind">决定</Label>
            <Select v-model="decision">
              <SelectTrigger id="decision-kind"><SelectValue /></SelectTrigger>
              <SelectContent class="agent-select-content pi-sheet">
                <SelectItem value="reject">退回验收</SelectItem>
                <SelectItem v-if="state.hold" value="clear">纠正已有退回</SelectItem>
                <SelectItem value="cancel">取消本轮</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div class="field">
            <Label for="decision-reason">原因或出处</Label>
            <Textarea
              id="decision-reason"
              v-model="reason"
              :aria-invalid="Boolean(invalid)"
              :aria-describedby="invalid ? 'action-error' : undefined"
              placeholder="填写实际决定的原因或可核对的出处"
              @update:model-value="invalid = ''"
            />
          </div>
        </template>
        <p v-if="invalid" id="action-error" class="field-error" role="alert">{{ invalid }}</p>
        <DialogFooter>
          <Button variant="outline" type="button" @click="emit('update:open', false)">返回</Button>
          <Button type="submit" class="primary-action">{{ submitLabel }}</Button>
        </DialogFooter>
      </form>

      <template v-else>
        <dl v-if="mode === 'issue'" class="facts">
          <div><dt>项目工单</dt><dd>{{ state.platform }} {{ state.current.issue }}</dd></div>
          <div><dt>平台观测</dt><dd>{{ state.receiptPending ? '待核对' : state.remoteState === 'open' ? '已打开' : '已关闭' }}</dd></div>
          <div><dt>处置结果</dt><dd>{{ phaseNames[state.current.phase] }}</dd></div>
          <div><dt>核对时间</dt><dd>{{ state.readAt }}</dd></div>
        </dl>
        <template v-if="mode === 'previous' && state.previous">
          <div class="scope-preview">
            <strong>第 {{ state.previous.number }} 轮 · {{ state.previous.issue }}</strong>
            <Badge variant="outline">{{ phaseNames[state.previous.phase] }}</Badge>
          </div>
          <ul class="dialog-history">
            <li v-for="entry in state.previous.entries" :key="entry.id">
              <strong>{{ entry.title }}</strong>
              <span>{{ entry.detail }}</span>
            </li>
          </ul>
        </template>
        <div v-if="mode === 'legacy'" class="scope-preview">
          <strong>本机 · 第 {{ state.current.number }} 轮</strong>
          <span>15:46 · 登记同一目标、规格版本 {{ state.current.specVersion }}、两项验收</span>
        </div>
        <div v-if="(mode === 'legacy' || mode === 'previous') && reportRound?.branchSync" class="scope-preview">
          <strong>切换前的 Git 分支记录</strong>
          <span>当时待发布 {{ reportRound.branchSync.pending }} 条 · 已共享 {{ reportRound.branchSync.shared }} 条</span>
        </div>
        <DialogFooter>
          <OriginalIssueLink
            v-if="(mode === 'previous' || mode === 'issue') && reportRound?.issue"
            :platform="state.platform"
            :issue="reportRound.issue"
          />
          <Button variant="outline" @click="emit('update:open', false)">关闭</Button>
        </DialogFooter>
      </template>
    </DialogContent>
  </Dialog>
</template>

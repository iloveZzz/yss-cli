<script setup lang="ts">
import { computed, ref } from 'vue'
import { createCoordinatorMandate, dispatchCoordinatorMandate, listCoordinatorMandates, resolveCoordinatorUpstream, resumeCoordinatorChild, revokeCoordinatorMandate, type CoordinatorMandateItem } from '@/services/workbench-bots'
import { useBotRecordActions } from '@/hooks/useBotRecordActions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'

const props = defineProps<{ readOnly: boolean; specId?: string; projects: Array<{ id: string; name: string }>; focusId?: string }>()
const emit = defineEmits<{ refreshOverview: [] }>()
const coordinators = ref<CoordinatorMandateItem[]>([])
const ended = (item: CoordinatorMandateItem) => ['completed', 'revoked', 'superseded'].includes(item.status)
const history = ref(false)
const states: Record<string, string> = {
  active: '进行中', completed: '已完成', revoked: '已撤权', revoking: '撤权中', suspended: '已暂停', superseded: '已替代',
  running: '执行中', waitingStage: '等待派发', paused: '已暂停', failedOrSuspended: '执行中断', upstreamChanged: '上游已变化',
  blockedByDependency: '等待依赖', revoking_paused: '撤权待核对', frozen: '已冻结', frozenWaived: '已豁免重跑',
}
const label = (projectId: string) => props.projects.find(item => item.id === projectId)?.name || projectId
const visible = computed(() => coordinators.value.filter(row => ended(row) === history.value))
const coordFormOpen = ref(false)
const projectSelectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '选择工程' },
  ...props.projects.map(p => ({ value: p.id, label: p.name })),
])
const coordSpecId = ref(props.specId ?? '')
const coordChildren = ref<Array<{ projectId: string; deliveryId: string; dependsOn: string; allowedPaths: string; sharedPaths: string; requiredVerifiers: string; maxRounds: number }>>([
  { projectId: '', deliveryId: '', dependsOn: '', sharedPaths: '', allowedPaths: 'src/', requiredVerifiers: '', maxRounds: 4 },
])

const { busy, errorBanner, statusBanner, runAction } = useBotRecordActions(async signal => {
  const result = await listCoordinatorMandates(signal)
  if (signal.aborted) return
  coordinators.value = result.items
  if (props.focusId) history.value = result.items.some(item => item.id === props.focusId && ended(item))
}, () => emit('refreshOverview'), {
  target: () => props.focusId && 'coord-' + props.focusId,
  clearRecords() {
    coordinators.value = []
  },
})
async function handleDispatchCoordinator(id: string) {
  await runAction(async () => {
    const result = await dispatchCoordinatorMandate(id)
    const details = result.skipped.map(item => item.projectId + ' · ' + item.reason)
    return ['本次派发 ' + result.dispatched.length + ' 个子仓。', ...details].join(' ')
  }, '已核对就绪子仓。')
}

async function handleResumeChild(id: string, projectId: string) {
  await runAction(async () => { await resumeCoordinatorChild(id, projectId) }, `已恢复子仓 ${label(projectId)}，等待核对执行状态。`)
}

async function handleResolveUpstream(id: string, projectId: string, action: 'rerun' | 'waive') {
  await runAction(async () => {
    await resolveCoordinatorUpstream(id, {
      projectId,
      action,
      ...(action === 'waive' ? { reason: '人工核对上游契约无破坏性影响，留痕豁免重跑' } : {}),
    })
  }, action === 'waive' ? `已留痕豁免子仓 ${projectId}。` : `已重置子仓 ${projectId} 按新上游重跑。`)
}

async function handleRevokeCoordinator(id: string) {
  await runAction(async () => {
    const result = await revokeCoordinatorMandate(id, { reason: '操作者撤销全部子仓授权' })
    return result.stalledNotice || (result.mandate.status === 'revoked' ? '全部子仓授权已撤回。' : '已请求撤回授权，正在等待子仓停止。')
  }, '已请求撤回授权。')
}

function addCoordinatorChild() {
  coordChildren.value.push({
    projectId: props.projects[coordChildren.value.length]?.id ?? '',
    deliveryId: '',
    dependsOn: '',
    sharedPaths: '',
    allowedPaths: 'src/',
    requiredVerifiers: '',
    maxRounds: 4,
  })
}

async function handleCreateCoordinator() {
  if (!coordSpecId.value.trim()) {
    errorBanner.value = '请填写目标 Spec ID。'
    return
  }
  const children = coordChildren.value
    .filter(c => c.projectId.trim())
    .map(c => ({
      projectId: c.projectId.trim(),
      ...(c.deliveryId.trim() ? { deliveryId: c.deliveryId.trim() } : {}),
      dependsOn: c.dependsOn.split(',').map(s => s.trim()).filter(Boolean),
      sharedPaths: c.sharedPaths.split(',').map(s => s.trim()).filter(Boolean),
      allowedPaths: c.allowedPaths.split(',').map(s => s.trim()).filter(Boolean),
      requiredVerifiers: c.requiredVerifiers.split(',').map(s => s.trim()).filter(Boolean),
      budget: { maxRounds: Math.max(1, c.maxRounds), maxActiveDurationMs: 20 * 60 * 1000 },
    }))
  if (children.length < 2 || children.some(row => !row.deliveryId || !row.requiredVerifiers.length || !row.allowedPaths.length)) {
    errorBanner.value = '请配置至少两个工程，填写各自的原交付任务 ID、写入范围和必跑验证项。'
    return
  }
  await runAction(async () => {
    await createCoordinatorMandate({
      specId: coordSpecId.value.trim(),
      children,
      globalBudget: {
        maxTotalRounds: children.reduce((sum, c) => sum + c.budget.maxRounds, 0),
        maxTotalActiveDurationMs: 60 * 60 * 1000,
      },
    })
    coordFormOpen.value = false
  }, '已创建跨仓编排。')
}


</script>

<template>
  <section class="min-w-0 space-y-3">
    <p v-if="errorBanner" role="alert" class="text-sm text-destructive">{{ errorBanner }}</p>
    <p v-if="statusBanner" role="status" class="text-sm text-muted-foreground">{{ statusBanner }}</p>
    <div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h4 class="text-sm font-medium">跨仓任务（{{ coordinators.length }}）</h4>
        <Button v-if="!readOnly" type="button" size="sm" variant="outline" @click="coordFormOpen = !coordFormOpen">
          {{ coordFormOpen ? '收起发起表单' : '发起跨仓任务' }}
        </Button>
      </div>
      <div v-if="coordFormOpen && !readOnly" class="mt-2 space-y-2 rounded-md border border-border p-3 text-xs">
        <p class="text-muted-foreground">下游只接收明确共享且验证通过的冻结文本文件。每个下游总计最多 64 个文件、64 KiB。留空不共享。</p>
        <Input v-model="coordSpecId" placeholder="目标 Spec ID（例如 2026-12-08-xxx）" />
        <div v-for="(child, idx) in coordChildren" :key="idx" class="grid gap-2 rounded border border-border/60 p-2 sm:grid-cols-3">
          <SingleSelect v-model="child.projectId" :options="projectSelectOptions" size="sm" aria-label="子仓工程" class="w-full" />
          <Input v-model="child.deliveryId" placeholder="绑定交付任务 ID（必填）" />
          <Input v-model="child.dependsOn" placeholder="依赖工程 ID（逗号分隔）" />
          <Input v-model="child.allowedPaths" placeholder="写路径白名单（逗号分隔）" />
          <Input v-model="child.sharedPaths" placeholder="允许下游读取的文件或目录（逗号分隔）" />
          <Input v-model="child.requiredVerifiers" placeholder="必跑验证项 ID（逗号分隔）" />
          <Input v-model.number="child.maxRounds" type="number" min="1" max="12" placeholder="最大轮次" />
        </div>
        <div class="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="ghost" @click="addCoordinatorChild">+ 添加子仓阶段</Button>
          <Button type="button" size="sm" :disabled="busy" @click="handleCreateCoordinator">创建跨仓编排</Button>
        </div>
      </div>
      <Button size="sm" variant="ghost" :aria-pressed="history" @click="history = !history">{{ history ? '返回在办' : '查看历史任务' }}</Button>
      <p v-if="!visible.length" class="mt-1 text-xs text-muted-foreground">{{ history ? '暂无历史任务。' : '当前没有在办的跨仓任务。' }}</p>
      <ul v-else class="mt-2 space-y-2">
        <li v-for="coord in visible" :key="coord.id" :id="'coord-' + coord.id" tabindex="-1" class="rounded-md border border-border p-3 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <strong>v{{ coord.version }} · {{ coord.specId }}（{{ states[coord.status] || coord.status }}）</strong>
            <span class="tabular-nums text-muted-foreground">全局轮次 {{ coord.usedTotalRounds }}/{{ coord.globalBudget.maxTotalRounds }}</span>
          </div>
          <div class="mt-2 grid gap-2 sm:grid-cols-2">
            <div v-for="child in coord.children" :key="child.projectId" class="rounded border border-border/70 p-2">
              <div class="flex items-center justify-between">
                <strong :title="child.projectId">{{ label(child.projectId) }}</strong>
                <span>{{ states[child.status] || child.status }}</span>
              </div>
              <div class="mt-0.5 text-muted-foreground">
                依赖：{{ child.dependsOn.map(label).join('、') || '无（阶段 1）' }} · 轮次 {{ child.usedRounds }}/{{ child.budget.maxRounds }}
              </div>
              <p v-if="child.suspendedReason" class="mt-1 text-amber-700 dark:text-amber-300">{{ child.suspendedReason }}</p>
              <p v-if="child.mixedModeNotice" class="mt-1 text-muted-foreground">{{ child.mixedModeNotice }}</p>
              <div v-if="!readOnly && !ended(coord) && coord.status !== 'revoking'" class="mt-1.5 flex flex-wrap gap-1.5">
                <Button v-if="child.status === 'paused' || child.status === 'failedOrSuspended'" type="button" size="sm" variant="outline" :disabled="busy" @click="handleResumeChild(coord.id, child.projectId)">恢复子仓</Button>
                <Button v-if="child.status === 'upstreamChanged'" type="button" size="sm" variant="outline" :disabled="busy" @click="handleResolveUpstream(coord.id, child.projectId, 'rerun')">按新上游重跑</Button>
                <Button v-if="child.status === 'upstreamChanged' && child.frozenOid" type="button" size="sm" variant="ghost" :disabled="busy" @click="handleResolveUpstream(coord.id, child.projectId, 'waive')">留痕豁免</Button>
              </div>
            </div>
          </div>
          <div v-if="!readOnly && !ended(coord) && coord.status !== 'revoking'" class="mt-2 flex gap-2">
            <Button type="button" size="sm" variant="outline" :disabled="busy" @click="handleDispatchCoordinator(coord.id)">派发就绪子仓</Button>
            <Button type="button" size="sm" variant="destructive" :disabled="busy" @click="handleRevokeCoordinator(coord.id)">撤销全部子仓授权</Button>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

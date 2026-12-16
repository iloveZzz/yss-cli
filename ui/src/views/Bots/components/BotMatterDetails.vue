<script setup lang="ts">
import { computed } from 'vue'
import { Boxes, CheckCircle2, Circle, CircleAlert, Clock3, ListChecks, Shield, SlidersHorizontal, Square, UserPlus, Users } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { deliveryStatusLabel } from '@/features/bot-delivery'
import { dateLabel, dshWorkbenchView } from '@/services/workbench'
import type { BotCatalog } from '@/services/workbench-bots'
import type { ChannelMatter } from '@/services/workbench-matters'
import { checkLabel, withdrawable, formatVersions, isClosedMatter, minutes, nameOf, scopeLabels, signoffLabels, type MatterDialog } from '../schemas/channel-matter'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{ item: ChannelMatter; catalog: BotCatalog; manage: boolean; canStop: boolean; summaryOnly: boolean }>()
const emit = defineEmits<{ action: [action: MatterDialog] }>()
const live = computed(() => !isClosedMatter(props.item) && props.item.status !== 'stopping')
const editable = computed(() => props.manage && live.value)
const pendingScopes = computed(() => props.item.scopes.filter(scope => scope.status === 'pending'))
const host = computed(() => props.catalog.catalog.assistants.find(row => row.id === props.item.hostId))
const budget = computed(() => props.item.budget)
const active = computed(() => props.item.invitations.filter(row => row.status === 'active'))
const project = (id: string) => props.catalog.projects.find(row => row.id === id)?.name || id
const name = (id: string) => nameOf(id, props.catalog.catalog.assistants)
const projects = computed(() => [...new Set([props.item.projectId,
  ...(props.item.home?.members.map(p => p.projectId) ?? []),
  ...props.item.evidence.flatMap(e => e.files?.map(f => f.projectId) ?? []), ...props.item.scopes.map(row => row.projectId), ...props.item.tasks.map(row => row.projectId),
  ...props.item.rounds.map(row => row.projectId)].filter((id): id is string => !!id))])
</script>

<template>
  <div v-if="summaryOnly" class="matter-detail">
    <strong>{{ item.goal }}</strong>
    <p>{{ item.nextStep }}</p>
    <p>当前入口仅提供脱敏摘要，无权查看原始验收证据、审批和追踪。</p>
  </div>
  <div v-else class="matter-detail">
    <details>
      <summary class="flex items-center gap-2 text-[13px] font-semibold"><Users />协作范围</summary>
      <section>
      <p class="flex items-center gap-2">
        <BotAvatar :avatar="host?.settings.avatar" :identity="item.hostId" :size="26" />
        <strong class="min-w-0">{{ name(item.hostId) }}</strong>
        <span class="ms-auto shrink-0 text-muted-foreground">{{ item.takenOver ? '已由你接管' : '主持' }}</span>
      </p>
      <p v-if="item.home" class="text-muted-foreground">本事项 Home · {{ item.home.name }}</p>
      <p v-for="id in projects" :key="id" class="flex items-center gap-2">
        <Boxes class="size-4 shrink-0 text-muted-foreground" />{{ project(id) }}
        <span class="ms-auto shrink-0 text-muted-foreground">{{ item.scopes.some(row => row.projectId === id && row.status === 'approved' && !row.withdrawnAt && !item.writeHolds?.some(h => h.role === 'all' || h.actors.includes(row.assistantId))) ? '限定修改' : '只读' }}</span>
      </p>
      <details v-if="item.scopes.length" :open="pendingScopes.length > 0">
        <summary>修改范围 · {{ item.scopes.length }} 项 <span v-if="pendingScopes.length" class="font-medium text-amber-800"> · {{ pendingScopes.length }} 待确认</span></summary>
        <div v-for="scope in item.scopes" :key="scope.id" class="mt-2 rounded-md bg-muted/60 p-2">
          <strong>{{ project(scope.projectId) }} · {{ name(scope.assistantId) }}</strong>
          <p>{{ scopeLabels[scope.status] }} · {{ scope.scope }}</p>
          <p v-if="item.writeHolds?.some(h => h.role === 'all' || h.actors.includes(scope.assistantId))" class="text-amber-800">当前停写，原许可不能放行</p>
          <p v-if="scope.completedPaths?.length">恢复时已跳过 {{ scope.completedPaths.length }} 个已完成文件</p><p>检出 {{ scope.checkout }}</p><p>{{ scope.impact }}</p>
          <p v-if="scope.withdrawnAt">已撤回 · {{ scope.withdrawal }}</p>
        </div>
      </details>
      <div class="flex flex-wrap gap-1">
        <span v-if="editable && !item.projectId" class="text-xs text-muted-foreground">采用主工程后可核对修改范围。</span>
        <span v-else-if="editable && item.plan?.confirmation === 'required'" class="text-xs text-muted-foreground">确认本版规则后可逐人申请写入。</span>
        <Button v-else-if="editable && !item.deliveryAmbiguous && (!item.readOnly || item.objective === 'phased') && !item.proposedGoal && !item.deliveries.length" type="button" variant="link" @click="emit('action','requestScope')"><Shield />申请修改范围</Button>
        <Button v-if="editable && item.scopes.some(s => withdrawable(item,s))" type="button" variant="link" @click="emit('action','withdrawScope')">撤回非必要动作</Button>
        <Button v-if="live && canStop && item.scopes.some(row => row.status === 'approved')" type="button" variant="link" @click="emit('action','revokeScope')">撤销许可</Button>
        <Button v-if="editable" type="button" variant="link" @click="emit('action','invite')"><UserPlus />临时邀请专家</Button>
      </div>
      <details v-for="row in item.invitations" :key="row.id">
        <summary>{{ name(row.assistantId) }} · {{ { active: '已邀请', stale: '需复核', expired: '已过期', revoked: '已撤销' }[row.status] }}</summary>
        <p>{{ row.purpose }} · 有效至 {{ dateLabel(row.expiresAt) }}</p>
        <p class="whitespace-pre-wrap">{{ row.brief }}</p>
        <p v-for="id in row.evidenceIds" :key="id">已选证据 · {{ item.evidence.find(entry => entry.id === id)?.expected || '不可读取' }}</p>
      </details>
      <Button v-if="live && canStop && active.length" type="button" variant="outline" @click="emit('action','revokeInvite')">撤销邀请</Button>
      </section>
    </details>

    <details>
      <summary class="flex items-center gap-2 text-[13px] font-semibold"><ListChecks />验收条件</summary>
      <section>
      <p v-if="Object.keys(item.versions).length" class="text-muted-foreground" :title="formatVersions(item.versions, project, false)">当前版本 · {{ formatVersions(item.versions, project) }}</p>
      <p v-if="!item.checks.length" class="text-muted-foreground">待补充验收条件，暂不能报结。</p>
      <div v-for="check in item.checks" :key="check.id" class="flex items-start gap-2 leading-5">
        <CheckCircle2 v-if="checkLabel(item, check) === '已通过'" class="mt-1 size-3.5 shrink-0 text-emerald-700" />
        <Circle v-else-if="check.status === 'pending'" class="mt-1 size-3.5 shrink-0 text-muted-foreground" />
        <CircleAlert v-else class="mt-1 size-3.5 shrink-0 text-amber-700" />
        <span>{{ check.expected }}
          <small class="block text-muted-foreground">{{ checkLabel(item, check) }}<template v-if="check.evidenceId"> · {{ formatVersions(item.evidence.find(entry => entry.id === check.evidenceId)?.versions ?? {}, project) }}</template></small>
          <small v-if="check.requiredSources" class="block text-muted-foreground">需要 · {{ check.requiredSources.names.map(project).join(' × ') }}</small>
          <small v-if="check.needsSources" class="block text-amber-800">请明确本项的必需工程</small>
          <small v-if="check.reason && !check.reason.includes('→')" class="block text-amber-800">{{ check.reason }}</small>
        </span>
      </div>
      <div class="flex flex-wrap gap-1">
        <template v-if="editable">
          <Button v-if="item.checks.length && !item.sourceChange" type="button" variant="link" @click="emit('action','requireSources')">明确验收来源</Button>
          <Button v-if="!item.deliveries.length && !item.deliveryAmbiguous && !item.sourceChange && item.checks.some(c => c.requiredSources)" type="button" variant="link" @click="emit('action','proposeSource')">提出来源迁移</Button>
          <Button type="button" variant="link" @click="emit('action','checks')">补充条件</Button>
          <Button type="button" variant="link" @click="emit('action','version')">登记版本</Button>
          <Button v-if="item.checks.length && Object.keys(item.versions).length" type="button" variant="link" @click="emit('action','evidence')">登记实测</Button>
          <p v-if="item.checks.length && !Object.keys(item.versions).length" class="text-muted-foreground">请先登记采用版本，再登记实测。</p>
          <Button v-if="item.status !== 'signoff' && item.checks.some(row => row.evidenceId)" type="button" variant="link" @click="emit('action','return')">退回复验</Button>
        </template>
      </div>
      <Button v-if="editable" type="button" size="lg" variant="secondary" class="w-full justify-start" @click="emit('action','signoff')"><SlidersHorizontal />签收方式 · {{ signoffLabels[item.signoff] }}</Button>
      <p v-else>{{ signoffLabels[item.signoff] }}</p>
      </section>
    </details>

    <details>
      <summary class="flex items-center gap-2 text-[13px] font-semibold"><Clock3 />自动预算</summary>
      <section>
      <label>自动轮次 <span>{{ budget.usedRounds }} / {{ budget.maxRounds }} 轮</span></label>
      <progress aria-label="自动轮次" :value="budget.usedRounds" :max="budget.maxRounds" />
      <label>累计活跃 <span>{{ minutes(budget.usedActiveMs) }} / {{ minutes(budget.maxActiveMs) }} 分钟</span></label>
      <progress aria-label="累计活跃" :value="budget.usedActiveMs" :max="budget.maxActiveMs" />
      <p>还可用 {{ Math.max(0,budget.maxRounds - budget.usedRounds) }} 轮 · {{ minutes(Math.max(0,budget.maxActiveMs - budget.usedActiveMs)) }} 分钟</p>
      <p v-if="budget.blockedCount">相同阻塞 {{ budget.blockedCount }} / {{ budget.blockLimit }} 次 · {{ budget.blockReason }}</p>
      <details>
        <summary>如何计入预算？</summary>
        <p>自动执行、再派和汇总按实际启动逐人计入。等待审批、暂停、补送回执和用户手动轮次不计入。无新证据连续 {{ budget.blockLimit }} 次相同阻塞也会暂停。</p>
      </details>
      <div v-if="editable" class="flex flex-wrap gap-1">
        <Button type="button" variant="link" @click="emit('action','budget')">追加预算</Button>
        <Button v-if="item.status !== 'blocked'" type="button" variant="link" @click="emit('action','decision')">补充决定</Button>
      </div>
      </section>
    </details>

    <details v-if="item.deliveries.length || editable">
      <summary class="flex items-center gap-2 text-[13px] font-semibold"><Boxes />独立交付</summary>
      <section>
      <div v-for="delivery in item.deliveries" :key="delivery.id" class="space-y-1">
        <strong>{{ delivery.title }} · {{ delivery.status === 'unavailable' ? '暂不可核对' : deliveryStatusLabel(delivery.status) }}</strong>
        <p>原负责人 {{ delivery.owner }} · {{ delivery.version }}</p>
        <p>{{ delivery.scope }} · {{ delivery.projectIds.map(project).join('、') }}</p>
        <p v-for="gap in delivery.gaps" :key="gap" class="text-amber-800">{{ gap }}</p>
        <RouterLink v-if="delivery.status !== 'unavailable'" class="text-primary" :to="{ name: 'bot-deliveries', params: { deliveryId: delivery.id } }">返回原交付</RouterLink>
      </div>
      <Button v-if="editable" type="button" variant="link" @click="emit('action','linkDelivery')">关联正式交付</Button>
      </section>
    </details>
    <p v-if="dshWorkbenchView && live" class="text-xs text-muted-foreground">新增授权、邀请、预算、签收与交接请回到本机办理。</p>
    <Button v-if="live && canStop" type="button" size="lg" variant="ghost" class="justify-start text-destructive" @click="emit('action','terminate')"><Square />终止事项</Button>
  </div>
</template>

<style scoped>
.matter-detail { display: grid; gap: 14px; padding: 0 2px 14px; font-size: 12px; overflow-wrap: anywhere; }
.matter-detail section { display: grid; gap: 10px; border-bottom: 1px solid var(--border); padding: 0 0 14px; }
.matter-detail > details > summary::after { content: "›"; margin-left: auto; }
.matter-detail > details[open] > summary::after { transform: rotate(90deg); }
.matter-detail > details > summary { display: flex; align-items: center; gap: 8px; font-weight: 650; font-size: 13px; }
.matter-detail > details > summary svg { width: 16px; color: var(--muted-foreground); }
.matter-detail label { display: flex; justify-content: space-between; font-variant-numeric: tabular-nums; color: var(--muted-foreground); }
.matter-detail progress { height: 5px; width: 100%; border: 0; border-radius: 3px; overflow: hidden; accent-color: var(--primary); }
.matter-detail progress::-webkit-progress-bar { background: color-mix(in srgb,var(--primary) 13%,var(--card)); }
.matter-detail progress::-webkit-progress-value { background: var(--primary); }
.matter-detail summary { cursor: pointer; color: var(--muted-foreground); }
.matter-detail details[open] summary { margin-bottom: 6px; }
.matter-detail small { font-size: 11.5px; }
.matter-detail :deep(button) { border-radius: 8px; }
</style>

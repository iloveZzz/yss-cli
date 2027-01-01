<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, ClipboardList, Clock3, FileCheck2, RotateCcw } from '@lucide/vue'
import MarkdownReading from '@/components/MarkdownReading.vue'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import FlowPlayback from '@/components/workflow/FlowPlayback.vue'
import { roundActivity, roundLabel, runTitle } from '../schemas/round-activity'
import { botPermissionLabels, type BotAvatarChoice, type BotOverviewItem, type BotPermission } from '@/services/workbench-bots'
import type { BoardRound } from '@/services/acceptance-board'
import { useBotRunSource } from '../hooks/useBotRunSource'
import BotAvatar from './BotAvatar.vue'

const props = defineProps<{
  item?: BotOverviewItem
  avatar?: BotAvatarChoice
  nearby: BotOverviewItem[]
  stale: boolean
  readOnly?: boolean
}>()
defineEmits<{
  close: []
  original: []
  choose: [row: BotOverviewItem]
  work: [round: BoardRound, request?: string]
}>()

const { round, loading, failed, reload, source } = useBotRunSource(props)
const permission = computed(() => {
  const key = round.value?.attempt.permission
  return key && Object.hasOwn(botPermissionLabels, key) ? botPermissionLabels[key as BotPermission] : key
})
const request = computed(() => {
  const target = props.item?.target
  if (!round.value || target?.kind !== 'conversation' || !target.questionId) return undefined
  const match = round.value.decisions.filter(d => d.input === target.questionId && !d.invalid)
  const d = match.length === 1 ? match[0] : undefined
  return d ? d.id + '/' + d.revision : undefined
})
const replay = computed(() => roundActivity(round.value, props.item?.updatedAt ? {
  at: props.item.updatedAt, label: props.item.stateLabel || '记录更新',
} : undefined))
const activity = computed(() => [...replay.value].reverse())
</script>

<template>
  <Sheet :open="!!item" @update:open="!$event && $emit('close')">
    <SheetContent v-if="item" side="right" class="bot-run-detail w-full gap-0 sm:max-w-[1120px]">
      <SheetHeader class="run-header">
        <SheetTitle>本轮详情</SheetTitle>
        <SheetDescription>{{ item.botName }} · {{ item.stateLabel }}</SheetDescription>
      </SheetHeader>
      <div class="run-columns">
        <section class="run-context">
          <div class="identity">
            <BotAvatar :identity="item.botId ?? undefined" :avatar="avatar" :size="36" />
            <div><strong>{{ item.botName }}</strong><small>{{ item.host }}</small></div>
          </div>
          <dl>
            <dt>工程</dt><dd>{{ item.projectName || '未关联工程' }}</dd>
            <dt>{{ item.kind === 'channel' ? '频道' : '话题' }}</dt><dd>{{ item.ownerName || '原会话' }}</dd>
            <template v-if="permission"><dt>{{ round?.verification?.structured ? '作业权限' : '本轮权限' }}</dt><dd>{{ permission }}</dd></template>
          </dl>
          <details v-if="round?.attempt.skills.length && !round.verification?.structured">
            <summary>本轮技能记录 · {{ round.attempt.skills.length }}</summary>
            <p v-for="skill in round.attempt.skills" :key="skill">{{ skill }}</p>
          </details>
          <template v-if="nearby.length">
            <h3>同一助手的其他记录</h3>
            <button v-for="other in nearby" :key="other.id" class="other-run" @click="$emit('choose', other)">
              <span>{{ other.stateLabel }}</span><MarkdownReading mode="summary" :source="runTitle(other)" />
            </button>
          </template>
        </section>
        <section class="run-main">
          <small class="status">{{ item.stateLabel }}</small>
          <h2><MarkdownReading mode="summary" :source="runTitle(item)" /></h2>
          <FlowPlayback v-if="round && !stale" :key="item.id" :events="replay" :title="roundLabel(round) + ' · 本轮动态'" />
          <p v-if="item.description"><MarkdownReading mode="summary" :source="item.description" /></p>
          <p v-if="item.context"><MarkdownReading mode="summary" :source="item.context" /></p>
          <p v-if="stale || item.teamSync?.status === 'cached'" role="status">记录待更新，请回到原会话核对。</p>
          <Button size="sm" @click="$emit('original')">{{ item.actionLabel }}<ArrowUpRight /></Button>
          <div v-if="round" class="origin">
            <h3><ClipboardList />原任务 · {{ roundLabel(round) }}</h3>
            <strong>#{{ round.task.number }} {{ round.task.title }}</strong>
            <p>{{ round.task.stage }} · {{ round.task.result || round.task.blocked || round.task.next }}</p>
            <p v-if="round.edition">任务版本 {{ round.edition.version.slice(0, 12) }} · {{ round.edition.clauses.join('、') }}</p>
            <Button size="sm" variant="outline" :disabled="loading" @click="$emit('work', round, request)">
              {{ request ? '查看原问题' : '打开原任务' }}<ArrowUpRight />
            </Button>
            <h3 v-if="round.observations.length"><FileCheck2 />本轮依据</h3>
            <p v-for="proof in round.observations" :key="proof.id">
              {{ proof.kind }} · {{ proof.scenario }} · {{ { passed:'通过', failed:'未通过', unverified:'未验证' }[proof.result] }}
            </p>
          </div>
          <p v-else-if="failed" role="status">关联工作暂不可查。<Button size="sm" variant="ghost" @click="reload"><RotateCcw />重试</Button></p>
          <p v-else-if="source" role="status">{{ loading ? '正在核对原任务…' : '未找到本轮可核实的关联任务。' }}</p>
        </section>
        <section class="run-activity">
          <h3><Clock3 />本轮动态</h3>
          <ol v-if="activity.length">
            <li v-for="event in activity" :key="event.key">
              {{ event.label }}<time :datetime="event.at">{{ event.time }}</time>
            </li>
          </ol>
          <p v-else>暂无可查时间记录</p>
        </section>
      </div>
    </SheetContent>
  </Sheet>
</template>

<style scoped src="../../../components/workflow/run-detail.css"></style>

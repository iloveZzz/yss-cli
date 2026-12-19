<script setup lang="ts">
import { computed, ref } from 'vue'
import { dateLabel } from '@/services/workbench'
import { checkBotWatcherOnce, createBotWatcher, getBotCatalog, listBotWatchers, markBotWatcherRead, pauseBotWatcher, resumeBotWatcher, stopBotWatcher, type BotWatcherItem, type ConversationSummary } from '@/services/workbench-bots'
import { useBotRecordActions } from '@/hooks/useBotRecordActions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'

const props = defineProps<{ readOnly: boolean; projects: Array<{ id: string; name: string }>; focusId?: string }>()
const emit = defineEmits<{ refreshOverview: [] }>()
const projectSelectOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '选择工程' },
  ...props.projects.map(p => ({ value: p.id, label: p.name })),
])
const soloConversationOptions = computed<SingleSelectOption[]>(() => [
  { value: '', label: '选择存量普通单聊' },
  ...soloConversations.value.map(c => ({ value: c.id, label: `${c.title} (${c.id.slice(0, 8)})` })),
])
const watcherKindOptions: SingleSelectOption[] = [
  { value: 'mr_watcher', label: '合并请求跟踪' },
  { value: 'conversation_heartbeat', label: '单聊跟进' },
]
const watchers = ref<BotWatcherItem[]>([])
const history = ref(false)
const watcherStates = { active: '进行中', alerted: '有新变化', paused: '已暂停', expired: '已到期', closed: '已关闭' }
const ended = (item: BotWatcherItem) => item.status === 'expired' || item.status === 'closed'
const visible = computed(() => watchers.value.filter(row => ended(row) === history.value))
const soloConversations = ref<ConversationSummary[]>([])
const watcherFormOpen = ref(false)
const newWatcherKind = ref<BotWatcherItem['kind']>('mr_watcher')
const newWatcherProjectId = ref('')
const newWatcherDeliveryId = ref('')
const newWatcherConversationId = ref('')
const newWatcherTargetRef = ref('')
const newWatcherTitle = ref('')
const newWatcherPrompt = ref('')
const newWatcherInterval = ref(15)
const newWatcherMaxChecks = ref(6)
const newWatcherExpiresMinutes = ref(120)
const { busy, errorBanner, statusBanner, runAction } = useBotRecordActions(async signal => {
  const [res, cat] = await Promise.all([listBotWatchers(true, signal), getBotCatalog(signal).catch(() => null)])
  if (signal.aborted) return
  watchers.value = res.items.filter(w => w.kind === 'mr_watcher' || w.kind === 'conversation_heartbeat')
  if (props.focusId) history.value = watchers.value.some(item => item.id === props.focusId && ended(item))
  soloConversations.value = []
  if (cat) {
    const assistantIds = new Set(cat.catalog.assistants.filter(a => !a.archived).map(a => a.id))
    soloConversations.value = cat.conversations.filter(c => !c.archived && assistantIds.has(c.ownerId))
    if (!newWatcherConversationId.value && soloConversations.value[0]) {
      newWatcherConversationId.value = soloConversations.value[0].id
    }
  }
  if (!newWatcherProjectId.value && props.projects[0]) {
    newWatcherProjectId.value = props.projects[0].id
  }
}, () => emit('refreshOverview'), {
  target: () => props.focusId && 'bot-watcher-' + props.focusId,
  clearRecords() {
    watchers.value = []
    soloConversations.value = []
  },
})
async function handleCreateWatcher() {
  await runAction(async () => {
    const isHb = newWatcherKind.value === 'conversation_heartbeat'
    await createBotWatcher({
      kind: newWatcherKind.value,
      ...(isHb
        ? {
            conversationId: newWatcherConversationId.value,
            targetRef: newWatcherTargetRef.value.trim() || newWatcherConversationId.value,
          }
        : {
            projectId: newWatcherProjectId.value || null,
            deliveryId: newWatcherDeliveryId.value.trim() || null,
            targetRef: newWatcherDeliveryId.value.trim() || newWatcherProjectId.value,
          }),
      ...(newWatcherTitle.value.trim() ? { title: newWatcherTitle.value.trim() } : {}),
      prompt: newWatcherPrompt.value.trim(),
      intervalMinutes: newWatcherInterval.value,
      maxChecks: newWatcherMaxChecks.value,
      expiresInMinutes: newWatcherExpiresMinutes.value,
    })
    watcherFormOpen.value = false
    newWatcherTitle.value = ''
    newWatcherPrompt.value = ''
  }, '已创建只读订阅。')
}


</script>

<template>
  <section class="min-w-0 space-y-3">
    <p v-if="errorBanner" role="alert" class="text-sm text-destructive">{{ errorBanner }}</p>
    <p v-if="statusBanner" role="status" class="text-sm text-muted-foreground">{{ statusBanner }}</p>
    <div v-if="!readOnly" class="flex flex-wrap items-center justify-between gap-2">
      <span class="text-xs text-muted-foreground">只读检查，到期或达到次数上限后停止</span>
      <Button type="button" size="sm" variant="outline" @click="watcherFormOpen = !watcherFormOpen">
        {{ watcherFormOpen ? '收起新建表单' : '新建订阅 / 会话跟进' }}
      </Button>
    </div>
    <div v-if="watcherFormOpen && !readOnly" class="space-y-2 rounded-md border border-border p-3 text-xs">
      <div class="grid gap-2 sm:grid-cols-3">
        <SingleSelect
          :model-value="newWatcherKind"
          :options="watcherKindOptions"
          size="sm"
          aria-label="订阅类型"
          class="w-full"
          @update:model-value="value => { newWatcherKind = value as typeof newWatcherKind }"
        />
        <SingleSelect
          v-if="newWatcherKind !== 'conversation_heartbeat'"
          v-model="newWatcherProjectId"
          :options="projectSelectOptions"
          size="sm"
          aria-label="所属工程"
          class="w-full"
        />
        <SingleSelect
          v-else
          v-model="newWatcherConversationId"
          :options="soloConversationOptions"
          size="sm"
          aria-label="绑定单聊会话"
          class="w-full"
        />
        <Input v-if="newWatcherKind === 'mr_watcher'" v-model="newWatcherDeliveryId" placeholder="已绑定 MR 的交付任务 ID" />
        <Input v-else v-model="newWatcherTargetRef" placeholder="跟进主题（可选）" />
      </div>
      <div class="grid gap-2 sm:grid-cols-4">
        <Input v-model="newWatcherTitle" placeholder="标题（可选）" />
        <Input v-model.number="newWatcherInterval" type="number" min="5" max="1440" placeholder="间隔（分钟 ≥5）" />
        <Input v-model.number="newWatcherMaxChecks" type="number" min="1" max="24" placeholder="最大次数" />
        <Input v-model.number="newWatcherExpiresMinutes" type="number" min="5" max="4320" placeholder="有效时长（分钟）" />
      </div>
      <Input v-model="newWatcherPrompt" placeholder="只读检查/跟进说明（绝不写盘、绝不自动续跑写锁）" />
      <div class="flex justify-end">
        <Button type="button" size="sm" :disabled="busy" @click="handleCreateWatcher">创建只读订阅</Button>
      </div>
    </div>
    <Button size="sm" variant="ghost" :aria-pressed="history" @click="history = !history">{{ history ? '返回活跃订阅' : '查看已结束的订阅' }}</Button>
    <p v-if="!visible.length" class="text-xs text-muted-foreground">{{ history ? '暂无已结束的订阅。' : '暂无活跃的订阅或会话跟进。' }}</p>
    <ul v-else class="space-y-2">
      <li v-for="w in visible" :id="'bot-watcher-' + w.id" :key="w.id" tabindex="-1" class="rounded-md border border-border p-3 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <strong>{{ w.title }}</strong>
          <span>{{ w.kind === 'mr_watcher' ? '合并请求' : '会话跟进' }} · {{ watcherStates[w.status] }}<template v-if="w.pauseReason === 'restart_paused'">（冷重启暂停）</template></span>
        </div>
        <p class="mt-1 text-muted-foreground">
          已检查 {{ w.checksUsed }}/{{ w.maxChecks }} 次 · 每 {{ w.intervalMinutes }} 分钟 · 截止 {{ dateLabel(w.expiresAt) }}
        </p>
        <p v-if="w.lastChangeSummary" class="mt-1">{{ w.lastChangeSummary }}</p>
        <p v-if="w.lastError" class="mt-1 text-amber-700 dark:text-amber-300">最近网络异常（未关停不扣次）：{{ w.lastError }}</p>
        <div v-if="!readOnly && !['closed', 'expired'].includes(w.status)" class="mt-2 flex flex-wrap gap-1.5">
          <Button v-if="w.status === 'active' || w.status === 'alerted'" type="button" size="sm" variant="outline" :disabled="busy" @click="runAction(async () => { await checkBotWatcherOnce(w.id) }, '已完成一次真实只读检查。')">立即只读检查</Button>
          <Button v-if="w.status === 'alerted'" type="button" size="sm" variant="outline" :disabled="busy" @click="runAction(async () => { await markBotWatcherRead(w.id) }, '已标记已阅。')">标记已阅</Button>
          <Button v-if="w.status === 'active' || w.status === 'alerted'" type="button" size="sm" variant="ghost" :disabled="busy" @click="runAction(async () => { await pauseBotWatcher(w.id) }, '已暂停订阅。')">暂停</Button>
          <Button v-if="w.status === 'paused'" type="button" size="sm" variant="outline" :disabled="busy" @click="runAction(async () => { await resumeBotWatcher(w.id) }, '已恢复订阅。')">恢复订阅</Button>
          <Button type="button" size="sm" variant="ghost" :disabled="busy" @click="runAction(async () => { await stopBotWatcher(w.id) }, '已关闭该订阅。')">关闭</Button>
        </div>
      </li>
    </ul>
  </section>
</template>

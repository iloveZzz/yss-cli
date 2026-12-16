<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { CircleCheck, CircleDashed, CirclePause, Hand, Layers, Plus, RotateCcw, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { ChannelMatter } from '@/services/workbench-matters'
import type { BotCatalog } from '@/services/workbench-bots'
import { matterName, isClosedMatter, matterStatusLabel, matterStatusLabels, nameOf } from '../schemas/channel-matter'

const props = defineProps<{
  items: ChannelMatter[]; query?: string; selected?: string; overview?: boolean; canCreate?: boolean; catalog: BotCatalog
  loading?: boolean; error?: string
}>()
const emit = defineEmits<{ choose: [id: string, matterId: string]; create: []; refresh: [] }>()
const filter = shallowRef('all')
const filters = Object.entries(matterStatusLabels).filter(([status]) => !['completed', 'terminated'].includes(status))
const visible = computed(() => props.items.filter(item => !props.query ||
  [item.displayTitle, item.goal, item.id].join(' ').toLocaleLowerCase().includes(props.query.trim().toLocaleLowerCase()))
  .filter(item => !props.overview || !isClosedMatter(item)).filter(item => filter.value === 'all'
  || item.status === filter.value
  || (filter.value === 'summary' && item.receipts.some(row => !['processed', 'aborted'].includes(row.status)))
  || (filter.value === 'authorization' && item.scopes.some(scope => scope.status === 'pending'))))
const openCount = computed(() => props.items.filter(item => !isClosedMatter(item)).length)
function icon(item: ChannelMatter) {
  if (item.status === 'completed') return CircleCheck
  if (item.status === 'running') return CircleDashed
  if (item.takenOver) return Hand
  return item.status === 'blocked' ? TriangleAlert : CirclePause
}
</script>

<template>
  <section v-if="!query || visible.length" class="matter-directory min-w-0" :class="overview && 'overview'" :aria-busy="loading" aria-label="协作事项">
    <header class="flex items-center gap-2">
      <Layers v-if="overview" :size="15" aria-hidden="true" />
      <h3 class="flex-1 font-semibold">协作事项 · {{ openCount }} 未结</h3>
      <template v-if="overview">
        <Select v-model="filter">
          <SelectTrigger class="w-28 text-xs" aria-label="按事项状态筛选"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部在办</SelectItem>
            <SelectItem v-for="[key, label] in filters" :key="key" :value="key">{{ label }}</SelectItem>
          </SelectContent>
        </Select>
        <Button type="button" size="icon-lg" variant="ghost" aria-label="刷新协作事项" :disabled="loading" @click="emit('refresh')"><RotateCcw /></Button>
      </template>
      <Button v-if="canCreate" type="button" size="icon-lg" variant="ghost" aria-label="新建事项" @click="emit('create')"><Plus /></Button>
    </header>
    <p v-if="error" role="alert" class="text-xs text-destructive">{{ error }}</p>
    <p v-else-if="overview && !visible.length" role="status" class="text-muted-foreground">{{ loading ? '正在读取在办事项…' : '当前没有匹配的在办事项' }}</p>
    <button v-for="item in visible" :key="item.id" type="button" :aria-current="selected === item.id ? 'true' : undefined"
      :title="[item.displayTitle, item.goal].filter(Boolean).join(' · ')" class="matter-entry" @click="emit('choose', item.conversationId, item.id)">
      <component :is="icon(item)" :size="13" :class="['running','completed'].includes(item.status) ? 'good' : 'wait'" aria-hidden="true" />
      <span class="grid min-w-0 gap-1">
        <strong class="truncate">{{ matterName(item, items) }}</strong>
        <small class="truncate">{{ matterStatusLabel(item) }}<template v-if="overview"> · #{{ item.id.slice(0, 8) }}</template>
          <template v-if="overview"> · {{ catalog.catalog.channels.find(row => row.id === item.channelId)?.settings.name || '原频道' }}
            · {{ nameOf(item.hostId, catalog.catalog.assistants) }}主持</template>
        </small>
      </span>
      <span v-if="overview" class="min-w-0 truncate text-xs text-muted-foreground">{{ item.blockers[0] || item.nextStep }}</span>
    </button>
  </section>
</template>

<style scoped>
.matter-directory { padding: 5px 4px 10px; border-bottom: 1px solid var(--border); font-size: 12px; }
.matter-directory header { padding-inline: 8px 2px; color: var(--muted-foreground); }
.matter-directory.overview { padding: 14px 18px; background: var(--card); border: 1px solid var(--border); border-radius: 12px; }
.overview header { padding: 0 0 8px; font-size: 13px; color: var(--foreground); }
.matter-entry { display: grid; width: 100%; min-width: 0; grid-template-columns: auto minmax(0,1fr); align-items: start;
  text-align: start; padding: 12px 10px; gap: 9px; border-radius: 8px; cursor: pointer; }
.matter-directory:not(.overview) .matter-entry { padding: 6px 8px; align-items: center; }
.matter-directory:not(.overview) .matter-entry > span { display: flex; justify-content: space-between; align-items: center; }
.matter-directory:not(.overview) small { flex-shrink: 0; }
.matter-entry:hover { background: var(--accent); }
.matter-entry:focus-visible { outline: 2px solid var(--primary); }
.matter-entry[aria-current] { color: var(--primary); background: color-mix(in srgb,var(--primary) 12%,transparent); }
.matter-entry small { font-size: 11.5px; color: var(--muted-foreground); }
.matter-entry svg { margin-top: 3px; }
.good { color: #168269; }
.wait { color: #b6690a; }
@media (min-width: 760px) { .overview .matter-entry { grid-template-columns: auto minmax(0,1fr) minmax(0,0.8fr); align-items: center; } }
@media (max-width: 759px) { .overview .matter-entry > :last-child { grid-column: 2; } }
</style>

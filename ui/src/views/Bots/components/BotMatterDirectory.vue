<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { ChevronRight, CircleAlert, CircleCheck, CircleDashed, PauseCircle, Plus, RotateCcw, Search, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { ChannelMatter } from '@/services/workbench-matters'
import type { BotCatalog } from '@/services/workbench-bots'
import { isClosedMatter, matterName, matterSummary, matterStatusLabel, needsDecision, matterVersion } from '../schemas/channel-matter'

const props = defineProps<{
  items: ChannelMatter[]; query?: string; selected?: string; overview?: boolean; canCreate?: boolean; catalog: BotCatalog
  loading?: boolean; error?: string; channel?: boolean; attention?: boolean
}>()
const emit = defineEmits<{ choose: [id: string, matterId: string]; create: []; refresh: []; open: [] }>()
const search = shallowRef('')
const channelName = (id: string) => props.catalog.catalog.channels.find(row => row.id === id && !row.archived)?.settings.name
const source = computed(() => props.items.filter(item => (!props.attention || needsDecision(item)) &&
  (props.channel || !props.overview || channelName(item.channelId))))
const visible = computed(() => {
  const clean = (value: string) => value.normalize('NFKC').replace(/\s/g, '').toLowerCase()
  const q = clean(props.query ?? search.value)
  const version = /^第?\d+版$/.test(q)
  return source.value.filter(m => !q || clean([m.displayTitle, version && m.specSource ? '' : m.goal,
    m.specSource?.title, m.specSource?.version, matterVersion(m), m.id, matterStatusLabel(m), channelName(m.channelId)].join(' ')).includes(q))
})
const grouped = computed(() => [
  { title: '需要我处理', rows: visible.value.filter(needsDecision) },
  { title: '在办', rows: visible.value.filter(m => !isClosedMatter(m) && !needsDecision(m)) },
  { title: '历史', rows: visible.value.filter(isClosedMatter) },
].filter(group => group.rows.length))
const openCount = computed(() => source.value.filter(m => !isClosedMatter(m)).length)
function icon(m: ChannelMatter) {
  if (isClosedMatter(m)) return m.status === 'completed' ? CircleCheck : PauseCircle
  return needsDecision(m) ? CircleAlert : m.takenOver || m.deferred ? PauseCircle : CircleDashed
}
</script>
<template>
  <section class="matter-directory min-w-0" :class="{ overview }" :aria-busy="loading" aria-label="协作事项">
    <header class="flex items-center gap-1">
      <Button v-if="!overview" size="sm" variant="ghost" class="min-w-0 flex-1 justify-start text-muted-foreground" @click="emit('open')">
        <span class="truncate">协作事项 · {{ openCount }} 未结</span><ChevronRight />
      </Button>
      <template v-else>
        <div class="relative min-w-0 flex-1">
          <Search class="absolute start-2 top-1/2 -translate-y-1/2 text-muted-foreground" :size="14" />
          <Input v-model="search" type="text" class="h-8 ps-7 pe-8" aria-label="搜索协作事项" placeholder="搜索事项、频道或版本" />
          <Button v-if="search" size="icon-sm" variant="ghost" class="absolute end-0 top-0" aria-label="清除搜索" @click="search = ''"><X /></Button>
        </div>
        <span class="px-1 text-xs text-muted-foreground">{{ visible.length }} 件</span>
        <Button size="icon-sm" variant="ghost" aria-label="刷新协作事项" :disabled="loading" @click="emit('refresh')"><RotateCcw /></Button>
      </template>
      <Button v-if="canCreate" size="icon-sm" variant="ghost" aria-label="新交办" title="新交办" @click="emit('create')"><Plus /></Button>
    </header>
    <p v-if="error" role="alert" class="text-xs text-destructive">{{ error }}</p>
    <p v-else-if="overview && !visible.length" role="status" class="p-4 text-center text-muted-foreground">{{ loading ? '正在读取事项…' : search ? '没有匹配的事项' : attention ? '当前没有需要处理的事项' : '还没有协作事项' }}</p>
    <template v-for="group in grouped" :key="group.title">
      <template v-if="overview || query">
        <h3 class="mt-4 mb-1 px-1 text-xs font-medium text-muted-foreground">{{ group.title }} · {{ group.rows.length }}</h3>
        <Button v-for="item in group.rows" :key="item.id" variant="ghost" :aria-current="selected === item.id ? 'true' : undefined"
          class="work-row" @click="emit('choose',item.conversationId,item.id)">
          <component :is="icon(item)" :size="15" :class="{ warn: needsDecision(item), done: item.status === 'completed' }" />
          <span class="grid min-w-0 flex-1 gap-1 text-start">
            <strong class="truncate font-semibold">{{ matterName(item,items) }}</strong>
            <span class="truncate text-xs text-muted-foreground">{{ channel ? '' : (channelName(item.channelId) || '原频道') + ' · ' }}{{ matterSummary(item) }}</span>
          </span>
          <span class="text-xs" :class="{ warn: needsDecision(item), done: item.status === 'completed' }">{{ matterStatusLabel(item) }}</span>
          <ChevronRight :size="14" class="text-muted-foreground" />
        </Button>
      </template>
    </template>
  </section>
</template>
<style scoped>
.matter-directory { padding: 6px 4px 10px; border-bottom: 1px solid var(--border); font-size: 13px; }
.overview { padding: 12px 16px 16px; border: 0; }
.overview header { position: sticky; top: -12px; z-index: 1; background: var(--card); padding-block: 4px; }
.work-row[data-slot] { display: flex; width: 100%; min-width: 0; height: auto; padding: 11px 7px; gap: 10px; border-bottom: 1px solid var(--border); border-radius: 0; }
.work-row[aria-current] { background: var(--accent); border-radius: 8px; }
.work-row .warn { color: var(--ap-wait); }
.work-row .done { color: var(--ap-good); }
@media (max-width: 450px) { .overview { padding-inline: 9px; } .work-row[data-slot] { gap: 5px; } }
</style>

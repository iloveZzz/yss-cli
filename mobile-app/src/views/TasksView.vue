<script setup lang="ts">
import { useListMotion } from '@/ui/useListMotion'
import { computed } from 'vue'
import { ChevronRight, FolderGit2 } from '@lucide/vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { members, rows, str, stateText } from '@/stores/mobile-data'
import FeltFace from '@/ui/FeltFace.vue'
import Control from '@/ui/Control.vue'
const hub = useMobileHubStore()
type Entry = {
  key: string
  host: string
  title: string
  label: string
  category: number
  status: string
  at: string
  owner: string
  open: () => void
}
const tasks = computed(() => {
  const out: Entry[] = []
  for (const h of hub.filteredHosts) {
    const host = h.profile.hostId
    const linked = new Set<string>()
    const deliveries = new Set<string>()
    for (const m of h.matters ?? []) {
      const id = str(m.id),
        conv = str(m.conversationId)
      if (!id || !conv) continue
      for (const r of rows(m.rounds)) if (r.jobId) linked.add(str(r.jobId))
      for (const d of rows(m.deliveries)) if (d.id) deliveries.add(str(d.id))
      const status = str(m.status)
      out.push({
        key: host + ':matter:' + id,
        host,
        title: str(m.goal, '频道事项'),
        owner: str(m.channelId),
        label: '频道事项 · ' + str(m.nextStep, '查看分工'),
        category: ['completed', 'terminated'].includes(status) ? 3 : status === 'running' ? 2 : 1,
        status: stateText(status),
        at: str(m.updatedAt),
        open: () => hub.openConversation(host, conv, undefined, id),
      })
    }
    const used = new Set<string>()
    for (const item of h.overviewItems) {
      if (item.jobId && linked.has(item.jobId)) continue
      if (item.deliveryId && deliveries.has(item.deliveryId) && !item.draftId && !item.coordinator) continue
      const delivery = item.deliveryId
      const key = delivery && !item.coordinator && !item.draftId ? 'delivery:' + delivery : item.id
      if (used.has(key)) continue
      used.add(key)
      out.push({
        key: host + ':' + key,
        host,
        title: item.title,
        label: item.coordinator
          ? '协调授权 · 桌面办理'
          : item.draftId
            ? '授权草稿'
            : delivery
              ? '工程交付'
              : !h.matters
                ? '基础会话'
                : h.botsCatalog?.channels.some((c) => c.id === item.botId)
                  ? '频道 · 归属待核对'
                  : '单聊任务',
        category: item.section === 'pending' ? 1 : item.section === 'running' ? 2 : 3,
        status: item.statusBadge || item.section,
        owner: item.botId ?? '',
        at: item.updatedAt,
        open: () => hub.openItem(item),
      })
    }
    for (const d of h.deliveries) {
      const id = str(d.id)
      if (!id || used.has('delivery:' + id) || deliveries.has(id)) continue
      out.push({
        key: host + ':delivery:' + id,
        host,
        title: str(d.title, str(d.specId, '工程交付')),
        label: '工程交付',
        owner: '',
        category: ['accepted', 'completed', 'canceled'].includes(str(d.status))
          ? 3
          : d.status === 'running'
            ? 2
            : 1,
        status: stateText(d.status),
        at: str(d.updatedAt, str(d.createdAt)),
        open: () => {
          hub.engineering = true
          hub.activeTab = 'bots'
          void hub.delivery.open(host, id)
        },
      })
    }
  }
  return out
    .filter((x) => !hub.taskFilter || hub.taskFilter === x.category)
    .sort((a, b) => b.at.localeCompare(a.at))
})
useListMotion(
  () => JSON.stringify(tasks.value.map((x) => x.key)),
  () => hub.selectedHostFilter + ':' + hub.taskFilter,
)
</script>
<template>
  <div class="seg" :style="{ '--n': 4, '--at': hub.taskFilter }" role="group" aria-label="任务筛选">
    <Control
      v-for="(label, i) in ['全部', '待处理', '进行中', '已结束']"
      :key="i"
      variant="ghost"
      :aria-pressed="hub.taskFilter === i"
      @click="hub.taskFilter = i"
      >{{ label }}</Control
    >
  </div>
  <p class="hint" v-for="h in hub.filteredHosts.filter((h) => !h.matters)" :key="h.profile.hostId">
    {{ hub.hostDisplayLabel(h.profile.hostId) }} · 事项未同步，仅显示基础记录。请刷新或升级主机。
  </p>
  <div class="section row">
    <h3>
      工作事项 <span>{{ tasks.length }}</span>
    </h3>
    <small>按最近更新</small>
  </div>
  <details v-if="hub.filteredHosts.some(h=>h.follows?.length)" class="box">
    <summary>本机关注</summary>
    <template v-for="h in hub.filteredHosts" :key="h.profile.hostId">
      <div v-for="f in h.follows" :key="str(f.since)" class="row">
        <Control class="grow" variant="ghost" :disabled="!!f.unavailable || !hub.available(h.profile.hostId)" @click="hub.openFollow(h.profile.hostId,f)">
          {{hub.hostDisplayLabel(h.profile.hostId)}} · {{f.title||'原记录不可用'}} {{hub.changed(h,f)?'· 有变化':''}}
        </Control>
        <Control variant="outline" :disabled="!hub.available(h.profile.hostId)" @click="hub.follow(h.profile.hostId,str(f.conversationId),str(f.jobId),str(f.matterId),false)">取消关注</Control>
      </div>
    </template>
  </details>
  <div v-if="tasks.length"  class="group-list">
    <Control
      v-for="x in tasks"
      :key="x.key"
      :data-origin="x.key"
      class="item"
      variant="ghost"
      @click="x.open"
    >
      <FeltFace :members="members(hub.hosts[x.host], x.owner)" />
      <span class="grow"
        ><strong>{{ x.title }}</strong
        ><small>{{ x.label }}</small
        ><small
          >{{ hub.hosts[x.host].profile.hostAlias }} · {{ hub.hosts[x.host].profile.shortFingerprint }}</small
        ></span
      >
      <small>{{ x.status }}</small><ChevronRight />
    </Control>
  </div>
  <div v-else class="empty stack">
    当前范围没有任务<Control v-if="hub.taskFilter" variant="outline" @click="hub.taskFilter = 0"
      >查看全部</Control
    >
  </div>
  <Control
    variant="outline"
    @click="
      () => {
        hub.activeTab = 'bots'
        hub.engineering = true
      }
    "
    ><FolderGit2 />工程交付与只读派发</Control
  >
</template>
<style scoped>
.item .grow {
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
  display: grid;
  gap: 4px;
}
.item small {
  color: var(--muted);
  font-size: 12px;
}
</style>

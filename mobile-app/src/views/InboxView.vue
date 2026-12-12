<script setup lang="ts">
import { computed } from 'vue'
import { CheckCircle2, ChevronRight, FileDiff, Clock3 } from '@lucide/vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { clock, members } from '@/stores/mobile-data'
import FeltFace from '@/ui/FeltFace.vue'
import InboxRow from '@/ui/InboxRow.vue'
import Control from '@/ui/Control.vue'
const hub = useMobileHubStore()
const groups = computed(() =>
  ['pending', 'running', 'recent'].map((g) => hub.aggregatedInbox.filter((i) => i.section === g)),
)
const cached = computed(() => hub.filteredHosts.some((h) => !h.synced || h.state !== 'online' || h.syncError))
const others = computed(() =>
  hub.hostList.filter(
    (h) => h.profile.hostId !== hub.selectedHostFilter && h.overviewItems.some((i) => i.section === 'pending'),
  ),
)
</script>
<template>
  <section v-for="(list, i) in groups" :key="i" class="inbox-section">
    <div class="section row">
      <h3>
        {{ ['待你处理', '进行中', '近期会话与结果'][i] }}
        <span>{{ cached && !list.length ? '待同步' : list.length }}</span>
      </h3>
      <small v-if="i === 0 && hub.selectedHostFilter !== 'all'"
        >全部主机 {{ hub.totalPendingCount }} 条待办</small
      >
    </div>
    <div v-if="list.length" class="group-list">
      <Control
        v-for="v in list"
        :key="v.hostId + v.id"
        variant="ghost"
        class="task-row"
        @click="hub.openItem(v)"
      >
        <InboxRow
          :title="v.title"
          :time="clock(v.updatedAt)"
          :phase="i === 0 ? 'write' : v.section"
          :project="v.project"
          :device="hub.hosts[v.hostId].profile.hostAlias"
          :fingerprint="hub.hosts[v.hostId].profile.shortFingerprint"
          :bot="v.botName"
          :offline="!hub.available(v.hostId)"
          :server="hub.hosts[v.hostId].platform === 'linux'"
        >
          <template #avatar><FeltFace :members="members(hub.hosts[v.hostId], v.botId)" /></template>
          <FileDiff v-if="i === 0" /><Clock3 v-else-if="i === 1" />{{ v.statusBadge || v.subtitle }}
        </InboxRow>
      </Control>
    </div>
    <div
      v-else-if="i === 0 && !cached && hub.selectedHostFilter !== 'all' && others.length"
      class="empty scope-complete"
    >
      <strong><CheckCircle2 />本机的待办已处理完</strong>
      <Control
        variant="ghost"
        @click="hub.selectedHostFilter = others.length === 1 ? others[0].profile.hostId : 'all'"
        >查看其他主机的 {{ hub.totalPendingCount }} 条待办{{
          others.length === 1 ? ' · ' + others[0].profile.shortFingerprint : ''
        }}<ChevronRight
      /></Control>
    </div>
    <div v-else class="empty">
      <CheckCircle2 v-if="!i && !cached" />{{
        cached ? '等待主机同步' : i ? '暂无记录' : '当前范围没有待处理事项'
      }}
    </div>
  </section>
</template>

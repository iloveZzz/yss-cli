<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Search, ChevronRight, MessageSquarePlus, Plus, FolderGit2 } from '@lucide/vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { name, members, str, row, rows, stateText } from '@/stores/mobile-data'
import { deliveryReason } from '@/stores/delivery'
import FeltFace from '@/ui/FeltFace.vue'
import Control from '@/ui/Control.vue'
import Panel from '@/ui/Panel.vue'
import DeliveryHosts from '@/ui/DeliveryHosts.vue'
import MandatePanel from './MandatePanel.vue'
import DeliveryPanel from './DeliveryPanel.vue'
const hub = useMobileHubStore()
const search = computed({ get: () => hub.search, set: (v) => (hub.search = v) }),
  creating = ref(false),
  picker = ref(false)
const records = computed(() =>
  hub.filteredHosts
    .flatMap((h) => h.deliveries.map((v) => ({ v, h })))
    .sort((a, b) => str(b.v.createdAt).localeCompare(str(a.v.createdAt))),
)
const choices = computed(() =>
  hub.filteredHosts.map((h, i) => ({
    id: h.profile.hostId,
    name: h.profile.hostAlias,
    fingerprint: h.profile.shortFingerprint,
    server: h.platform === 'linux',
    alternate: i % 2 === 1,
    reason: deliveryReason(h),
  })),
)
const recent = computed(() =>
  hub.filteredHosts
    .flatMap((h) =>
      rows(h.botsCatalog?.conversations)
        .filter((c) => !c.archived && str(c.title).includes(search.value.trim()))
        .map((c) => ({ c, h })),
    )
    .sort((a, b) => str(b.c.createdAt).localeCompare(str(a.c.createdAt))),
)
const entries = computed(() =>
  hub.filteredHosts.flatMap((h) =>
    [...rows(h.botsCatalog?.assistants), ...rows(h.botsCatalog?.channels)]
      .filter((b) => !b.archived && name(b).includes(search.value.trim()))
      .map((b) => ({ b, h })),
  ),
)
watch(
  () => hub.selectedHostFilter,
  () => {
    creating.value = false
    search.value = ''
    picker.value = false
  },
)
</script>
<template>
  <div class="seg" role="group" aria-label="工作类型" :style="{ '--at': Number(hub.engineering) }">
    <Control
      v-for="(text, i) in ['助手与会话', '工程交付']"
      :key="i"
      variant="ghost"
      :aria-pressed="hub.engineering === !!i"
      @click="
        () => {
          hub.engineering = !!i
          creating = false
        }
      "
      >{{ text }}</Control
    >
  </div>
  <template v-if="!hub.engineering">
    <div class="row">
      <label class="find grow"
        ><Search /><input
          data-slot="input"
          v-model="search"
          class="grow"
          aria-label="搜索"
          placeholder="搜索助手或会话"
      /></label>
      <Control variant="outline" class="icon" aria-label="新建会话" @click="picker = true"
        ><MessageSquarePlus
      /></Control>
    </div>
    <section v-if="recent.length">
      <div class="section row"><h3>近期会话</h3></div>
      <div class="group-list recent">
        <Control
          v-for="{ h, c } in recent"
          :key="h.profile.hostId + String(c.id)"
          class="item"
          variant="ghost"
          @click="hub.openConversation(h.profile.hostId, str(c.id))"
        >
          <FeltFace :members="members(h, c.ownerId)" /><span class="grow clip">{{ c.title || '新会话' }}</span
          ><small>{{ h.profile.shortFingerprint }}</small
          ><ChevronRight />
        </Control>
      </div>
    </section>
    <section>
      <div class="section row">
        <h3>助手与频道</h3>
        <small>{{ entries.length }} 个</small>
      </div>
      <div class="group-list">
        <Control
          v-for="{ h, b } in entries"
          :key="h.profile.hostId + String(b.id)"
          class="item"
          variant="ghost"
          :disabled="!hub.available(h.profile.hostId) || hub.inFlight.has('new:' + h.profile.hostId)"
          @click="hub.createNewConversation(h.profile.hostId, str(b.id))"
        >
          <FeltFace :members="members(h, b.id)" /><span class="grow"
            >{{ name(b)
            }}<small
              >{{ hub.hostDisplayLabel(h.profile.hostId) }} · {{ row(b.settings).title || '新建会话' }}</small
            ></span
          ><MessageSquarePlus />
        </Control>
      </div>
      <p v-if="!entries.length" class="empty">
        {{
          hub.filteredHosts.some((h) => h.syncing)
            ? '同步中…'
            : search
              ? '未找到匹配项'
              : '请在对应工作台添加助手'
        }}
      </p>
    </section>
    <Panel title="新建会话" v-if="picker" @close="picker = false">
      <Control
        v-for="{ h, b } in entries"
        :key="h.profile.hostId + String(b.id)"
        variant="ghost"
        class="item"
        :disabled="!hub.available(h.profile.hostId) || hub.inFlight.has('new:' + h.profile.hostId)"
        @click="
          () => {
            picker = false
            hub.createNewConversation(h.profile.hostId, str(b.id))
          }
        "
      >
        <FeltFace :members="members(h, b.id)" /><span class="grow"
          >{{ name(b)
          }}<small>{{ h.profile.hostAlias }} · {{ h.profile.shortFingerprint }}</small></span
        ><ChevronRight />
      </Control>
      <p v-if="!entries.length">当前筛选下暂无助手，请检查主机和搜索条件。</p>
    </Panel>
  </template>
  <template v-else>
    <div class="section row" v-if="records.length">
      <h3>{{ creating ? '选择主机' : '交付进度' }}</h3>
      <Control variant="outline" @click="creating = !creating"
        ><Plus v-if="!creating" />{{ creating ? '查看进度' : '新建交付' }}</Control
      >
    </div>
    <template v-for="h in hub.filteredHosts" :key="h.profile.hostId">
      <Control
        v-if="hub.delivery.traces[h.profile.hostId]"
        variant="outline"
        @click="hub.delivery.open(h.profile.hostId, hub.delivery.traces[h.profile.hostId].id)"
        >{{ h.profile.shortFingerprint }} · 核对原请求</Control
      >
      <Control
        v-for="d in h.l1Drafts.filter((x) => x.status === 'pendingReview')"
        :key="str(d.id)"
        variant="outline"
        :disabled="!hub.available(h.profile.hostId)"
        @click="
          hub.mandates.open({
            host: h.profile.hostId,
            id: str(d.id),
            kind: 'draft',
            deliveryId: str(d.deliveryId),
          })
        "
        >{{ h.profile.shortFingerprint }} · {{ d.title || d.goalSummary }} · 核对授权</Control
      >
    </template>
    <DeliveryHosts
      v-if="creating || !records.length"
      :hosts="choices"
      :guide="!records.length && hub.filteredHosts.every((h) => h.synced && !h.syncError)"
      @choose="hub.delivery.choose"
    />
    <div v-else class="group-list">
      <Control
        v-for="{ h, v } in records"
        :key="h.profile.hostId + str(v.id)"
        class="item"
        variant="ghost"
        @click="hub.delivery.open(h.profile.hostId, str(v.id))"
      >
        <FolderGit2 /><span class="grow"
          >{{ v.title || v.goal
          }}<small>{{ h.profile.shortFingerprint }} · {{ stateText(v.status) }}</small></span
        ><ChevronRight />
      </Control>
    </div>
    <MandatePanel v-if="hub.mandates.state.target" />
    <DeliveryPanel
      v-if="hub.delivery.state.host"
      @close="
        () => {
          hub.delivery.close()
          creating = false
        }
      "
    />
  </template>
</template>

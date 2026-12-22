<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Search, ChevronRight, MessageSquarePlus } from '@lucide/vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { name, members, str, row, rows, stateText } from '@/stores/mobile-data'
import FeltFace from '@/ui/FeltFace.vue'
import Control from '@/ui/Control.vue'
import Panel from '@/ui/Panel.vue'
const hub = useMobileHubStore()
const topic = ref<{ host: string; owner: string; previous: string | null; version: number }>()
const projectId = ref('')
const history = ref(false),
  permission = ref('requestEdit')
const capability = ref<Record<string, unknown>>({})
const previous = computed(() =>
  source.value?.botsCatalog?.conversations.find((c) => c.id === topic.value?.previous),
)
const receiver = computed(() => {
  const channel = source.value?.botsCatalog?.channels.find((c) => c.id === topic.value?.owner)
  return source.value?.botsCatalog?.assistants.find((a) => a.id === row(channel?.settings).defaultAssistantId)
})
const blockers = computed(() =>
  topic.value?.previous
    ? (source.value?.matters?.filter(
        (m) =>
          m.conversationId === topic.value?.previous && !['completed', 'terminated'].includes(str(m.status)),
      ) ?? [])
    : [],
)
watch(topic, async (t, _, cleanup) => {
  let stale = false
  cleanup(() => (stale = true))
  permission.value = 'requestEdit'
  capability.value = {}
  if (!t || !receiver.value) return
  const value = await hub.features(t.host, str(receiver.value.id))
  if (!stale) capability.value = value
})
const source = computed(() => hub.hosts[topic.value?.host ?? ''])
function enter(host: string, entry: Record<string, unknown>, create = false) {
  hub.selectAuthority(host)
  const catalog = hub.hosts[host]?.botsCatalog
  if (!catalog) return
  const owner = str(entry.id)
  if (!catalog.channels.some((c) => c.id === owner)) return hub.createNewConversation(host, owner)
  const previous = str(entry.currentId) || null
  if (previous && !create) return hub.openConversation(host, previous)
  projectId.value = ''
  topic.value = { host, owner, previous, version: catalog.version }
}
async function confirmTopic() {
  const t = topic.value
  if (!t || !projectId.value) return
  await hub.createNewConversation(t.host, t.owner, projectId.value, t.previous, t.version, permission.value)
}
const search = computed({ get: () => hub.search, set: (v) => (hub.search = v) }),
  picker = ref(false)
const recent = computed(() =>
  hub.filteredHosts
    .flatMap((h) =>
      rows(h.botsCatalog?.conversations)
        .filter((c) => !!c.archived === history.value && str(c.title).includes(search.value.trim()))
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
    search.value = ''
    picker.value = false
  },
)
</script>
<template>
    <Control v-if="hub.previousTarget" variant="outline" data-origin="resume" @click="hub.resumeConversation"
      >回到上次会话 · {{ hub.hostDisplayLabel(hub.previousTarget.id) }} <ChevronRight
    /></Control>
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
    <Control variant="ghost" @click="history = !history">{{
      history ? '返回近期会话' : '查看归档话题与草稿'
    }}</Control>
    <p v-if="history && !recent.length">没有匹配的归档话题。</p>
    <section v-if="recent.length">
      <div class="section row">
        <h3>{{ history ? '归档话题 · 只读' : '近期会话' }}</h3>
      </div>
      <div class="group-list recent">
        <Control
          v-for="{ h, c } in recent"
          :key="h.profile.hostId + String(c.id)"
          class="item"
          variant="ghost"
          :data-origin="h.profile.hostId + ':chat:' + str(c.id)"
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
          :data-origin="h.profile.hostId + ':bot:' + str(b.id)"
          @click="enter(h.profile.hostId, b)"
        >
          <FeltFace :members="members(h, b.id)" /><span class="grow"
            >{{ name(b)
            }}<small
              >{{ hub.hostDisplayLabel(h.profile.hostId) }} ·
              {{ b.currentId ? '打开当前话题' : row(b.settings).title || '新建会话' }}</small
            ></span
          ><ChevronRight v-if="b.currentId" /><MessageSquarePlus v-else />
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
    <Panel
      v-if="topic && source"
      protected
      :busy="hub.inFlight.has('new:' + topic.host)"
      v-slot="{ dismiss }"
      title="另建频道话题"
      @close="topic = undefined"
    >
      <strong>{{ hub.hostDisplayLabel(topic.host) }} · {{ previous?.title || '新话题' }}</strong>
      <p>
        {{ receiver ? name(receiver) : '尚未指定默认助手' }} · {{ capability.host || '宿主待核对' }} /
        {{ row(capability.model).id || '默认模型' }}
      </p>
      <p v-if="capability.reason">{{ capability.reason }}</p>
      <label class="field"
        >权限<select v-model="permission">
          <option value="readOnly">只读</option>
          <option value="requestEdit">先询问</option>
        </select></label
      >
      <small
        >实际权限上限 ·
        {{
          permission === 'readOnly' || capability.permission === 'readOnly'
            ? '只读'
            : capability.permission === 'requestEdit'
              ? '先询问'
              : '待主机核对'
        }}</small
      >
      <p v-for="m in blockers" :key="str(m.id)">
        尚未办结 · {{ m.goal }} · {{ m.nextStep || stateText(m.status) }}
      </p>
      <p v-if="topic.previous">成功后将归档原话题，草稿仍保留在原处。若有未办结事项，原话题保持不变。</p>
      <label class="field"
        >选择工程<select v-model="projectId">
          <option value="">请选择工程</option>
          <option
            v-for="p in source.projects.filter((p) => p.active !== false)"
            :key="str(p.id)"
            :value="p.id"
          >
            {{ p.name }}
          </option>
        </select></label
      >
      <p role="alert" v-if="hub.globalError">{{ hub.globalError }}</p>
      <Control
        :disabled="!!blockers.length || !projectId || hub.inFlight.has('new:' + topic.host)"
        @click="confirmTopic"
        >{{ topic.previous ? '确认归档并另建' : '创建话题' }}</Control
      >
      <Control variant="outline" :disabled="hub.inFlight.has('new:' + topic.host)" @click="dismiss"
        >取消</Control
      >
    </Panel>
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
            enter(h.profile.hostId, b, true)
          }
        "
      >
        <FeltFace :members="members(h, b.id)" /><span class="grow"
          >{{ name(b) }}<small>{{ h.profile.hostAlias }} · {{ h.profile.shortFingerprint }}</small></span
        ><ChevronRight />
      </Control>
      <p v-if="!entries.length">当前筛选下暂无助手，请检查主机和搜索条件。</p>
    </Panel>
</template>

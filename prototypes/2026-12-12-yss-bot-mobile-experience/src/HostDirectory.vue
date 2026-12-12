<script setup lang="ts">
import { computed, ref, nextTick } from 'vue'
import { enter } from '@mobile/motion'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  ChevronRight,
  ChevronDown,
  MessageCirclePlus,
  Monitor,
  Search,
  X,
  Clock3,
  FolderGit2,
} from '@lucide/vue'
import type { Task, Host } from './model'
import DeliveryHosts from '@mobile/DeliveryHosts.vue'
import FeltAvatar from './FeltAvatar.vue'
const props = defineProps<{
  directory: Host[]
  tasks: Task[]
  created: { id: number; host: string; version: number; status: string; edit: boolean; output: string }[]
  assistants: string[]
}>()
const emit = defineEmits<{
  resume: [id: number]
  open: [task: Task]
  start: [host: Host]
  create: [host: Host, bot: string]
  top: []
}>()
const engineering = defineModel<boolean>('engineering', { required: true })
const query = defineModel<string>('query', { required: true })
const expanded = defineModel<number>('expanded', { required: true })
const controls = ref<HTMLElement>()
const search = ref<HTMLElement>()
const choosing = ref(Boolean(query.value))
function startSearch() {
  choosing.value = true
  nextTick(() => search.value?.querySelector('input')?.focus())
}
function endSearch() {
  choosing.value = false
  query.value = ''
  emit('top')
  nextTick(() => document.querySelector<HTMLElement>('.directory-tools .icon')?.focus())
}
function clear() {
  query.value = ''
  search.value?.querySelector('input')?.focus()
  emit('top')
}
const choosingHost = ref(false)
const visibleRecords = computed(() => props.created.filter((x) => props.directory.some((h) => h.id === x.host)))
const options = computed(() =>
  props.directory.map((h) => ({
    id: h.id,
    name: h.name,
    fingerprint: h.id,
    server: h.id === '7B12',
    alternate: h.id === '3C8E',
    reason:
      h.id === '7B12'
        ? (h.online ? '在线' : '离线') + ' · Linux 不支持工程交付'
        : !h.online
          ? '离线 · 请先恢复连接'
          : h.stalled
            ? '主机停滞'
            : !h.trusted
              ? '在线 · 需在主机上开启 L3'
              : '',
  })),
)
function choose(id: string) {
  const host = props.directory.find((h) => h.id === id)
  if (host) {
    choosingHost.value = false
    emit('start', host)
  }
}
const sections = computed(() =>
  props.directory.map((host) => {
    const term = query.value.trim().toLowerCase()
    return {
      host,
      bots: props.assistants.filter((n) => n.toLowerCase().includes(term)),
      chats: props.tasks.filter(
        (t) => t.host === host.id && [t.title, t.project, t.bot].some((s) => s.toLowerCase().includes(term)),
      ),
    }
  }),
)
function switchSection(i: number) {
  const changed = engineering.value !== !!i
  engineering.value = !!i
  emit('top')
  if (changed)
    nextTick(() => {
      const sections = controls.value?.parentElement?.querySelectorAll('.directory')
      sections?.forEach((section) => enter(section, i ? 12 : -12, 0, 205))
    })
}
</script>
<template>
  <div ref="controls" class="directory-controls stack">
    <div v-if="!choosing || engineering" class="directory-tools row">
      <div class="subtabs row" role="group" aria-label="助手与交付分区">
        <Button
          v-for="(label, i) in ['会话', '工程交付']"
          :key="label"
          variant="ghost"
          :aria-pressed="engineering === !!i"
          @click="switchSection(i)"
          >{{ label }}</Button
        >
      </div>
      <Button
        v-if="!engineering"
        variant="ghost"
        class="icon"
        aria-label="搜索助手、频道和会话"
        @click="startSearch"
        ><Search
      /></Button>
    </div>
    <div v-else class="row search-open">
      <div ref="search" class="find grow">
        <Search /><Input
          v-model="query"
          @input="emit('top')"
          @keydown.esc="!$event.isComposing && endSearch()"
          aria-label="搜索助手、频道和会话"
          placeholder="搜索助手、频道和会话"
        />
        <Button v-if="query" variant="ghost" aria-label="清除搜索" class="icon" @click="clear"><X /></Button>
      </div>
      <Button variant="ghost" class="cancel-search" @click="endSearch">取消</Button>
    </div>
  </div>
  <template v-if="engineering">
    <div v-if="visibleRecords.length" class="section row">
      <h3>交付进度</h3>
      <Button
        class="compact"
        variant="ghost"
        :aria-expanded="choosingHost"
        @click="choosingHost = !choosingHost"
        ><FolderGit2 />{{ choosingHost ? '收起主机' : '新建交付' }}</Button
      >
    </div>
    <DeliveryHosts
      v-if="!visibleRecords.length || choosingHost"
      :hosts="options"
      :guide="!visibleRecords.length"
      @choose="choose"
    />
    <article v-for="x in visibleRecords" :key="x.id" class="box record-item">
      <Button
        :id="'delivery-' + x.id"
        class="item"
        variant="ghost"
        :aria-expanded="expanded === x.id"
        @click="expanded = expanded === x.id ? 0 : x.id"
      >
        <span class="grow"
          ><strong>库存扣减防重 · 交付 {{ x.id }}</strong
          ><small
            >{{ x.host }} · 版本 {{ x.version }} · <span class="status">{{ x.status }}</span></small
          ></span
        ><ChevronDown />
      </Button>
      <template v-if="expanded === x.id"
        ><p>订单服务 · 后端研发助手 · {{ x.edit ? '单轮候选编辑' : '只读' }}</p>
        <small>AC-01 · 重复提交只扣减一次</small>
        <p>{{ x.output }}</p>
        <Button
          v-if="['草稿已保存', '准备工作区', '等待确认', '派发待核对', '已受理', '执行中'].includes(x.status)"
          variant="outline"
          @click="emit('resume', x.id)"
          >{{ ['已受理', '执行中'].includes(x.status) ? '模拟进度更新' : '继续核对' }}</Button
        >
      </template>
    </article>
  </template>
  <template v-else>
    <section v-for="{ host: a, bots, chats } in sections" :key="a.id" class="directory">
      <div class="section row">
        <h3>
          {{ a.name }} <span>{{ a.id }}</span>
        </h3>
        <small
          ><i v-if="a.online && !a.stalled" class="dot" />{{
            !a.online ? '离线' : a.stalled ? '停滞' : '在线'
          }}
          · {{ a.trusted ? '已获 L3' : '普通权限' }}</small
        >
      </div>
      <p v-if="!a.online || a.stalled" class="notice neutral">请恢复连接或手动切换主机。</p>
      <template v-if="!engineering">
        <div v-if="bots.length" class="group-list">
          <div class="row line" v-for="bot in bots" :key="bot">
            <FeltAvatar :bot="bot" :host="a.id" />
            <div class="grow">
              <strong>{{ bot }}</strong>
              <small>{{ bot === '前端验收' ? 'DSH' : 'Pi' }} · 先询问</small>
            </div>
            <Button
              variant="ghost"
              class="icon create"
              :aria-label="'新会话 · ' + bot + ' · ' + a.id"
              :title="'与' + bot + '开始新会话'"
              :disabled="!a.online || a.stalled"
              @click="emit('create', a, bot)"
              ><MessageCirclePlus
            /></Button>
          </div>
        </div>
        <template v-if="chats.length">
          <h4><Clock3 />近期会话</h4>
          <div class="group-list recent">
            <Button variant="ghost" class="item" v-for="t in chats" :key="t.id" @click="emit('open', t)">
              <FeltAvatar :host="t.host" :bot="t.bot" />
              <span class="grow">{{ t.title }}<small v-if="t.fullAccess">直接执行 · 仅可查看</small></span
              ><ChevronRight />
            </Button>
          </div>
        </template>
        <div v-if="!bots.length && !chats.length" class="empty"><Search />没有匹配结果，请修改搜索词。</div>
      </template>
    </section>
  </template>
  <small class="footer-note"
    ><Monitor />{{ engineering ? '在桌面正式签收规格' : '在桌面管理助手和频道' }}</small
  >
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Archive, ArrowUpRight, BookOpen, Brain, FileText, Lock, Pin, Search, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import SingleSelect from '@/components/SingleSelect.vue'
import type { MemoryScope } from '@/services/memory-context'
import type { BotOptionsChange } from '@/services/workbench-bots'
import { usage, type Entry } from '../schemas/context'

const props = defineProps<{ data: MemoryScope; entries: Entry[]; applicable?: Entry[]; ignored: string[]
  project?: string; checkable: boolean; busy: boolean; selected: string; initialFilter: string; lean: boolean }>()
const emit = defineEmits<{ check: []; edit: [entry: Entry]; archive: [entry: Entry]; save: [change: BotOptionsChange]
  project: [entry?: Entry]; source: [id:string, round?:string]; counts: [] }>()
const query = ref('')
const filter = ref(props.initialFilter === '待确认' ? '待确认' : '全部')
const method = ref(props.initialFilter === '始终使用' ? '始终使用' : '全部方式')
const methods = ['全部方式','始终使用','相关时使用','已锁定'].map(value => ({label:value,value}))
const selectedKey = ref(props.selected)
const pending = computed(() => props.entries.filter(e => e.status === '待确认').length)
const list = computed(() => props.entries.filter(e => {
  const m = e.row
  if (filter.value !== '全部' && filter.value !== e.kind && filter.value !== e.status) return false
  if (method.value === '已锁定' ? !m.locked : method.value !== '全部方式' && method.value !== usage(m)) return false
  return [m.title, m.text, m.topic, ...m.aliases ?? [], ...m.pathPrefixes ?? [], ...m.sourceRefs?.flatMap(s => [s.title, s.excerpt]) ?? []]
    .join(' ').toLowerCase().includes(query.value.trim().toLowerCase())
}))
watch([query, filter, method], () => { selectedKey.value = '' })
watch(() => props.selected, key => { selectedKey.value = key })
const current = computed(() => list.value.find(e => e.key === selectedKey.value) ?? list.value[0])
const original = computed(() => props.entries.find(e => e.personal === current.value?.personal && e.row.id === current.value?.row.supersedes))
const rule = computed(() => {
  const e = current.value
  if (!e) return ''
  if (e.status !== '有效') return e.status + ' · 暂不参与选择'
  if (e.row.experience) return '仅主动查询，使用前先核实环境。'
  if (e.personal && !props.data.options?.memoryEnabled) return '个人记忆读取已关闭'
  if (!props.applicable) return '尚无可用普通话题，请先选择话题。'
  if (e.personal && props.ignored.includes(e.row.id)) return '下一轮已忽略，将跳过历史恢复和简报。'
  if (props.lean && e.row.pinned === false) return '精简模式不自动选入专题。'
  if (e.personal && !props.applicable.includes(e)) return '当前话题不适用'
  return e.row.pinned !== false ? e.range + ' · 按权限、模式和容量使用' : '相关时才选入'
})
const search = ref<InstanceType<typeof Input>>()
function clear() { query.value = ''; search.value?.$el.focus() }
const sources = computed(() => {
  const refs = current.value?.row.sourceRefs ?? []
  const latestManual = refs.findLast(ref => ref.kind === 'manual')
  return refs.filter(ref => ref.kind !== 'manual' || ref === latestManual)
})
function origin(e: Entry) {
  const ref = e.row.sourceRefs?.[0]
  return e.row.restricted && !ref ? '来源受限' : ref?.kind === 'manual' ? '手动添加' : ref?.title || (ref?.roundId ? '话题记录' : e.range)
}
</script>
<template>
  <div class="mc-row mc-filters">
    <div class="mc-search"><Search :size="16" /><Input ref="search" v-model="query" placeholder="搜索内容、别名、路径或来源" aria-label="搜索记忆" />
      <button v-if="query" aria-label="清空搜索" @click="clear"><X :size="16" /></button>
    </div>
    <SingleSelect v-model="method" aria-label="使用方式" :options="methods" />
    <div class="mc-row mc-chips">
      <button v-for="label in ['全部','个人记忆','工程事实','工作经验','待确认','已停用']" :key="label" :aria-pressed="label === filter" @click="filter = label">
        {{ label }}<span v-if="label === '待确认' && pending"> {{ pending }}</span>
      </button>
    </div>
  </div>
  <div class="mc-grid mc-library">
    <section class="mc-panel mc-table">
      <div class="mc-line mc-stats"><strong>列表 {{ list.length }} 条</strong>
        <button v-if="data.options" @click="emit('counts')">个人 · 已保存 {{ data.saved }}　│　有效 {{ data.effective }}　│　当前适用 {{ applicable?.length ?? '—' }}　ⓘ</button>
        <span v-else>仅工程共享资料</span>
      </div>
      <div class="mc-list-row mc-columns"><span>记忆内容</span><span>适用范围</span><span>使用方式</span><span>状态</span></div>
      <div class="mc-scroll">
        <button v-for="e in list" :key="e.key" class="mc-list-row" :aria-pressed="current === e" @click="selectedKey = e.key">
          <span class="mc-row">
            <i><component :is="e.personal ? Brain : e.row.experience ? BookOpen : FileText" :size="16" /></i>
            <span class="mc-clip"><strong><Lock v-if="e.row.locked" :size="12" class="inline" /> {{ e.label }}</strong><small>{{ e.kind }} · {{ origin(e) }}</small></span>
          </span>
          <span>{{ e.range }}</span><span><Pin v-if="e.row.pinned" :size="14" class="inline" /> {{ usage(e.row) }}</span>
          <span :class="e.status === '有效' ? 'mc-good' : 'mc-muted'">●　{{ e.status }}</span>
        </button>
        <div v-if="!list.length" class="mc-empty">未找到匹配的记忆
          <Button variant="outline" size="sm" @click="filter = '全部'; method = '全部方式'; clear()">重置筛选</Button>
        </div>
      </div>
    </section>
    <section v-if="current" :key="current.key" class="mc-panel mc-detail">
      <div class="mc-line"><strong>记忆详情</strong><small>版本 {{ current.row.revision ?? 1 }}</small></div>
      <h3>{{ current.label }}</h3>
      <div v-if="original" class="mc-note"><strong>原结论 · {{ original.range }}</strong><p>{{ original.row.text }}</p>待审期间暂停使用，确认后仅保留新结论。</div>
      <p class="whitespace-pre-wrap"><b v-if="original">新建议　</b>{{ current.row.text }}</p>
      <dl>
        <dt>类别</dt><dd>{{ current.kind }}</dd>
        <dt>范围</dt><dd>{{ current.row.projectId ? project + ' · ' : '' }}{{ current.range }}</dd>
        <dt>使用方式</dt><dd>{{ usage(current.row) }}</dd>
        <dt>当前状态</dt><dd>{{ current.status }} {{ current.row.locked ? '· 已锁定' : '' }}</dd>
      </dl>
      <div class="mc-note">
        <div class="mc-line"><strong>什么时候会用？</strong><button v-if="checkable" class="mc-link" @click="emit('check')">试一试 <ArrowUpRight class="inline" :size="14" /></button></div>
        <p>{{ rule }}</p>
        <div v-if="current.row.pinned === false" class="mc-row mc-tags">
          <span v-if="current.row.topic">专题 · {{ current.row.topic }}</span>
          <span v-for="a in current.row.aliases" :key="a">别名 · {{ a }}</span>
          <small v-for="path in current.row.pathPrefixes" :key="path">路径 · {{ path }}</small>
        </div>
      </div>
      <strong>来源</strong>
      <small v-if="current.row.restricted">原始材料无权查看</small>
      <div v-for="src in sources" :key="src.id" class="mc-note">
        <button v-if="src.conversationId" class="mc-link" @click="emit('source',src.conversationId,src.roundId)">{{ src.title || '查看来源轮次' }} ↗</button>
        <span v-else>手动维护</span><p v-if="src.excerpt">{{ src.excerpt }}</p>
      </div>
      <small v-if="!current.row.restricted && !current.row.sourceRefs?.length">未采集来源摘录</small>
      <div v-if="current.personal" class="mc-row">
        <template v-if="current.row.archived">
          <Button v-if="!current.row.supersededBy" size="sm" :disabled="busy" @click="emit('save',{action:'restoreMemory',id:current.row.id})">恢复至待确认</Button>
        </template>
        <template v-else-if="current.row.state === 'candidate'">
          <Button size="sm" :disabled="busy" @click="emit('edit',current)">核对并确认</Button>
          <Button variant="outline" size="sm" :disabled="busy" @click="emit('save',{action:'forgetMemory',id:current.row.id})">拒绝</Button>
        </template>
        <template v-else>
          <Button size="sm" variant="outline" :disabled="busy" @click="emit('edit',current)">编辑</Button>
          <Button size="sm" variant="outline" :disabled="busy || (current.status !== '有效' && !current.row.locked)" @click="emit('save',{action:'lockMemory',id:current.row.id,locked:!current.row.locked})">{{ current.row.locked ? '解锁' : '锁定' }}</Button>
          <Button size="sm" variant="outline" :disabled="busy" @click="emit('archive',current)"><Archive />归档</Button>
          <small>锁定防止自动整理和替代，不会改为常驻或续期。</small>
        </template>
      </div>
      <Button v-else-if="data.options" size="sm" variant="outline" @click="emit('project',current)">查看工程原件与审核</Button>
    </section>
    <section v-else class="mc-panel mc-empty">请选择一条记忆查看详情</section>
  </div>
</template>

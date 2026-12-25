<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowRight, ArrowUp, Bot, Brain, Check, Gauge, Layers, Plus, ScanSearch, SlidersHorizontal, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { SwitchRoot, SwitchThumb } from 'reka-ui'
import LoadingSkeleton from '@/components/LoadingSkeleton.vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import { errorMessage } from '@/services/workbench'
import { composerReferenceLabel, type BotCatalog, type BotComposerReference, type BotConversationView, type BotDraft, type ContextMode } from '@/services/workbench-bots'
import { useMemoryScope } from '../hooks/useMemoryScope'
import { ignoreReference } from '../hooks/memoryActions'
import { memoryDraft, type MemoryChange, type MemoryDraft } from '../schemas/memory'
import { entries, modes, type Entry } from '../schemas/context'
import MemoryLibrary from './MemoryLibrary.vue'
import MemoryRound from './MemoryRound.vue'
import MemoryCheck from './MemoryCheck.vue'
import BotMemoryEditor from './BotMemoryEditor.vue'
import BotMemoryTidyDrawer from './BotMemoryTidyDrawer.vue'
import BotKnowledge from './BotKnowledge.vue'
import './memory-center.css'

const props = defineProps<{
  catalog: BotCatalog; view?: BotConversationView; draft?: BotDraft; canSend: boolean; blocked: boolean
  message?: string; topicPending?: boolean; distilling: boolean; distillMessage: string
  switchMode: (mode: ContextMode | 'exit' | 'fresh', discard: boolean) => Promise<void>
}>()
const emit = defineEmits<{ refresh: []; draft: [value:string]; references: [refs:BotComposerReference[]]
  send: []; distill: []; handoff: [facts:boolean] }>()
const route = useRoute(), router = useRouter()
const tabs = ['记忆','上下文','管理']
const tab = ref(tabs.includes(String(route.query.tab)) ? String(route.query.tab) : '记忆')
const owners = computed(() => [...props.catalog.catalog.assistants.filter(a => !a.archived).map(a => ({value:a.id,label:a.settings.name})),
  ...props.catalog.catalog.channels.filter(c => !c.archived).map(c => ({value:c.id,label:c.settings.name + ' · 频道'}))])
const projects = computed(() => props.catalog.projects.map(p => ({value:p.id,label:p.name})))
const original = computed(() => props.catalog.conversations.find(c => c.id === route.query.conversation))
const owner = ref(''), project = ref('')
function locate() {
  owner.value = String(route.query.owner || original.value?.ownerId || owners.value[0]?.value || '')
  project.value = original.value?.projectId || ''
}
watch([() => route.query.conversation, () => original.value?.ownerId, () => original.value?.projectId], locate, { immediate:true })
const identity = computed(() => owners.value.find(o => o.value === owner.value))
const projectName = computed(() => projects.value.find(p => p.value === project.value)?.label)
const visibleOwner = computed(() => identity.value && (!project.value || projectName.value) ? owner.value : '')
const scope = computed(() => ({ownerId:visibleOwner.value,projectId:project.value || null}))
const channel = computed(() => props.catalog.catalog.channels.some(c => c.id === owner.value))
const matching = computed(() => props.catalog.conversations.filter(c => c.ownerId === owner.value && (c.projectId ?? '') === project.value))
const topics = computed(() => matching.value.filter(c => !c.archived && !c.temporaryClosed).map(c => ({value:c.id,label:c.title})))
const records = computed(() => matching.value.filter(c => c.temporaryClosed).map(c => ({value:c.id,label:'临时话题 · ' + new Date(c.createdAt).toLocaleString() + ' · ' + c.id.slice(0,4)})))
const topicInScope = computed(() => matching.value.some(c => c.id === route.query.conversation))
const view = computed(() => topicInScope.value &&
  props.view?.conversation.id === route.query.conversation && props.view?.conversation.ownerId === owner.value &&
  (props.view.conversation.checkout?.projectId ?? '') === project.value && !props.view.conversation.unavailableProject
  ? props.view : undefined)
const conv = computed(() => view.value?.conversation)
const mode = computed(() => conv.value?.contextMode ?? 'auto')
const temp = computed(() => mode.value === 'temporary')
const sealed = computed(() => view.value?.contextSession?.invalidatedNeedsFresh)
const available = computed(() => conv.value && !conv.value.archived && !sealed.value && !conv.value.delegationIsolated && !channel.value)
const {data,error,notice,busy,loading,save,reload,retryable} = useMemoryScope(() => scope.value, () => emit('refresh'))
const saved = computed(() => notice.value === '已保存')
watch(saved, (visible, _, cleanup) => {
  if (!visible) return
  const timer = window.setTimeout(() => { notice.value = '' }, 2200)
  cleanup(() => window.clearTimeout(timer))
})
const feedback = computed(() => error.value || (!saved.value && notice.value) || (view.value && props.message))
const options = computed(() => data.value?.options)
const all = computed(() => entries(data.value))
const pending = computed(() => all.value.filter(e => e.status === '待确认').length)
const applicable = computed(() => !available.value ? undefined : all.value.filter(e => e.personal && options.value?.memoryEnabled &&
  !temp.value && e.status === '有效' && (mode.value !== 'lean' || e.row.pinned !== false) &&
  (e.row.scope === 'assistant' ? !project.value || !['decision','fact'].includes(e.row.category ?? '') : e.row.scope === 'project' && e.row.projectId === project.value)))
const refs = computed(() => view.value ? props.draft?.composerReferences ?? [] : [])
const ignored = computed(() => refs.value.filter(r => r.kind === 'ignore_memory').map(r => {
  const entry = applicable.value?.find(e => e.row.id === r.id)
  return {id:r.id,entry,stale:!entry || (entry.row.revision ?? 1) !== r.revision}
}))
const stale = computed(() => ignored.value.some(r => r.stale))
const canCheck = computed(() => !!available.value && !temp.value && !!options.value && !stale.value)
const brief = computed(() => !view.value?.rounds.length && mode.value === 'auto' && !ignored.value.length && options.value?.recentWorkEnabled)
const writing = computed(() => !temp.value && options.value?.memoryCandidatesEnabled)
const sources = computed(() => view.value?.rounds.map((r,i) => ({r,n:i+1})).filter(({r}) =>
  r.bot.contextStart === conv.value?.contextStart && r.bot.memoryCandidatesEnabled && r.bot.prompt.trim() && !r.bot.matterId && ['completed','succeeded'].includes(r.status)) ?? [])
const dialog = ref('')
const form = ref<MemoryDraft>()
const selectionVersion = ref(0)
const selected = ref('')
const filter = ref('')
const target = shallowRef<Entry>()
const switching = ref(false)
const menu = ref(false)
const locked = computed(() => props.blocked || busy.value || switching.value)
const selectedProjects = computed(() => props.catalog.projects.filter(p => p.id === project.value))
const actions = [
  { key:'memoryEnabled', label:'使用已有个人记忆', hint:'不影响工程共享事实、手选历史和近期工作简报。' },
  { key:'memoryCandidatesEnabled', label:'允许生成个人候选', hint:'仅允许提出待审建议，不会启动定时提炼。' },
  { key:'recentWorkEnabled', label:'新会话使用最近 48 小时的工作简报', hint:'只在自动模式且符合恢复条件时带入，不影响个人记忆开关。' },
] as const
watch([scope, () => route.query.conversation], () => {
  dialog.value = filter.value = selected.value = ''
  target.value = form.value = undefined
  notice.value = ''
  menu.value = false
}, {flush:'sync'})
watch([() => conv.value?.inheritance?.optionsRevision, () => view.value?.rounds.length, sealed], () => {
  if (!busy.value) void reload()
})
const editingMemory = computed(() => ['新增记忆','确认建议','编辑记忆'].includes(dialog.value))
watch([data, retryable], ([value, offline]) => {
  // Keep the edit in memory only. Do not show it until the original scope is authorized again.
  if (!value && offline && editingMemory.value && form.value) return
  if (!value) { dialog.value = ''; target.value = form.value = undefined; return }
  if (target.value && ['归档记忆', '核对新版本'].includes(dialog.value) && !busy.value) {
    target.value = undefined
    dialog.value = ''
    notice.value = '原件已变化，请重新核对。'
  }
  if (form.value?.id && (form.value.candidate || form.value.isEdit) &&
      !value.options?.memories.some(m => m.id === form.value?.id)) {
    form.value = undefined
    dialog.value = ''
    notice.value = '原件已失效或不在当前范围。'
  }
})
watch(canCheck, allowed => {
  if (!allowed && ['检查草稿', '试一试'].includes(dialog.value)) dialog.value = ''
})
watch(tab, () => { notice.value = ''; menu.value = false })
function library(key = '', kind = '') {
  dialog.value = ''
  selectionVersion.value++
  selected.value = key
  filter.value = kind
  tab.value = '记忆'
}
function choose(id: string, at?: string) {
  dialog.value = ''
  tab.value = '上下文'
  void router.replace({path:'/memory-context',query:{conversation:id,tab:'上下文',at,origin:route.query.origin || route.query.conversation}})
}
function edit(e?: Entry) {
  if (!options.value) return
  form.value = memoryDraft(options.value, e?.row, project.value || undefined)
  if (!e && !form.value.scopeChoice) form.value.scopeChoice = 'assistant'
  dialog.value = !e ? '新增记忆' : e.row.state === 'candidate' ? '确认建议' : '编辑记忆'
}
async function submit(change: MemoryChange) {
  const editing = form.value?.isEdit
  if (!await save(change, form.value?.baseRevision)) return
  form.value = undefined
  if (editing) dialog.value = ''
  else library('personal:' + change.id)
}
function manage(e?: Entry) { target.value = e; dialog.value = '工程资料与治理' }
async function context(next: ContextMode | 'exit' | 'fresh', confirmed = false) {
  menu.value = false
  if (locked.value || !conv.value) return
  if (!confirmed && next === 'temporary') { dialog.value = '新建临时话题'; return }
  if (!confirmed && next === 'exit' && (props.draft?.text || props.draft?.images?.length || refs.value.length || props.draft?.reference)) {
    dialog.value = '放弃临时草稿？'; return
  }
  switching.value = true
  notice.value = dialog.value = ''
  try { await props.switchMode(next, confirmed); await reload() }
  catch (e) { notice.value = errorMessage(e) }
  finally { switching.value = false }
}
function ignore(e: Entry, replace = false) {
  if (!e.personal || !applicable.value?.includes(e) || locked.value) return
  const items = refs.value.filter(r => r.kind !== 'ignore_memory' || r.id !== e.row.id)
  if (!replace && items.length < refs.value.length) return
  if (items.length >= 20) { notice.value = '引用已达 20 项，请先移除一项。草稿已保留。'; return }
  emit('references',[...items,ignoreReference(e.row)])
  dialog.value = ''
  tab.value = '上下文'
}
function remove(id:string) { emit('references', refs.value.filter(r => r.kind !== 'ignore_memory' || r.id !== id)) }
function toggle(key: typeof actions[number]['key'], enabled:boolean) {
  if (busy.value || loading.value) return
  if (key === 'memoryEnabled' && !enabled) dialog.value = '关闭个人记忆读取？'
  else void save({ action:key, enabled })
}
function handoff(facts:boolean) { dialog.value = ''; emit('handoff',facts) }
function model() {
  if (!writing.value || !available.value || !sources.value.length || locked.value || props.distilling) return
  dialog.value = ''
  emit('distill')
}
</script>
<template>
  <div class="mc-root">
    <header class="mc-line">
      <div class="mc-heading">
        <h1>记忆与上下文</h1>
        <span class="mc-feedback" role="status">
          <span v-if="busy">保存中…</span>
          <span v-else-if="saved && !error" class="mc-good"><Check :size="14" />已保存</span>
        </span>
      </div>
      <div class="mc-pickers">
        <SingleSelect v-model="project" content-class="mc-picker-menu" aria-label="工程" :disabled="busy || temp" :options="[{value:'',label:'未绑定工程'}, ...projects]" />
        <SingleSelect v-model="owner" content-class="mc-picker-menu" aria-label="助手" :disabled="busy || temp" :options="owners" placeholder="选择助手" />
      </div>
    </header>
    <div class="mc-line mc-tabs">
      <Tabs v-model="tab"><TabsList moving-indicator class="segmented-tabs" aria-label="记忆与上下文">
        <TabsTrigger v-for="(label,i) in tabs" :key="label" :value="label"><component :is="[Brain,Layers,SlidersHorizontal][i]" :size="16" />{{ label }}</TabsTrigger>
      </TabsList></Tabs>
      <div class="mc-tab-action">
        <Button v-if="tab === '记忆' && options" size="sm" :disabled="busy" @click="edit()"><Plus />新增记忆</Button>
        <Button v-else-if="tab === '管理'" variant="outline" size="sm" @click="library()">返回记忆库</Button>
      </div>
    </div>
    <div v-if="!identity || !scope.ownerId" class="mc-empty mc-workspace">
      <p>请先选择可用助手和工程。</p>
      <Button as-child variant="outline" size="sm"><RouterLink to="/bots">前往 Bot 工作区 <ArrowRight /></RouterLink></Button>
    </div>
    <LoadingSkeleton v-else-if="loading && !data" :variant="tab === '记忆' ? 'table' : 'form'" label="正在加载当前范围" />
    <div v-else-if="data" :key="tab" class="mc-body">
      <MemoryLibrary v-if="tab === '记忆'" :key="owner + ':' + project + ':' + selectionVersion" :data="data" :entries="all" :applicable="applicable"
        :lean="mode === 'lean'" :ignored="ignored.map(r=>r.id)" :project="projectName" :checkable="canCheck" :busy="busy"
        :selected="selected" :initial-filter="filter" @edit="edit" @save="save" @archive="target=$event;dialog='归档记忆'"
        @project="manage" @counts="dialog='如何计算'" @check="dialog='试一试'" @source="choose" />
      <template v-else-if="tab === '上下文'">
        <div class="mc-line mc-context-tools">
          <div class="mc-row mc-topics"><Bot :size="16" />
            <SingleSelect v-if="!channel && !temp" class="mc-topic" content-class="mc-picker-menu" :model-value="conv?.id" :options="topics" aria-label="选择话题" placeholder="选择话题" @update:model-value="choose($event)" />
            <strong v-else>{{ conv?.title || identity?.label }}</strong>
            <SingleSelect class="mc-topic" content-class="mc-picker-menu" v-if="records.length && (!temp || conv?.temporaryClosed)" :model-value="conv?.temporaryClosed ? conv.id : ''" :options="records" aria-label="回看临时记录" placeholder="回看临时记录" @update:model-value="choose($event)" />
          </div>
          <Button v-if="temp" variant="outline" size="sm" :disabled="locked" @click="conv?.temporaryClosed ? choose(conv.temporaryOrigin!) : context('exit')">返回原话题</Button>
          <Popover v-else-if="available" v-model:open="menu">
            <PopoverTrigger as-child><Button variant="outline" size="sm" :disabled="locked"><Gauge />下一轮 · {{ modes[mode] }} ﹀</Button></PopoverTrigger>
            <PopoverContent @close-auto-focus="event => { if (dialog) event.preventDefault() }" align="end" class="grid gap-1">
              <Button v-for="(label,key) in modes" :key="key" variant="ghost" class="justify-start" :disabled="key === mode || (!!ignored.length && key !== 'temporary')" @click="context(key)">{{ label }} · {{ key === 'auto' ? '按需选择' : key === 'lean' ? '仅常驻与必要历史' : '另开隔离话题' }}</Button>
              <small v-if="ignored.length">切换自动或精简前请移除忽略项。</small>
            </PopoverContent>
          </Popover>
        </div>
        <p v-if="channel" class="mc-note">频道仅展示获准的工程共享资料，不使用个人记忆。</p>
        <LoadingSkeleton v-else-if="!view && topicPending && topicInScope" variant="detail" label="正在读取话题" />
        <div v-else-if="!view" class="mc-empty mc-workspace">
          <p>{{ topics.length ? '请选择当前范围的话题。' : '当前范围暂无可选话题。' }}</p>
          <Button as-child variant="outline" size="sm"><RouterLink to="/bots">前往 Bot 工作区 <ArrowRight /></RouterLink></Button>
        </div>
        <div v-else class="mc-grid">
          <MemoryRound :view="view" :entries="all" :applicable="applicable || []" :blocked="locked" @show="library" @ignore="ignore" @denied="reload()" />
          <section v-if="conv?.temporaryClosed" class="mc-panel">
            <strong>临时记录 · 只读</strong><div v-for="r in view.rounds" :key="r.id" class="mc-note">{{ r.bot.prompt }}<p>{{ r.replyExcerpt }}</p></div>
          </section>
          <section v-else-if="!available" class="mc-panel"><strong>此话题已封闭或只读</strong>
            <Button v-if="sealed && !conv?.archived" size="sm" :disabled="locked" @click="context('fresh')">新建干净话题</Button>
          </section>
          <section v-else class="mc-panel">
            <div class="mc-line"><strong>下一轮</strong><b class="mc-good">{{ modes[mode] }}</b></div>
            <p class="mc-note">{{ temp ? '仅本话题内连续交谈。退出后记录保留，仅供回看。' : mode === 'lean' ? '保留常驻项、目标、决定和必要回执。切换首轮可能重建。' : '按当前工程和权限自动选择材料，优先续接可用会话。' }}</p>
            <dl>
              <dt>个人记忆</dt><dd>{{ temp || !options?.memoryEnabled ? '关闭' : mode === 'lean' ? '仅常驻' : '按需使用' }}</dd>
              <template v-if="!temp && options?.memoryEnabled"><dt>可参与选择</dt><dd>{{ stale ? '待核对' : '个人 ' + ((applicable?.length ?? 0) - ignored.length) + ' 条' }}</dd></template>
              <dt>工程资料</dt><dd>{{ temp ? '不自动使用' : mode === 'lean' ? '常驻事实，其他主动查询' : '按需使用' }}</dd>
              <dt>近期简报</dt><dd>{{ brief ? '新会话按需使用' : '不使用' }}</dd>
              <dt>生成候选</dt><dd>{{ writing ? '允许，需确认' : '关闭' }}</dd>
            </dl>
            <div v-if="temp" class="mc-scroll"><div v-for="r in view.rounds" :key="r.id" class="mc-note">{{ r.bot.prompt }}<p>{{ r.replyExcerpt }}</p></div></div>
            <div v-if="ignored.length" class="mc-note">
              将重建上下文，跳过自动历史恢复和近期简报，仍可手选有权资料。
              <div v-for="x in ignored" :key="x.id" class="mc-row">
                <span>{{ x.entry?.label || '原项已不适用' }}</span>
                <button v-if="x.stale && x.entry" class="mc-link" @click="target=x.entry;dialog='核对新版本'">核对新版本</button>
                <button :aria-label="'移除忽略 '+x.id" :disabled="locked" @click="remove(x.id)"><X :size="14" /></button>
              </div>
            </div>
            <div class="mc-line"><strong>当前草稿</strong>
              <Button v-if="canCheck" size="sm" variant="outline" @click="dialog='检查草稿'"><ScanSearch />检查草稿</Button>
            </div>
            <small v-for="r in refs.filter(r => r.kind !== 'ignore_memory')" :key="r.id">{{ composerReferenceLabel(r) }}</small>
            <small v-if="draft?.images?.length || draft?.reference">已附带 {{ draft.images?.length || 0 }} 张图片 {{ draft.reference ? '及本话题引用' : '' }}</small>
            <Textarea rows="4" aria-label="当前草稿" :model-value="draft?.text" :disabled="!draft || switching" @update:model-value="emit('draft',String($event))" />
            <div class="mc-line">
              <Button v-if="!temp" size="sm" variant="outline" :disabled="locked || !view.rounds.length" @click="dialog='整理交接'">整理交接</Button>
              <RouterLink class="mc-link" :to="{path:'/bots',query:{conversation:conv?.id}}">打开对话</RouterLink>
              <Button size="sm" :disabled="!canSend || locked || stale" @click="emit('send')">发送 <ArrowUp /></Button>
            </div>
          </section>
        </div>
      </template>
      <div v-else-if="options && data.budget" class="mc-grid mc-management">
        <section class="mc-panel mc-preferences">
          <div>
            <strong>{{ identity?.label }} · 个人记忆</strong>
            <small>适用于本助手在各工程的普通单聊。临时话题不读取个人记忆，也不生成候选。</small>
          </div>
          <div>
            <label v-for="action in actions" :key="action.key" class="mc-policy">
              <span><strong>{{ action.label }}</strong><small>{{ action.hint }}</small></span>
              <SwitchRoot class="mc-switch" :aria-label="action.label" :aria-disabled="busy || loading"
                :model-value="options[action.key] === true" @update:model-value="toggle(action.key, $event === true)">
                <SwitchThumb />
              </SwitchRoot>
            </label>
          </div>
          <div class="mc-line">
            <small>{{ options.memoryEnabled ? '允许读取' : '不读取已有记忆' }} · {{ options.memoryCandidatesEnabled ? '可生成待确认建议' : '不生成候选' }}</small>
            <Button size="sm" variant="outline" @click="tab='上下文'">查看话题状态 <ArrowRight /></Button>
          </div>
        </section>
        <section class="mc-panel">
          <div class="mc-line"><strong>个人记忆容量</strong><button class="mc-link" @click="dialog='如何计算'">如何计算</button></div>
          <div class="mc-line"><b>助手各工程</b>{{ data.occupied }} / 64 条</div>
          <progress :value="data.occupied" max="64" aria-label="占用名额" />
          <div class="mc-line"><b>当前工程常驻</b>{{ data.budget.residentLines }} / 200 行 · {{ data.budget.residentBytes.toLocaleString() }} / 24,576 字节</div>
          <progress :value="Math.max(data.budget.residentLines/200,data.budget.residentBytes/24576)" max="1" aria-label="常驻容量" />
          <small>含助手通用和本工程私用，不含共享资料。{{ data.budget.warning ? '已达到 80%，请整理常驻项。' : '' }}</small>
          <div class="mc-row">
            <Button size="sm" variant="outline" @click="library('','始终使用')">查看常驻项</Button>
            <Button size="sm" @click="library('','待确认')">处理待确认 · {{ pending }}</Button>
          </div>
          <hr /><strong>维护与检索</strong>
          <div class="mc-line">基础检索<span class="mc-good">本机可用</span></div>
          <Button size="sm" variant="outline" @click="manage()">工程资料、工作经验与检索治理</Button>
          <small>增强检索为可选能力，关联线索不会自动成为回答依据。</small>
          <hr /><strong>按需使用 AI</strong>
          <small>{{ !writing || !available ? '当前话题不允许提炼个人候选。' : !sources.length ? '还没有获准提炼的已发送输入。' : '运行前可核对来源，候选须确认才生效。' }}</small>
          <Button size="sm" variant="outline" :disabled="!writing || !available || !sources.length || locked || distilling" @click="dialog='核对提炼来源'">{{ distilling ? '正在提炼…' : '从对话提炼 · 调用模型' }}</Button>
          <p v-if="distillMessage" role="status">{{ distillMessage }}</p>
          <BotMemoryTidyDrawer v-if="options.memoryEnabled" scope="personal" :owner-id="owner" :projects="catalog.projects" @applied="reload()" />
        </section>
      </div>
      <p v-else class="mc-note">频道仅可查看当前工程共享资料。</p>
    </div>
    <div v-if="feedback" class="mc-note mc-row mc-notice" role="status">
      {{ feedback }}
      <Button v-if="error" variant="outline" size="sm" @click="reload(true)">重新读取</Button>
      <Button v-if="notice === '已归档'" variant="outline" size="sm" :disabled="busy" @click="save({action:'undoMemory'})">撤销</Button>
    </div>
    <Dialog :open="!!dialog" @update:open="value => { if (!value) dialog='' }">
      <DialogContent class="mc-dialog" :class="dialog === '工程资料与治理' ? 'sm:max-w-4xl' : 'sm:max-w-xl'">
        <DialogTitle>{{ dialog }}</DialogTitle>
        <DialogDescription class="sr-only">核对当前助手、工程和话题的记忆与上下文</DialogDescription>
        <p v-if="notice && !saved" role="alert">{{ notice }}</p>
        <MemoryCheck v-if="['检查草稿','试一试'].includes(dialog) && canCheck && conv && options && data"
          :id="conv.id" :scope="scope" :version="conv.version" :revision="options.revision" :fact-revision="data.factRevision"
          :draft="draft?.text || ''" :references="refs" :entries="all" :locked="locked" @view="library" @ignore="ignore" @refresh="reload()" />
        <template v-else-if="editingMemory && form && retryable">
          <p role="alert">{{ error || '正在重新核对当前范围…' }} 草稿已暂存，读取成功后可核对。</p>
          <Button :disabled="loading || busy" @click="reload()">重新读取</Button>
          <Button variant="outline" @click="form=undefined;dialog=''">放弃草稿</Button>
        </template>
        <BotMemoryEditor v-else-if="form && options && editingMemory" v-model="form" center
          :options="options" :projects="selectedProjects" :busy="busy" @save="submit" @cancel="dialog=''" />
        <template v-else-if="dialog === '关闭个人记忆读取？'">
          <p>该助手各工程已受影响的旧单聊会封闭，重新开启也不会解封。已有记忆保留，个人候选、共享事实、手选历史和近期简报独立生效。</p>
          <Button :disabled="busy" @click="save({action:'memoryEnabled',enabled:false}).then(ok=>{if(ok)dialog=''})">确认关闭读取</Button>
        </template>
        <template v-else-if="dialog === '归档记忆' && target">
          <p>{{ target.label }} 将退出后续召回，释放名额。</p>
          <Button :disabled="busy" @click="save({action:'archiveMemory',id:target.row.id}).then(ok=>{if(ok)dialog=''})">确认归档</Button>
        </template>
        <template v-else-if="dialog === '核对新版本' && target">
          <strong>版本 {{ target.row.revision }} · {{ target.label }}</strong><p>{{ target.row.text }}</p>
          <Button @click="ignore(target,true)">重新选择忽略</Button>
        </template>
        <template v-else-if="dialog === '如何计算'">
          <p>当前助手各有权工程已保存 {{ data?.saved }} 条，含归档和过期记录。有效 {{ data?.effective }} 条，排除停用、过期、未生效、替代和待复核项。当前适用还要核对工程、模式和读取设置。</p>
          <p>未归档的已保存条目占名额，待复核仍占用，候选不占。正文限 500 字、4 行。改为相关时使用只释放常驻容量，动态专题另限每轮 8 条、12 KiB。</p>
        </template>
        <template v-else-if="dialog === '新建临时话题'">
          <p>原草稿和附件留在原话题。新话题从空白开始，不读个人记忆，不自动带入工程资料，不提炼、不检索、不交接。退出后仍保留记录，不承诺宿主无痕，不隔离有权写入的文件。</p>
          <Button @click="context('temporary',true)">确认新建临时话题</Button>
        </template>
        <template v-else-if="dialog === '放弃临时草稿？'">
          <p>只放弃当前临时草稿和附件，已发送记录保留。</p>
          <Button variant="destructive" @click="context('exit',true)">放弃草稿并返回</Button>
        </template>
        <template v-else-if="dialog === '整理交接'">
          <Button @click="handoff(true)">仅预填事实</Button><Button variant="outline" @click="handoff(false)">AI 摘要 · 调用模型</Button>
        </template>
        <template v-else-if="dialog === '核对提炼来源'">
          <strong>{{ identity?.label }} · 当前话题 #{{ conv?.id.slice(0, 8) }} · 仅使用服务端再次核准的输入</strong>
          <p v-for="s in sources" :key="s.r.id">第 {{ s.n }} 轮 · {{ s.r.bot.prompt }}</p>
          <Button :disabled="!available || !sources.length || !writing || locked || distilling" @click="model">提炼候选 · 调用模型</Button>
        </template>
        <BotKnowledge v-else-if="dialog === '工程资料与治理'" :projects="selectedProjects" :read-only="channel"
          :bots="identity ? [{id:owner,name:identity.label}] : []"
          :proposal-target="target?.status === '待确认' ? { projectId:project, factId:target.row.id } : undefined"
          @refresh-overview="reload()" />
        <Button v-if="!editingMemory" variant="outline" @click="dialog=''">{{ dialog === '放弃临时草稿？' ? '继续编辑' : '取消' }}</Button>
      </DialogContent>
    </Dialog>
  </div>
</template>

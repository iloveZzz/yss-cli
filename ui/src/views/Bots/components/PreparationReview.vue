<script setup lang="ts">
import { computed, reactive, useId, nextTick } from 'vue'
import PreparationGuide from './PreparationGuide.vue'
import { Checkbox } from '@/components/ui/checkbox'
import { Check, FolderOpen, Hammer, LaptopMinimal, BookOpen, ChevronDown, GitCommitHorizontal, Map as MapIcon, Search } from '@lucide/vue'
import { Spinner } from '@/components/ui/spinner'
import { Input } from '@/components/ui/input'
import type { ProjectPreparation } from '@/services/workbench-bots'
import PreparationRole from './PreparationRole.vue'
import { homeRoles, roleLabel } from './preparation-project'

const { plan, channel, processing, busy } = defineProps<{ plan: ProjectPreparation; channel: boolean; processing: boolean;busy:boolean }>()
const emit = defineEmits<{update:[plan:ProjectPreparation]}>()
function update(role:string,checked:boolean){
  const input={...plan.input,targets:plan.input.targets.map(t=>t.role===role?{...t,commit:checked}:t)}
  emit('update',{...plan,input})
}
function verify(mode?:'build'|'start'){
  emit('update',{...plan,input:{...plan.input,verify:mode}})
}
const guide=computed(()=>plan.input.targets.map(t=>({role:t.role,root:t.root,
  mode:t.kind!=='new'?t.kind:t.role==='backend'?plan.input.backend||'resources':t.role==='frontend'&&plan.input.frontendVue?'vue':'resources'})))
const creatingApps=computed(()=>plan.entries.some(e=>e.operation.startsWith('scaffold')))
const preview=computed(()=>plan.status==='preview')
const uid=useId()
const expanded=reactive<Record<string,boolean>>({})
const allOpen=computed(()=>plan.entries.every(e=>expanded[e.role]))
function toggleAll(){
  const next=!allOpen.value
  for(const item of plan.entries)expanded[item.role]=next
}
function inspect(role:string){
  expanded[role]=true
  void nextTick(()=>{
    const el=document.getElementById(uid+role)
    el?.scrollIntoView({block:'nearest'})
    el?.focus({preventScroll:true})
  })
}
const filesOpen = reactive<Record<string, boolean>>({})
const stages = { scaffold: '生成应用', skills: '安装技能', git: '核验 Git', resources: '安装资源', ready: '已就绪' }
const operations = {
  init: '安装 YSS 工程资源', attach: '接入 YSS 工程资源', reuse: '沿用已有工程', git: '仅初始化 Git',
  scaffoldDdd7: '七模块 DDD · ACL 空骨架', scaffoldDdd: '六模块 DDD', scaffoldMvc: '生成 MVC 应用', scaffoldFrontend: '生成 Vue 3 应用',
}
const omitted = computed(() => channel
  ? homeRoles.filter(role => !plan.entries.some(entry => entry.role === role)) : [])
const filters = reactive<Record<string, string>>({})
const entries = computed(() => plan.entries.map(entry => {
  const target = plan.input.targets.find(t => t.role === entry.role)
  const query = filters[entry.role]?.trim().toLowerCase()
  const matches = filesOpen[entry.role] && entry.files
    ? query ? entry.files.filter(path => path.toLowerCase().includes(query)) : entry.files : []
  return { ...entry, target, matches, folder: entry.rootPath.split(/[\\/]/).filter(Boolean).at(-1) }
}))
const completed = computed(() => entries.value.filter(e => e.done).length)
const activeRole = computed(() => entries.value.find(e => !e.done)?.role)
const pendingCommit = computed(() => entries.value.some(e => e.target?.commit && !e.commitSha))
const localFiles = computed(() => entries.value.some(e => e.target?.kind === 'new' && !e.target.commit))
</script>

<template>
  <div :class="{'with-guide':channel}"><div class="review">
    <div class="overview" role="status">
      <strong>{{ plan.input.name }}</strong>
      <button v-if="channel" class="disclose" type="button" @click="toggleAll">{{allOpen?'收起全部':'展开全部'}}<ChevronDown :size="14"/></button>
      <span v-if="plan.status === 'preview'">{{ entries.length }} 个工程待确认</span>
      <span v-else-if="plan.status === 'blocked'">准备受阻</span>
      <span v-else-if="processing && completed === entries.length">{{ pendingCommit ? '处理登记与本地提交' : '核对工程登记' }}</span>
      <span v-else>工程就绪 {{ completed }} / {{ entries.length }}</span>
    </div>
    <progress v-if="processing" class="meter" :max="entries.length+1" :value="completed" aria-label="工程准备进度"/>
    <section v-for="entry in entries" :key="entry.role" class="entry">
      <button v-if="channel" :id="uid+entry.role" class="entry-toggle" type="button" :aria-expanded="!!expanded[entry.role]" @click="expanded[entry.role]=!expanded[entry.role]">
        <PreparationRole :role="entry.role" channel/><ChevronDown :size="14"/>
      </button>
      <PreparationRole v-else :role="entry.role" />
      <div class="entry-content">
        <div class="description">
          <strong v-if="channel">{{ entry.folder }}</strong>
          <component :is="channel?'span':'strong'">{{ operations[entry.operation] }}</component>
          <span v-if="entry.count">{{ entry.count.toLocaleString() }} 个文件</span>
          <span v-if="entry.done && entry.target?.commit && !entry.commitSha" class="stage">待提交</span>
          <span v-else-if="entry.done" class="stage ready"><Check :size="14" />已就绪</span>
          <span v-else-if="processing && entry.stage && activeRole === entry.role" class="stage"><Spinner />{{ stages[entry.stage] }}</span>
          <span v-else-if="channel" class="map-key">地图标识 {{ entry.entryId }}</span>
        </div>
        <div class="location"><FolderOpen :size="14" aria-hidden="true"/><span>{{entry.rootPath}}</span></div>
        <div v-if="!channel||expanded[entry.role]" class="path">
          <p v-if="entry.role==='frontend' && entry.operation==='scaffoldFrontend'">Vue 3 · pnpm-lock.yaml · 页面入口与基础组件，接口待接入</p>
          <p v-if="entry.target?.kind==='reuse'">保留现有工程与 Git 历史。{{entry.target.installSkills?'核对缺少的技能。':'不另装技能。'}}</p>
          <p v-if="entry.role==='backend' && entry.operation.startsWith('scaffold')">{{ [plan.input.groupId,plan.input.basePackage,plan.input.projectVersion,plan.input.recipeId].filter(Boolean).join(' · ') }}</p>
          <p v-if="entry.role==='spec' && entry.target?.kind==='new'">README.md · yss-project.yaml · CONTEXT.md · wiki/index.md · wiki/scope.md</p>
        </div>
        <div v-if="entry.current || entry.initial" class="description">当前 {{ entry.current || '待核实' }}<span v-if="entry.initial">初始记录 {{ entry.initial.toUpperCase() }}</span></div>
        <div v-for="addition in entry.additions" :key="addition" class="description">{{ addition }}</div>
        <div v-if="entry.validation" class="description"><Hammer :size="14" />{{entry.validation.message}} · {{ new Date(entry.validation.checkedAt).toLocaleTimeString() }} · {{ entry.validation.digest.slice(0,10) }}</div>
        <div class="description facts">
          <span v-if="entry.originalHead">原 HEAD <code>{{ entry.originalHead }}</code></span>
          <span v-if="entry.operation.startsWith('scaffold')">{{ entry.installSkills ? '安装对应技能' : '不安装技能' }}
            <template v-if="entry.skillCount !== undefined"> · {{ entry.skillCount.toLocaleString() }} 个文件</template>
          </span>
          <span v-if="entry.commitSha" :title="entry.commitSha"><GitCommitHorizontal :size="14" />已在本地提交 <code>{{ entry.commitSha.slice(0, 10) }}</code></span>
          <label v-else-if="channel && preview && entry.target?.kind==='new' && !entry.done" class="check"><Checkbox :model-value="!!entry.target.commit" :disabled="busy" @update:model-value="update(entry.role,$event===true)" />本地提交生成文件</label>
          <span v-else-if="entry.target?.commit"><GitCommitHorizontal :size="14" />本地提交生成文件</span>
          <span v-else-if="entry.target?.kind === 'new'">{{ entry.uncommitted ? '生成文件尚未提交' : '不提交生成文件' }}</span>
          <button v-if="entry.files?.length" type="button" class="disclose" :aria-expanded="!!filesOpen[entry.role]"
            :aria-label="roleLabel[entry.role] + '文件清单'" @click="filesOpen[entry.role] = !filesOpen[entry.role]">
            {{ filesOpen[entry.role] ? '收起清单' : '查看文件清单' }}<ChevronDown :size="14" />
          </button>
        </div>
        <div v-if="filesOpen[entry.role] && entry.files?.length" class="files">
          <div class="lookup">
            <Search :size="14" />
            <Input v-model="filters[entry.role]" :aria-label="'筛选' + roleLabel[entry.role] + '文件'" type="search" placeholder="按文件名或路径筛选" />
            <span>{{ entry.matches.length }} / {{ entry.files.length }}</span>
          </div>
          <div class="file-list" tabindex="0" role="region" :aria-label="roleLabel[entry.role] + '文件路径'">
            <p v-for="file in entry.matches" :key="file">{{ file }}</p>
            <p v-if="!entry.matches.length">没有匹配的文件</p>
          </div>
        </div>
      </div>
    </section>
    <div class="notes">
      <p v-if="channel && plan.input.targets[0]?.kind==='new'" class="map"><BookOpen :size="15"/>产品资料 <span>{{[plan.input.businessDomain,plan.input.teamSize,plan.input.productScope].filter(Boolean).join(' · ')||'身份、词汇、Wiki 与规格入口'}}</span></p>
      <p v-if="plan.mapFile" class="map"><MapIcon :size="15" />{{ plan.createMap ? '新建' : '复用' }} Home 地图 {{ plan.mapFile }}
        <span v-if="plan.directories?.length">在 Spec 补建 {{ plan.directories.join('、') }}</span>
      </p>
      <p v-if="plan.localState" class="map"><LaptopMinimal :size="15" />本机绑定 <span>{{plan.localState==='verified'?'已核实':'仅在 Git 忽略且未跟踪时写入'}} · .yss/home-local.json</span></p>
      <p v-if="channel && plan.input.layout === 'product'" class="map">
        <BookOpen :size="15" />频道权限
        <span>可跨仓读取已授权的 Home 工程。写入限各自分配的工程，测试助手仅可申请写入 Spec 的 docs/test/。</span>
      </p>
      <div v-if="channel && creatingApps && preview" class="verify">
        <label class="check"><Checkbox :disabled="busy" :model-value="!!plan.input.verify" @update:model-value="verify($event===true?'build':undefined)"/>离线构建新建应用</label>
        <label v-if="plan.input.verify" class="check"><Checkbox :disabled="busy" :model-value="plan.input.verify==='start'" @update:model-value="verify($event===true?'start':'build')"/>启动自检后停止</label>
        <span>仅使用本机依赖，在临时副本验证</span>
      </div>
      <p v-else-if="creatingApps && plan.input.verify && processing" class="map"><Hammer :size="15" />{{plan.input.verify==='start'?'离线构建与启动自检':'离线构建'}} · 仅处理本次新建的应用</p>
      <p v-else-if="creatingApps && !plan.input.verify">未选择构建或启动验证。</p>
      <p v-if="omitted.length">{{ omitted.map(role => roleLabel[role]).join('、') }}未分配工程，成员只读。</p>
      <p v-if="plan.status === 'preview' && plan.input.targets.some(t => t.kind !== 'reuse')">
        缺少 Git 基线时将建立首次空提交。<template v-if="localFiles">未提交的生成文件仅在当前工作区可用，隔离任务暂时无法使用。</template>
      </p>
      <p v-if="plan.status === 'preview'">
        {{ plan.proposal ? '确认后准备工程并恢复提案配置。创建前需重新核对技能与权限。' : '保存为提案只记录工程和创建配置，不写入工程目录。' }}
      </p>
      <p v-if="plan.status === 'confirmSkills'" role="status">应用已生成，请核对最新技能变更并确认安装。</p>
      <p v-if="processing" role="status">正在处理本机操作。关闭后可从同一场景继续。</p>
      <p v-if="plan.recovery?.transactionId">将回滚 {{ roleLabel[plan.recovery.role] }} 未完成事务
        {{ plan.recovery.transactionId }} 的 {{ plan.recovery.operations }} 项操作。遇到冲突会保留现场并停止。
      </p>
    </div>
  </div>
    <PreparationGuide v-if="channel" :title="plan.input.name" :items="guide" :scope="plan.input.productScope" review :expanded="expanded" @inspect="inspect"/>
  </div>
</template>

<style scoped>
.review { container-type: inline-size; min-width:0; padding:0 var(--prep-inset); }
.location{display:flex;align-items:flex-start;gap:6px;color:var(--brand-color-text-secondary)}
.location svg{margin-top:2px;flex:none}
.location span,.description strong,.map span,.path{overflow-wrap:anywhere;min-width:0}
.path:empty{display:none}
.entry-toggle{display:flex;align-items:center;justify-content:space-between;gap:4px;cursor:pointer;text-align:left}
.entry-toggle[aria-expanded=true] svg{transform:rotate(180deg)}
.entry-toggle:focus-visible{outline:2px solid var(--yss-color-primary-control)}
.meter{width:100%;height:6px;accent-color:var(--yss-color-primary-control);}
.overview{gap:10px;flex-wrap:wrap;}
.verify,.check{display:flex;align-items:center;gap:6px;color:var(--brand-color-text);}
.verify{gap:10px 16px;flex-wrap:wrap;padding-block:10px;border-block:1px solid var(--yss-colors-border);margin:4px 0;}
.verify span{color:var(--brand-color-text-secondary);}
.check {cursor:pointer;min-height:24px;}
.map svg {flex:none;color:var(--yss-color-primary-control);}
.overview, .description, .facts span, .disclose, .map, .stage, .lookup { display: flex; align-items: center; gap: 5px; }
.overview { justify-content: space-between; padding: 10px 0; font-variant-numeric: tabular-nums; }
.overview strong { font-size: 14px; font-weight: 600; }
.overview > span { flex: none; color: var(--brand-color-text-secondary); }
.entry { display: grid; grid-template-columns: 116px minmax(0,1fr); align-items: start; gap: 12px; padding: 14px 0; border-top: 1px solid var(--yss-colors-border); }
.entry-content { display: grid; gap: 6px; min-width: 0; grid-template-columns: minmax(0, 1fr); }
.description, .map { gap: 5px 10px; flex-wrap: wrap; }
.description strong { font-weight: 550; font-size: 13px; color: var(--brand-color-text); }
.description, .path, .notes { color: var(--brand-color-text-secondary); }
.stage, .map-key, .disclose { margin-left: auto; }
.stage, .disclose { color: var(--yss-color-primary-control-hover); }
.ready { color: #08765c; }
.disclose { padding: 2px 0; min-height: 24px; }
.disclose:hover { text-decoration: underline; text-underline-offset: 3px; }
.disclose[aria-expanded="true"] svg { transform: rotate(180deg); }
.files { padding: 8px; border-radius: 8px; background-color: var(--brand-color-bg-layout); }
.lookup { margin-bottom: 6px; }
.lookup > :not(input) { flex: none; }
.file-list { max-height: min(180px, 27dvh); overflow: auto; }
.file-list p { padding-block: 3px; }
.notes:not(:empty) { border-top: 1px solid var(--yss-colors-border); padding-block: 14px; display: grid; gap: 9px; }
.map { color: var(--brand-color-text); }
.map span { color: var(--brand-color-text-secondary); }
@container (max-width: 582px) {
  .entry { grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .disclose { margin-left: 0; }
}
@media (pointer: coarse), (max-width: 580px) {
  .disclose { min-height: 38px; }
}
</style>

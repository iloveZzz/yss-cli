<script setup lang="ts">
import './project-preparation.css'
import PreparationRole from './PreparationRole.vue'
import { computed, onBeforeUnmount, reactive, ref, shallowRef, useId, watch } from 'vue'
import { FolderOpen, Folders } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { apiRequest, dshWorkbenchView, errorFeedback } from '@/services/workbench'
import { chooseDesktopProjectDirectory } from '@/services/desktop-window'
import type { BotProject } from '@/services/workbench-bots'
import { homeRoles as roles, parentPath, projectPath, vFolderEnd } from './preparation-project'

const props = defineProps<{channelId:string; conversationId:string; projects?: BotProject[]}>()
const emit = defineEmits<{applied:[conversationId:string]}>()
type Role = typeof roles[number]
type Target = { root:string; kind:'new'|'reuse'; entryId:string; installOnReuse:boolean; installSkills?:boolean
  fillMode?:'shared'|'separate'|'manual' }
type Request = {name:string; targets: Record<Role,Target>; backend:string; frontendVue:boolean; groupId:string; basePackage:string}
type Progress = {
  id:string;revision:number;status:string;input:Request;newTopic:boolean;createMap:boolean;mapFile:string
  members:{name:string;role:Role}[];readOnly:boolean;directories:string[]
  entries:{role:Role;rootPath:string;operation:string;count:number;jobId?:string;done?:boolean
    skillCount?:number;originalHead?:string;originalCount?:number;projectId?:string}[]
  transfersMatter:boolean;hasMatters:boolean
  recovery?:{role:Role;transactionId?:string;operations?:number}
  error?:string;resultConversationId?:string
}
const labels={spec:'Spec / Home',backend:'Java 后端',frontend:'Vue 前端'}
const locationLabels={shared:'跟随父目录',separate:'单独选位置',manual:'手填路径',reuse:'已有仓库'}
const actions:Record<string,string>={init:'初始化',reuse:'沿用已有工程',attach:'接入现有 Git',scaffoldMvc:'生成 MVC',scaffoldDdd:'生成 DDD',scaffoldFrontend:'生成 Vue'}
const empty=(entryId:string):Target=>({entryId,kind:'new',root:'',installOnReuse:false,installSkills:true})
const initial=():Request=>({name:'',targets:{spec:empty('spec'),backend:empty('backend'),frontend:empty('frontend')},
  backend:'none',frontendVue:false,groupId:'',basePackage:''})
const options=reactive<Request>(initial())
const listId=useId()
const canPick=computed(()=>!!chooseDesktopProjectDirectory&&!dshWorkbenchView.value)
const parent=ref('')
const parents=ref<string[]>([])
const pickFor=ref<Role|'parent'>()
const manual=reactive<Partial<Record<Role,string>>>({})
const individualParents=reactive<Partial<Record<Role,string>>>({})
const recentParents=computed(()=>[...new Set([...parents.value, ...(props.projects ?? [])
  .map(p=>parentPath(p.rootPath)).filter(Boolean)])])
function clearLocation(role:Role) {
  delete manual[role]
  delete individualParents[role]
}
function resetForm() {
  Object.assign(options,initial())
  parent.value=''
  parents.value=[]
  roles.forEach(clearLocation)
}
function setRoot(role:Role,value:string|number) {
  if (options.targets[role].kind==='reuse') options.targets[role].root=String(value)
  else manual[role]=String(value)
}
function derived(base:string,role:Role,name=options.name) {
  return name.trim() ? projectPath(base,name.trim()+'-'+role) : ''
}
function fillMode(role:Role):Target['fillMode'] {
  if(options.targets[role].kind==='reuse') return
  return manual[role]!==undefined ? 'manual' : individualParents[role] ? 'separate' : 'shared'
}
function chooseLocation(path:string, key=pickFor.value) {
  if(!key) return
  error.value=''
  if (key==='parent') parent.value=path
  else if (options.targets[key].kind==='reuse') options.targets[key].root=path
  else {
    clearLocation(key)
    individualParents[key]=path
  }
  pickFor.value=undefined
}
const open=ref(false)
const busy=ref(false)
const error=ref('')
const plan=shallowRef<Progress>()
const backend=computed(()=>options.targets.backend.kind==='new' && options.backend!=='none')
const fresh=computed(()=>roles.some(r=>options.targets[r].kind==='new'))
function root(role:Role) {
  const entry=options.targets[role]
  if(entry.kind==='reuse') return entry.root
  return manual[role] ?? derived(individualParents[role] ?? parent.value,role)
}
let generation=0
function hide() { ++generation;pickFor.value=undefined;open.value=false;plan.value=undefined;error.value='';busy.value=false }
watch(()=>[props.channelId,props.conversationId],()=>{
  hide()
  resetForm()
})
onBeforeUnmount(hide)
async function pick(role?:Role) {
  if (busy.value) return
  if (!chooseDesktopProjectDirectory || !canPick.value) {
    pickFor.value=role ?? 'parent'
    return
  }
  const current=++generation
  busy.value=true
  try {
    const base=role && (options.targets[role].kind==='reuse' ? root(role) :
      manual[role]!==undefined ? parentPath(root(role)) : individualParents[role])
    const path=await chooseDesktopProjectDirectory(base || parent.value.trim() || undefined)
    if(current!==generation||!path) return
    chooseLocation(path,role ?? 'parent')
  } catch {
    if(current===generation) error.value='无法打开文件夹选择窗口，请手动输入绝对路径。'
  } finally {
    if(current===generation) busy.value=false
  }
}
async function run(operation:'latest'|'preview'|'advance'|'previewRecovery') {
  if(busy.value) return
  const current=++generation
  busy.value=true
  error.value=''
  try {
    const ids={channelId:props.channelId,conversationId:props.conversationId}
    if (operation==='latest') {
      const locations=await apiRequest<{parents:string[]}>('/api/home/channel/locations',{body:ids})
        .catch(()=>null)
      if(current!==generation) return
      parents.value=locations?.parents ?? []
      if (!parent.value) parent.value=recentParents.value[0] ?? ''
    }
    do {
      const body=operation==='advance'||operation==='previewRecovery'
        ?{action:operation,id:plan.value!.id,revision:plan.value!.revision,...(operation==='advance'?{confirm:true}:{})}
        :operation==='latest'?{action:operation,...ids}:{action:operation,input:{...options,...ids,
          targets:Object.fromEntries(roles.map(role=>[role,{...options.targets[role],root:root(role),fillMode:fillMode(role)}]))}}
      const next=await apiRequest<Progress|null>('/api/home/channel',{body})
      if(current!==generation) return
      if(!next) return
      plan.value=next
      if(next.status==='completed' && next.resultConversationId){
        hide()
        resetForm()
        emit('applied',next.resultConversationId)
        return
      }
      if(operation!=='advance'||!['running','recovering'].includes(next.status)) break
      await new Promise(resolve=>setTimeout(resolve,600))
    } while(current===generation)
  } catch(cause){ if(current===generation) error.value=errorFeedback(cause).message }
  finally { if(current===generation) busy.value=false }
}
function edit() {
  if(plan.value) {
    const next=structuredClone(plan.value.input)
    const shared=plan.value.entries.find(e=>!e.done && next.targets[e.role].kind==='new' &&
      next.targets[e.role].fillMode==='shared')
    if(shared) parent.value=parentPath(next.targets[shared.role].root)
    for(const e of plan.value.entries) {
      const entry=next.targets[e.role]
      if(e.done) entry.kind='reuse'
      const mode=entry.fillMode
      delete entry.fillMode
      clearLocation(e.role)
      if(entry.kind==='new') {
        const base=mode==='separate' ? parentPath(entry.root) : parent.value
        // Older previews have no origin metadata. Preserve their exact targets.
        if(!mode || mode==='manual' || derived(base,e.role,next.name)!==entry.root) manual[e.role]=entry.root
        else if(mode==='separate') individualParents[e.role]=base
        entry.root=options.targets[e.role].root
      }
    }
    Object.assign(options,next)
  }
  plan.value=undefined
  error.value=''
}
function show() {
  if (open.value) return
  open.value = true
  void run('latest')
}
defineExpose({ show })
</script>

<template>
  <Dialog :open="open" @update:open="v=>{if(!v) hide()}">
    <DialogContent class="prepare-dialog is-channel" :layer-z-index="180">
      <DialogHeader class="prepare-header">
        <DialogTitle class="prepare-title"><Folders :size="20" />产品 Home 与三仓接入</DialogTitle>
        <DialogDescription class="prepare-subtitle">由 Spec 兼任 Home，按已保存的频道成员分工。只操作本机目录，不创建远程仓库或推送。</DialogDescription>
      </DialogHeader>
      <div class="prepare-body home-body">
        <fieldset v-if="!plan" :disabled="busy" class="grid min-w-0 gap-2" @input="error=''">
          <datalist :id="listId">
            <option v-for="p in projects" :key="p.id" :value="p.rootPath">{{p.name}}</option>
          </datalist>
          <div class="location-grid">
            <label class="min-w-0">产品名<Input v-model="options.name" placeholder="例如 staff" /></label>
            <div v-if="fresh" class="flex items-end gap-1">
              <label class="min-w-0 grow">现有父目录<Input v-model="parent" v-folder-end :title="parent" placeholder="选择或输入父目录" /></label>
              <Button type="button" variant="outline" size="sm" aria-label="选择父目录" @click="pick()"><FolderOpen />选择</Button>
            </div>
          </div>
          <small v-if="fresh">选择新仓存放位置后自动拼接仓名。手填路径和复用仓不随产品名或父目录改变。</small>
          <section v-for="role in roles" :key="role">
            <div class="flex flex-wrap items-center gap-2">
              <PreparationRole :role="role" channel />
              <select v-model="options.targets[role].kind" :aria-label="labels[role]+' 来源'">
                <option value="new">新建本地仓</option><option value="reuse">复用已有 Git 仓</option>
              </select>
              <label v-if="options.targets[role].kind==='reuse'" class="inline-flex items-center gap-1">
                <Checkbox v-model="options.targets[role].installOnReuse" :disabled="busy" />若未安装，接入 YSS 工程资源
              </label>
              <select v-if="role==='backend' && options.targets.backend.kind==='new'" v-model="options.backend" aria-label="后端骨架">
                <option value="none">安装后端资源</option><option value="ddd">DDD 脚手架</option><option value="mvc">MVC 脚手架</option>
              </select>
              <label v-if="role==='frontend' && options.targets.frontend.kind==='new'" class="inline-flex items-center gap-1">
                <Checkbox v-model="options.frontendVue" :disabled="busy" />生成 Vue 脚手架
              </label>
              <label v-if="(role==='backend' && backend) || (role==='frontend' && options.targets.frontend.kind==='new' && options.frontendVue)"
                class="inline-flex items-center gap-1">
                <Checkbox :model-value="options.targets[role].installSkills!==false" :disabled="busy"
                  @update:model-value="options.targets[role].installSkills = $event === true" />安装对应技能
              </label>
            </div>
            <div class="targets">
              <div class="flex min-w-0 items-end gap-1">
                <div class="min-w-0 grow">
                  <div class="mb-1 flex flex-wrap items-center gap-x-2">
                    <label :for="listId+role">目标目录 · {{locationLabels[fillMode(role) ?? 'reuse']}}</label>
                    <button v-if="options.targets[role].kind==='new' && (manual[role]!==undefined || individualParents[role])"
                      type="button" class="text-primary hover:underline" :aria-label="labels[role]+'恢复自动填充'" @click="clearLocation(role)">恢复自动填充</button>
                  </div>
                  <Input :id="listId+role" v-folder-end :aria-label="labels[role]+'目标目录'" :model-value="root(role)" :title="root(role)"
                    :list="options.targets[role].kind==='reuse'?listId:undefined"
                    :placeholder="options.targets[role].kind==='reuse'?'选择已有仓或输入路径':'根据产品名和父目录自动填充'"
                    @update:model-value="setRoot(role,$event)" />
                </div>
                <Button type="button" variant="outline" size="sm" :aria-label="'选择'+labels[role]+'目录'"
                  :title="options.targets[role].kind==='reuse'?'选择已有 Git 仓库':'选择存放位置，保留自动生成的仓名'" @click="pick(role)">
                  <FolderOpen />{{ options.targets[role].kind==='reuse'?'选仓库':'选位置' }}
                </Button>
              </div>
              <label>地图标识<Input v-model="options.targets[role].entryId" /></label>
            </div>
            <div v-if="role==='backend' && backend" class="grid gap-2 sm:grid-cols-2">
              <label>Group ID<Input v-model="options.groupId" placeholder="com.example" /></label>
              <label>基础包名<Input v-model="options.basePackage" placeholder="com.example.staff" /></label>
            </div>
          </section>
        </fieldset>
        <template v-else>
          <section v-for="entry in plan.entries" :key="entry.role">
            <div class="flex flex-wrap items-center gap-2"><PreparationRole :role="entry.role" channel />
              <span>{{actions[entry.operation]}} {{entry.count?entry.count+' 个文件':''}}</span>
              <span class="ml-auto text-primary">{{entry.done?'已就绪':entry.jobId?plan.status==='blocked'?'受阻':'执行中':'待执行'}}</span>
            </div>
            <span class="break-all">{{entry.rootPath}}</span>
            <small v-if="entry.skillCount !== undefined">安装对应技能 · {{ entry.skillCount }} 个文件</small>
            <small v-if="entry.originalHead">{{entry.projectId?'已登记':'将登记'}} · HEAD {{entry.originalHead}} · 根目录已有 {{entry.originalCount}} 项</small>
            <small>{{plan.input.targets[entry.role].entryId}} · {{plan.members.filter(m=>m.role===entry.role).map(m=>m.name).join('、')}}</small>
          </section>
          <p>{{plan.createMap?'新建':'复用'}} {{plan.mapFile}}，登记工程并更新频道分工。测试仅使用事项授权的工程。</p>
          <p v-if="plan.directories?.length">将在 Spec 仓补建目录 {{plan.directories.join('、')}}。</p>
          <p v-if="plan.readOnly">此频道仍保留只读访问，接入工程不会自动开放写入。</p>
          <p v-if="plan.entries.every(e=>e.done)" role="status">三仓准备完成，正在核验 Home 地图与频道绑定。</p>
          <p v-if="plan.newTopic">将保留当前话题为历史，并在新话题中绑定产品 Home。</p>
          <p v-if="plan.transfersMatter">未派工的 Home 事项将随新话题保留原目标和主持人。继续前需重新核对 Home 成员、接收范围和授权。</p>
          <p v-else-if="plan.hasMatters">原事项保留当前授权。使用新工程前请在事项内核对并采用新的 Home 范围。</p>
          <p v-if="plan.entries.some(e=>plan?.input.targets[e.role].kind==='new')">新建目录将初始化 Git 并建立首次空提交，生成文件不入库。</p>
          <p v-if="plan.status==='confirmSkills'" role="status">应用已生成，请核对实际技能变更并确认安装。</p>
          <p v-if="busy" role="status">按顺序处理本机操作。关闭后可重新打开继续。</p>
          <p v-if="plan.recovery?.transactionId">将由 CLI 回滚 {{labels[plan.recovery.role]}} 未完成事务
            {{plan.recovery.transactionId}} 的 {{plan.recovery.operations}} 项操作。发生文件冲突时会停止并保留现场。</p>
        </template>
      </div>
      <p v-if="error || plan?.error" role="alert" class="prepare-error">{{ error || plan?.error }}</p>
      <DialogFooter class="prepare-actions">
        <Button v-if="!plan" type="button" variant="outline" @click="hide">取消</Button>
        <Button v-if="plan && !['recovering', 'confirmSkills', 'running'].includes(plan.status)" type="button" variant="outline" :disabled="busy" @click="edit">调整配置</Button>
        <Button v-if="!plan" type="button" :disabled="busy||!options.name.trim()||!roles.every(r=>root(r))" @click="run('preview')">预览三仓</Button>
        <Button v-else-if="plan.recovery" type="button" :disabled="busy" @click="run(plan.status==='blocked'?'previewRecovery':'advance')">
          {{plan.status==='blocked'?'预览事务恢复':plan.status==='recovering'?'继续核对恢复结果':'确认回滚未完成事务'}}
        </Button>
        <Button v-else-if="plan.status!=='blocked'" type="button" :disabled="busy" @click="run('advance')">{{ plan.status==='confirmSkills'?'确认安装技能':plan.status==='running'?'继续接入':'确认创建与绑定' }}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
  <Dialog :open="!!pickFor" @update:open="v=>{if(!v) pickFor=undefined}">
    <DialogContent v-if="pickFor" class="sm:max-w-lg" :layer-z-index="182">
      <DialogHeader>
        <DialogTitle>{{ pickFor==='parent'?'选择父目录':'选择'+labels[pickFor]+'目录' }}</DialogTitle>
        <DialogDescription>可从以下位置选择，其他位置可在表单中直接输入绝对路径。</DialogDescription>
      </DialogHeader>
      <div class="grid max-h-[50dvh] gap-2 overflow-auto">
        <template v-if="pickFor!=='parent' && options.targets[pickFor].kind==='reuse'">
          <p v-if="!projects?.length" class="text-sm">暂无已登记工程，请填写要复用的 Git 仓路径。</p>
          <button v-for="p in projects" :key="p.id" type="button" class="location" @click="chooseLocation(p.rootPath)">
            <FolderOpen class="size-4 shrink-0" /><span>{{p.name}}<small class="block">{{p.rootPath}}</small></span>
          </button>
        </template>
        <template v-else>
          <p v-if="pickFor!=='parent'" class="text-xs text-muted-foreground">选择存放位置，新仓名称随产品名更新。</p>
          <p v-if="!recentParents.length" class="text-sm">暂无可选位置，请输入父目录。</p>
          <button v-for="dir in recentParents" :key="dir" type="button" class="location" @click="chooseLocation(dir)">
            <FolderOpen class="size-4 shrink-0" />{{pickFor==='parent'?dir:derived(dir,pickFor)||dir}}
          </button>
        </template>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.location-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:10px}
.location{display:flex;align-items:center;text-align:left;gap:10px;overflow-wrap:anywhere;padding:10px;border:1px solid var(--yss-colors-border);border-radius:6px;font-size:13px}
.location:hover,.location:focus-visible{background:var(--yss-colors-primary-bg)}
.home-body { display: grid; grid-template-columns: minmax(0, 1fr); padding-block: 14px; gap: 7px; }
.home-body section { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding-block: 12px; border-top: 1px solid var(--yss-colors-border); }
.home-body section:first-child { padding-top: 0; border: 0; }
.home-body section:last-child { padding-bottom: 0; }
.home-body .project-role { min-width: 120px; }
.home-body label:not(.inline-flex) { display: grid; gap: 4px; min-width: 0; }
.home-body label.inline-flex { gap: 7px; min-height: 28px; cursor: pointer; }
.home-body select, .home-body :deep([data-slot="input"]), .home-body :deep([data-slot="button"]) { height: 30px; }
.home-body select { padding: 0 8px; color: var(--brand-color-text); border-color: var(--yss-colors-border-control); border-radius: 6px; background: var(--brand-color-bg-container); }
.targets { display: grid; grid-template-columns: minmax(0, 1fr) 116px; gap: 10px; }
.home-body small, .location small { font-size: 12px; color: var(--brand-color-text-secondary); }
@media (max-width: 580px) {
  .location-grid, .targets { grid-template-columns: minmax(0, 1fr); }
  .home-body select, .home-body :deep([data-slot="input"]), .home-body :deep([data-slot="button"]), .home-body label.inline-flex { min-height: 40px; }
}
</style>

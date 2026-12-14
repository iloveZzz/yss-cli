<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { Archive, BookOpen, Check, ChevronLeft, ChevronRight, CircleAlert, Folder, History, LockKeyhole, RotateCcw, Search, ShieldCheck, Sparkles, UserRound, X, LoaderCircle, FlaskConical } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import SingleSelect from '@/components/SingleSelect.vue'
import Overview from './components/Overview.vue'
import Pick from './components/Pick.vue'
import { entries, owners, phases, projects, records, responses, scenarios, searchDemo, types, invalidDemoQuery, matchLabel, type Phase, type Hit } from './demo'
import grape from './assets/grape.webp'
import mint from './assets/mint.webp'

const open = ref(true)
const since = ref(''), until = ref('')
const page = ref(0)
const pageSize = 4
const paths: Record<string,string> = {a:'~/研发/payment', b:'~/维护/payment'}
const scenario = ref<string>('ready'), entry=ref<string>('user'), project=ref<string>('a')
const assistant=ref<string>('all'), kind=ref<string>('all'), draft=ref('重复扣款怎么避免')
const phasesByProject=reactive<Record<string, Phase>>({a:'ready',b:'off'})
const phase=computed(()=>phasesByProject[project.value] || 'off')
const manual=computed(()=>entry.value==='user')
const projectOptions = computed(() => [
  { value:'all', label:'全部工程', disabled:!manual.value },
  ...Object.entries(projects).map(([value,label]) => ({value,label,description:paths[value]})),
])
const owner=computed(()=>manual.value?assistant.value:entry.value==='channel'?'all':entry.value)
const revoked=ref(false), privateBlocked=ref(false)
const blockedFor=(key:string,who?:string)=>key==='a' && who==='lin' && privateBlocked.value
const denial=computed(()=>{
  if(kind.value!=='personal')return ''
  if(entry.value==='channel')return '频道不能检索工程私用记忆'
  return blockedFor(project.value,owner.value)?'当前无权查看该助手在此工程的私用记忆':''
})
const enabled=computed(()=>phase.value==='ready' && kind.value!=='history' && (kind.value!=='personal'||owner.value!=='all') && !denial.value)
const available=computed(()=>records.filter(r=>phasesByProject[r.project]!=='denied' && !(r.id==='F'&&revoked.value) && !(r.type==='personal'&&blockedFor(r.project,r.owner))))
const here=computed(()=>available.value.filter(r=>r.project===project.value))
const facts=computed(()=>here.value.filter(r=>r.type==='fact').length)
const personal=computed(()=>here.value.filter(r=>r.type==='personal').length)
const modal=ref<'start'|'stop'|null>(null)
const last=ref(''), hits=ref<Hit[]>([]), selectedId=ref(''), ran=ref(false), skippedBecause=ref('')
const error=ref(''), info=ref(''), composing=ref(false)
const pageHits = computed(() => hits.value.slice(page.value*pageSize, (page.value+1)*pageSize))
const semanticCount = computed(() => hits.value.filter(hit => hit.enhanced && hit.semantic).length)
const dateError = computed(() => !!since.value && !!until.value && since.value > until.value)
const detail=computed(()=>hits.value.find(r=>r.id===selectedId.value))
const sourceLabel=computed(()=>{
  const hit=detail.value
  if(!hit)return '无匹配记录'
  if(hit.enhanced && hit.original)return '两路合并，保留一条'
  return (hit.enhanced?'增强检索':'YSS 原搜索')+' · '+matchLabel(hit)+'匹配'
})
const scope=computed(()=>{
 if(phase.value==='denied')return '工程访问权已撤销'
 if(denial.value)return denial.value
 if(project.value==='all')return '全部工程仅用原搜索'
 if(phase.value!=='ready')return '仅用 YSS 原搜索'
 if(!enabled.value)return '当前类型仅用原搜索'
 const own=owner.value!=='all' && !blockedFor(project.value,owner.value)
 if(kind.value==='personal')return owners[owner.value]+'的工程私用记忆'
 return '项目共享事实'+(own&&kind.value!=='fact'?' + '+owners[owner.value]+'的工程私用记忆':'')
})
function forgetResult(){
  page.value=0;last.value='';hits.value=[];selectedId.value='';ran.value=false;skippedBecause.value='';info.value='';error.value=''
}
function search(term=draft.value){
  if(composing.value)return
  forgetResult()
  if(phase.value==='denied')return
  draft.value=term
  if(dateError.value){
    error.value='开始日期不能晚于结束日期。'
    nextTick(()=>document.querySelector<HTMLInputElement>('#date-start')?.focus())
    return
  }
  const q=term.trim()
  if(invalidDemoQuery(q)) {
    error.value='请输入不含敏感内容的简短检索词。此次没有发起检索。'
    nextTick(()=>document.querySelector<HTMLInputElement>('.query input')?.focus())
    return
  }
  last.value=q
  if(denial.value)return
  const scopeRows=available.value.filter(r=>{
    if(project.value!=='all'&&r.project!==project.value)return false
    if(kind.value!=='all'&&r.type!==kind.value)return false
    if((since.value && r.date<since.value)||(until.value && r.date>until.value))return false
    if(entry.value==='channel')return r.type==='fact'||r.channel===entries.channel
    if(!manual.value&&r.channel)return false
    if(r.owner&&owner.value!=='all'&&r.owner!==owner.value)return false
    return true
  })
  ran.value=enabled.value
  // 固定提交时的检索方式。环境完成准备或清理后，不能改写本次追踪。
  if(!ran.value)skippedBecause.value=project.value==='all'||phase.value==='ready'
    ? scope.value : phases[phase.value]+'，仅用 YSS 原搜索'
  hits.value=searchDemo(q,scopeRows,ran.value,owner.value,manual.value)
  selectedId.value=hits.value[0]?.id||''
}
const generation:Record<string,number>={}
function progress(key:string,from:Phase,to:Phase) {
  const token=generation[key]=(generation[key]||0)+1
  phasesByProject[key]=from
  setTimeout(()=>{if(generation[key]===token&&phasesByProject[key]===from)phasesByProject[key]=to},1150)
}
function act(event:MouseEvent){
  trigger=event.currentTarget as HTMLElement
  const key=project.value
  if(phase.value==='retry'){progress(key,'clearing','cleared');nextTick(()=>document.querySelector<HTMLElement>('.wait-focus')?.focus())}
  else if(phase.value==='fallback')progress(key,'starting','ready')
  else modal.value=['ready','starting'].includes(phase.value)?'stop':'start'
}
function confirm(){
  if(modal.value==='start')progress(project.value,'starting','ready')
  if(modal.value==='stop')progress(project.value,'clearing','cleared')
  modal.value=null
}
const actionNames:Record<Phase,string>={ready:'停用并清理',off:'启用增强',starting:'停用并清理',fallback:'重试准备',retry:'重试清理',clearing:'清理中',cleared:'重新启用',denied:''}
function setExample(value:string){
  for(const key of ['a','b'])generation[key]=(generation[key]||0)+1
  entry.value='user';project.value='a';kind.value='all';assistant.value='all'
  since.value='';until.value='';composing.value=false
  privateBlocked.value=false;revoked.value=false;modal.value=null
  phasesByProject.a=value as Phase;phasesByProject.b='off'
  draft.value=value==='ready'?'重复扣款怎么避免':'支付'
  forgetResult()
  if(value==='ready')search()
}
function removeFact(){
  revoked.value=true;forgetResult()
  nextTick(focusQuery)
  info.value='已模拟在 YSS 撤回当前事实。旧详情已关闭，重新检索可核对其余条目。'
}
function restrict(){
  privateBlocked.value=!privateBlocked.value;forgetResult()
  info.value=privateBlocked.value?'已模拟撤销林在工程甲的私用记忆查看权。':'已模拟恢复并重新核验林在工程甲的查看权。'
}
function changeProject(key:string){
  if(key!==project.value) {project.value=key;assistant.value='all'}
}
watch(scenario,setExample,{flush:'sync'})
watch(entry,()=>{
  if(!manual.value&&project.value==='all')changeProject('a')
  assistant.value='all';kind.value='all'; forgetResult()
},{flush:'sync'})
watch([assistant,project,kind,since,until,draft],forgetResult,{flush:'sync'})
watch(phase,value=>{
  if(value==='denied'||ran.value)forgetResult()
},{flush:'sync'})
watch(phase,(value,old)=>{
  if(value==='cleared'&&old==='clearing'&&document.activeElement?.classList.contains('wait-focus'))
    nextTick(()=>document.querySelector<HTMLButtonElement>('.manage')?.focus())
})
let trigger: HTMLElement | null = null
function showStop(event: MouseEvent) {
  trigger = event.currentTarget as HTMLElement
  modal.value='stop'
}
function restoreFocus() {
  nextTick(() => {
    const target=trigger?.isConnected && !trigger.matches(':disabled') ? trigger :
      document.querySelector<HTMLElement>('.manage:not(:disabled),.wait-focus')
    target?.focus({preventScroll:true})
    trigger=null
  })
}
function switchPage(delta: number) {
  page.value+=delta
  selectedId.value=pageHits.value[0]?.id ?? ''
  nextTick(()=>document.querySelector<HTMLElement>('.result-list .hit')?.focus())
}
let opener: HTMLElement | null = null
function enter(id:string) {
  opener=document.activeElement instanceof HTMLElement ? document.activeElement : null
  entry.value=id
  open.value=true
}
function afterClose(event:Event) {
  if (opener?.isConnected && opener.offsetWidth) {
    event.preventDefault()
    opener.focus()
  }
  opener=null
}
function focusQuery(){
  const target=document.querySelector<HTMLElement>('.query input') ??
    document.querySelector<HTMLElement>('.memory-sheet .filters [role=combobox]')
  target?.focus()
}
function clearDates(){
  since.value=''
  until.value=''
  nextTick(()=>document.querySelector<HTMLInputElement>('#date-start')?.focus())
}
function clearQuery(){
  draft.value=''
  nextTick(focusQuery)
}
watch(open, value=>{if (!value) {modal.value=null; composing.value=false}})
search()
</script>

<template>
  <Sheet v-model:open="open">
    <Overview :entry="entry" @enter="enter" />
    <SheetContent side="right" class="memory-sheet flex w-full flex-col gap-0 p-0 sm:max-w-[780px]"
      @open-auto-focus.prevent="focusQuery" @close-auto-focus="afterClose">
      <SheetHeader class="sheet-heading border-b border-border text-start">
        <SheetTitle class="text-base font-semibold">治理与协同工具</SheetTitle>
        <SheetDescription class="context-path"><BookOpen :size="14" />项目事实与全文检索</SheetDescription>
      </SheetHeader>
      <div class="sheet-scroll">
        <section class="bot-ui-surface memory-search" aria-label="本机跨会话检索" data-glass-surface>
          <div class="bot-ui-surface-header">
            <h2 class="bot-ui-surface-title"><Search :size="16" />本机跨会话检索</h2>
            <span v-if="last && !denial" class="bot-ui-pill" role="status">共命中 {{ hits.length }} 条</span>
          </div>
          <div class="filters" :class="{conversation: !manual}">
            <SingleSelect :model-value="project" :options="projectOptions" class="w-full"
              aria-label="按检索工程筛选" @update:model-value="changeProject" />
            <Pick v-if="manual" label="助手范围" v-model="assistant" :choices="owners" />
            <Pick label="资料类型" v-model="kind" :choices="types" />
          </div>
          <div v-if="project==='all'" class="service">
            <Folder :size="16" />全部工程仅使用原搜索，选择单一工程可查看本机增强状态。
          </div>
          <div v-else class="service" :class="{warn:['retry','denied','fallback'].includes(phase)}">
            <CircleAlert v-if="['denied','retry','fallback'].includes(phase)" :size="18" />
            <LoaderCircle v-else-if="['clearing','starting'].includes(phase)" class="pending" :size="18" />
            <Sparkles v-else :size="18" />
            <div class="service-copy" role="status">
              <div class="row">
                <strong>Claude-Mem</strong>
                <span class="bot-ui-pill" :data-tone="['denied','retry','fallback'].includes(phase)?'warn':phase==='ready'?'success':'neutral'">{{ phases[phase] }}</span>
              </div>
              <p>{{ responses[phase] }}</p>
            </div>
            <div v-if="manual && phase!=='denied'" class="row service-actions">
              <Button v-if="phase==='fallback'" variant="outline" @click="showStop">停用并清理</Button>
              <Button class="manage" :disabled="phase==='clearing'" :variant="['starting','ready'].includes(phase)?'outline':'default'"
                @click="act">{{ actionNames[phase] }}</Button>
              <span v-if="phase==='clearing'" class="wait-focus sr-only" tabindex="-1">正在核对清理结果</span>
            </div>
          </div>
          <template v-if="phase!=='denied'">
            <form class="search" @submit.prevent="search()">
              <div class="query-row">
                <div class="query">
                  <Input aria-label="检索词" :aria-invalid="!!error && !dateError" :aria-describedby="error && !dateError?'error':undefined"
                    v-model="draft" type="text" autocomplete="off" placeholder="输入简短检索词，查找事实、记忆和历史"
                    @compositionstart="composing=true" @compositionend="composing=false" />
                  <Button v-if="draft" type="button" aria-label="清空检索词" variant="ghost" size="icon-xs" @click="clearQuery"><X /></Button>
                </div>
                <Button type="submit"><Search />检索</Button>
              </div>
              <div class="row dates">
                <label>起 <Input id="date-start" type="date" v-model="since" aria-label="开始日期"
                  :aria-invalid="!!error && dateError" :aria-describedby="error && dateError?'error':undefined" /></label>
                <label>止 <Input type="date" v-model="until" aria-label="结束日期"
                  :aria-invalid="!!error && dateError" :aria-describedby="error && dateError?'error':undefined" /></label>
                <Button v-if="since||until" type="button" variant="ghost" @click="clearDates">清除日期</Button>
              </div>
              <p v-if="error" id="error" role="alert" class="error">{{ error }}</p>
            </form>
            <div class="scope row"><ShieldCheck :size="15" />增强范围 · {{ scope }}</div>
            <div v-if="last&&enabled&&!ran" class="notice" role="status">增强检索已就绪。保留本次原搜索结果，重新检索可使用增强。</div>
            <div v-if="info" class="notice" role="status">{{ info }}</div>
            <div v-if="last" class="results">
              <section class="result-list">
                <h3>检索结果 · “{{ last }}”</h3>
                <div v-if="denial" class="empty" role="alert">
                  <LockKeyhole :size="20" /><strong>当前范围不可检索</strong><p>{{ denial }}。请选择其他资料类型。</p>
                </div>
                <div v-else-if="!hits.length" class="empty" role="status">
                  <Search :size="20" /><strong>未找到匹配的资料</strong><p>请核对筛选范围或更换关键词。</p>
                </div>
                <Button v-for="hit in pageHits" :key="hit.id" variant="outline" class="hit"
                  :aria-pressed="selectedId===hit.id" aria-controls="source-details" @click="selectedId=hit.id">
                  <span class="row">
                    <img v-if="hit.owner" :src="hit.owner==='lin'?mint:grape" width="20" height="20" alt="">
                    <BookOpen v-else-if="hit.type==='fact'" :size="14" /><History v-else :size="14" />
                    {{ types[hit.type] }}
                    <span class="bot-ui-pill ml-auto" :data-tone="hit.semantic?'brand':'neutral'">{{ matchLabel(hit) }}</span>
                  </span>
                  <strong>{{ hit.title }}</strong>
                  <span class="excerpt">{{ hit.body }}</span>
                  <span class="muted">{{ projects[hit.project] }}{{ hit.owner?' · '+owners[hit.owner]:hit.channel?' · '+hit.channel:'' }}</span>
                </Button>
                <nav v-if="hits.length>pageSize" class="row" aria-label="检索结果翻页">
                  <Button variant="outline" :disabled="page===0" @click="switchPage(-1)"><ChevronLeft />上一页</Button>
                  <span>{{ page+1 }} / {{ Math.ceil(hits.length/pageSize) }}</span>
                  <Button variant="outline" :disabled="(page+1)*pageSize>=hits.length" @click="switchPage(1)">下一页<ChevronRight /></Button>
                </nav>
              </section>
              <aside class="inspector" id="source-details" aria-label="来源与依据">
                <h3>来源与依据</h3>
                <template v-if="detail">
                  <div class="row muted">{{ projects[detail.project] }} · {{ detail.owner?owners[detail.owner]:detail.channel||'工程共享' }}
                    <span class="bot-ui-pill ml-auto">{{ detail.version }}</span>
                  </div>
                  <strong>{{ detail.title }}</strong>
                  <p>{{ detail.body }}</p>
                  <div class="row muted"><Check :size="14" />{{ detail.type==='history'?'原始问答':'YSS 已确认' }} · {{ detail.time }}</div>
                </template>
                <p v-else class="muted">{{ denial?'未读取任何资料。':'没有可查看的匹配记录。' }}</p>
                <section class="trace">
                  <h3 class="row"><History :size="14" />检索追踪</h3>
                  <p v-if="denial">当前范围受限。YSS 原搜索未执行，Claude-Mem 未调用。</p>
                  <dl v-else>
                    <dt>YSS 原搜索</dt><dd>精确命中 {{ hits.filter(x=>x.original).length }} 条</dd>
                    <dt>Claude-Mem</dt><dd>{{ ran?'已调用，命中 '+hits.filter(x=>x.enhanced).length+' 条，含语义 '+semanticCount+' 条':'未调用 · '+skippedBecause }}</dd>
                    <dt>本次结果</dt><dd>{{ sourceLabel }}</dd>
                    <dt>采用情况</dt><dd>{{ manual?'仅供查看':hits.length?'仅检索，未模拟模型采纳':'未采用' }}</dd>
                  </dl>
                </section>
              </aside>
            </div>
          </template>
          <div v-else class="empty"><LockKeyhole :size="20" /><strong>无法检索此工程</strong><p>请选择其他有权工程，或切换演练场景。</p></div>
        </section>

        <section class="review-tools" aria-label="模拟演练">
          <div class="row review-title"><FlaskConical :size="15" /><h3>模拟演练</h3><span>仅使用本机样例数据</span></div>
          <div class="review-fields">
            <Pick label="演练场景" v-model="scenario" :choices="scenarios" />
            <Pick label="模拟入口" :choices="entries" v-model="entry" />
            <Button variant="outline" aria-label="重置当前演练" @click="setExample(scenario)"><RotateCcw />重置</Button>
          </div>
          <template v-if="phase!=='denied'">
            <div class="row examples">
              <span>示例词</span>
              <Button v-for="q in ['重复扣款怎么避免','幂等','支付']" :key="q" variant="ghost" @click="search(q)">{{ q }}</Button>
            </div>
            <div v-if="project==='a' && (detail?.id==='F'||manual)" class="row simulations">
              <Button v-if="detail?.id==='F'" variant="outline" @click="removeFact"><Archive />模拟撤回该事实</Button>
              <Button v-if="manual" variant="outline" @click="restrict"><UserRound />{{ privateBlocked?'恢复林的私用查看权':'模拟撤销林的私用查看权' }}</Button>
            </div>
          </template>
        </section>
      </div>
      <Dialog :open="!!modal" @update:open="v=>{if(!v) modal=null}">
       <DialogContent class="confirm sm:max-w-md" @close-auto-focus.prevent="restoreFocus">
        <DialogTitle>{{ modal==='start'?'启用本机增强检索':'停用并清理增强副本' }}</DialogTitle>
        <DialogDescription>{{ projects[project] }} · {{ paths[project] }}</DialogDescription>
        <template v-if="modal==='start'">
         <div class="preview"><span><BookOpen/>项目共享事实 <b>{{facts}} 条</b></span><span><LockKeyhole/>工程私用记忆 <b>{{personal}} 条</b></span></div>
         <p>将纳入当前有效资料，后续自动跟随 YSS 修订和撤回。私用内容按助手隔离，频道只能查共享事实。</p>
         <p>环境和模型随桌面包预置，无需下载。索引占用本机内存，重启后重建。原始对话、工具输出和通用偏好不纳入。</p>
        </template>
        <template v-else>
         <p>立即停止本工程的增强查询和同步，清除对应的检索副本与向量。清理未完成时可重试。</p>
         <p>保留 YSS 原件、原搜索、预置模型及其他工程资料。重新启用时将按有效资料重建。</p>
        </template>
        <DialogFooter>
         <Button variant="outline" @click="modal=null">取消</Button>
         <Button :variant="modal==='start'?'default':'destructive'" @click="confirm">{{ modal==='start'?'确认启用':'确认停用并清理' }}</Button>
        </DialogFooter>
       </DialogContent>
      </Dialog>
    </SheetContent>
  </Sheet>
</template>

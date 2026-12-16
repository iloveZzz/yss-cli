<script setup lang="ts">
import { computed, ref, nextTick } from 'vue'
import { Button } from './components/ui/button'
import { Textarea } from './components/ui/textarea'
import SummaryFields from './components/SummaryFields.vue'
import SourceDialog from './components/SourceDialog.vue'
import { useHandoff } from './useHandoff'
import { type Scene, stops } from './study'
import SpecRound from './components/SpecRound.vue'
import WorkbenchFrame from './components/WorkbenchFrame.vue'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './components/ui/dialog'
import {
  ShieldCheck, CircleCheck, ChevronRight, ArrowUpRight, History, ChevronDown, Sparkles, Workflow,
  GitBranchPlus, ListChecks, ChevronUp, PencilLine, BookOpen, FileText, ScanText, Info, ArrowRight,
  CircleAlert, LoaderCircle, FileClock, FileX2, RotateCw
} from '@lucide/vue'
defineEmits<{ reset:[] }>()
const props=defineProps<{scene:Scene}>()
const {mini,deleted,late,host,mode,child,draft,manual,saved,conflict,phoneRule,currentRows,limit,issue,view,editor,
  showPanel,populate,cancel,expanded,preview,actionLabel,note,savedNote,switchTopic,confirm,composed,status,check}=useHandoff(props.scene)
const spec=props.scene==='current'
const title=spec?'分析当前未完成的Spec状态':'联系人导出规则'
const branchPreview=ref<number|null>(null)
const reference=ref('')
function quote(value:string,resume=false){
  reference.value=value
  if(resume&&!composed.value.trim())composed.value='继续处理，先核对当前状态。'
  nextTick(()=>document.querySelector<HTMLTextAreaElement>('.compose-box textarea')?.focus())
}
const phoneOptions = [{id:'mask',label:'隐藏中间四位'},{id:'omit',label:'排除手机号'}] as const
const editingParts = computed(()=>draft.value.map((part,i)=>i===1&&conflict?preview.value[i]:part))
async function locateIssue(){
  if(!issue.value)return
  const field=issue.value.field
  if(field!=='note'&&!(field===5&&manual.value))expanded.value=true
  await nextTick()
  const target=editor.value?.querySelector<HTMLElement>(field==='note'?'#handoff-note':field===null?'textarea':'#part'+field)
  target?.focus()
}
const selected=ref<number|null>(null)
let sourceTrigger:HTMLElement|null=null
function returnFocus(){
  if(sourceTrigger?.isConnected)sourceTrigger.focus()
  else focusAfterReview()
}
const intro=ref(true)
const channel=computed(()=>props.scene==='channel'||props.scene==='signed')
const safe=computed(()=>mode.value!=='revoked'&&mode.value!=='clean')
const isDone=computed(()=>mode.value==='done')
const running=ref(props.scene==='running')
const interrupted=ref(false)
const isEditing=computed(()=>mode.value==='ready'||mode.value==='stale')
const cutoff=computed(()=>spec?4:late&&mode.value!=='stale'?25:24)
const stopped=computed(()=>mode.value in stops?stops[mode.value as keyof typeof stops]:null)
const confirmBtn=ref<HTMLElement|null>(null)
const mainTitle=ref<HTMLElement|null>(null)
function open(n:number) {
  if(n===-5){selected.value=null;cancel();nextTick(focusAfterReview);return}
  if(selected.value===null)sourceTrigger=document.activeElement as HTMLElement
  selected.value=n
}
function finish(){
  confirm()
  nextTick(()=>{if(isDone.value)mainTitle.value?.focus();else confirmBtn.value?.focus()})
}
const sources=computed(()=>currentRows.value.filter(r=>r.n<=cutoff.value))
function closeReview(){
  view.value='chat'
}
function focusAfterReview(){
  const trigger=document.querySelector<HTMLButtonElement>('.usage-trigger')
  if(isDone.value||!trigger)mainTitle.value?.focus()
  else trigger.focus()
}
</script>
<template>
  <WorkbenchFrame :scene="scene" :host="host" :mode="mode" :channel="channel" :child="child" :deleted="deleted"
    :title="!safe?'新话题':child?title+' · 续办':title" :active="running"
    v-model="composed" :reference="child?'':reference" @clear="reference=''" :status="status" @reset="$emit('reset')" @review="showPanel" @topic="switchTopic"
    @trace="open(0)" @preview="check" @stop="running=false;interrupted=true">
    <SpecRound v-if="spec&&!child" @quote="quote" @resume="quote($event,true)" @branch="branchPreview=$event"/>
    <div v-else class="message-list" tabindex="0" ref="mainTitle">
      <div class="chat-scroll">
        <div v-if="mini&&safe" class="notice">
          <div class="line"><b><Info :size="15"/> 受限续聊</b>
            <Button variant="ghost" size="xs" @click="intro=!intro">{{intro?'收起':'查看限制'}}</Button>
          </div>
          <p v-if="intro">MiniMax 可能自行整理历史而未通知工作台。执行前将重新核对依据，缺少条件时会先询问你。</p>
        </div>
        <template v-if="child&&isDone">
          <article class="success">
            <div class="stamp"><CircleCheck :size="23"/></div>
            <h2>已在新话题接续</h2>
            <p>{{channel?'原话题已归档。':''}}已带入交接摘要{{savedNote?'和备注':''}}。原草稿和授权留在原话题。</p>
            <Button v-if="!deleted" variant="outline" size="sm" @click="switchTopic(false)"><History/>回看原话题</Button>
            <span v-else class="fine">原交接话题已删除</span>
          </article>
          <div v-if="savedNote" class="shared-note"><b>交接备注</b><p>{{savedNote}}</p></div>
          <template v-if="scene==='cold'">
            <p class="date">新话题 · 已完成 2 轮</p>
            <div class="bubble">再加一条，只看 CSV 格式。</div>
            <div class="bot"><img :src="host.face" alt=""><p>第 1 轮确认仅看 CSV。第 2 轮核对了列名，未写入文件。</p></div>
            <div class="bubble">继续，之前的要求还在吗？</div>
            <div class="bot"><img :src="host.face" alt=""><p>仍只核对勾选项，手机号隐藏中间四位，只看 CSV。列名已核对，不重复生成清单。</p></div>
            <Button variant="outline" size="sm" @click="open(0)"><History/> 查看本轮重建依据</Button>
          </template>
          <div v-else class="bot"><img :src="host.face" alt=""/><div><b>下一步建议</b><p>{{saved[5]}}</p></div></div>
        </template>
        <template v-else-if="safe">
          <div v-if="channel" class="date">事项 032 · 导出范围复核</div>
          <div class="bot">
            <img :src="host.face" alt="">
            <div>
              <div class="byline">{{host.name}} <span>{{host.host}} · 完全访问</span><span>{{mode==='pending'?'待核对':'已完成'}}</span></div>
              <p>{{mode==='pending'?'已提交核对清单，等待写入结果。':'已写入第一版核对清单，范围是全部筛选结果。'}}</p>
              <Button variant="outline" class="file" @click="open(21)"><FileText/><div>export-check.md<small>{{mode==='pending'?'等待回执':'候选稿 · 第 21 轮'}}</small></div><ChevronRight/></Button>
            </div>
          </div>
          <div class="bubble">这次改一下，只导出我勾选的联系人。</div>
          <div class="bot"><img :src="host.face" alt=""><div><div class="byline">{{host.name}} <span>{{host.host}} · 完全访问</span><span>已完成</span></div><p>收到，已调整范围。{{scene==='conflict'?'手机号的处理方式有两种说法。':'之前确认的手机号脱敏要求继续有效。'}}</p></div></div>
          <div class="bubble">先核对一下现在的规则，文件先别改。</div>
          <div class="bot"><img :src="host.face" alt=""><div class="grow">
            <div class="byline">{{host.name}} <span>{{host.host}} · 完全访问</span><span>{{running?'运行中':interrupted?'已停止':'已完成'}}<span v-if="running" class="live-dots" aria-hidden="true"><i/><i/><i/></span></span></div>
            <details class="process" :open="running">
              <summary><Sparkles/>已完成 {{scene==='running'?20:3}} 项工具调用 · 共思考 {{scene==='running'?'1 分 54 秒':'4 秒'}}<ChevronDown/></summary>
              <p>读取导出规则和历史清单</p><p>比对第 23 轮的范围修订</p>
              <p>{{running?'正在核对字段说明':interrupted?'已停止核对':'核对本轮操作记录'}}</p>
            </details>
            <div v-if="running" class="run-controls">
              <Button size="sm" variant="outline" @click="running=false">演练本轮结束</Button>
            </div>
            <p v-else-if="interrupted">已停止，保留当前进度。</p>
            <template v-else>
            <p>核对结果如下。{{mode==='pending'?'原请求仍待核对。':'清单仍是旧版，本轮没有改文件。'}}</p>
            <div class="diff">
              <div class="line"><b><ListChecks/> 规则核对</b><Button variant="ghost" size="xs" @click="open(-1)">查看依据<ArrowUpRight/></Button></div>
              <section><span>导出范围</span><div><s>全部筛选结果</s> <ArrowRight/> <strong>仅勾选项</strong></div></section>
              <section><span>手机号</span><div>{{scene==='conflict'?'原记录有冲突，请核对': '隐藏中间四位'}}</div></section>
              <section><span>文件状态</span><div>{{mode==='pending'?'待核对':'待修订 · 仅核对'}}</div></section>
            </div>
            </template>
            <div class="round-actions">
              <Button size="xs" variant="ghost" @click="open(0)"><Workflow/>查看追踪</Button>
              <Button v-if="!running" size="xs" variant="ghost" @click="open(-1)"><ChevronDown/>展开依据与差异</Button>
            </div>
          </div></div>
          <Button v-if="isDone&&!channel" class="resume" size="sm" variant="outline" @click="switchTopic(true)">查看关联话题</Button>
          <div v-if="late" class="bubble">再加一条，只核对 CSV 格式。</div>
        </template>
        <div v-else class="success"><ShieldCheck/><h2>{{stopped?.[0]}}</h2><p>{{stopped?.[1]}}</p><Button v-if="mode==='revoked'" size="sm" @click="showPanel">查看恢复方式</Button></div>
        <div v-if="child&&isDone" class="round-actions">
          <Button size="sm" variant="ghost" @click="showPanel"><BookOpen/>查看已确认摘要</Button>
          <Button size="sm" variant="ghost" @click="open(0)"><Workflow/>查看追踪</Button>
        </div>
      </div>
    </div>
  </WorkbenchFrame>
  <Dialog :open="branchPreview!==null" @update:open="v=>{if(!v)branchPreview=null}">
    <DialogContent class="detail">
      <DialogTitle>分支到新话题</DialogTitle>
      <DialogDescription>仅预览截至第 {{branchPreview}} 轮的上下文，未创建真实话题。</DialogDescription>
      <p v-for="r in currentRows.filter(r=>r.n<=(branchPreview??0))" :key="r.n">第 {{r.n}} 轮 · {{r.text}}</p>
      <p>分支沿用截至该轮的对话。若只想带入核对过的六栏摘要，请从顶栏选择「整理交接」。</p>
      <Button variant="outline" @click="branchPreview=null">返回原话题</Button>
    </DialogContent>
  </Dialog>
  <Dialog :open="view==='panel'" @update:open="v=>{if(!v)closeReview()}">
    <DialogContent class="handoff" @open-auto-focus.prevent="editor?.focus()" @close-auto-focus.prevent="focusAfterReview">
      <header class="handoff-head">
        <DialogTitle><GitBranchPlus :size="16"/>{{isDone?'已确认摘要':mode==='ready'?'交接到新话题':'整理交接'}}</DialogTitle>
        <DialogDescription>{{safe?title:'上下文已失效'}}<template v-if="!stopped&&!deleted"> · {{channel?'事项 032 已签收 · ':''}}截至第 {{cutoff}} 轮</template></DialogDescription>
      </header>
      <div ref="editor" class="panel-content" tabindex="-1">
        <template v-if="stopped">
          <div class="stop">
            <LoaderCircle v-if="mode==='loading'" class="spin"/>
            <FileX2 v-else-if="mode==='revoked'||mode==='failed'"/><FileClock v-else-if="mode==='channel'||mode==='pending'||mode==='unknown'"/><ScanText v-else/>
            <h3 role="status" tabindex="-1" ref="confirmBtn">{{stopped[0]}}</h3>
            <p>{{stopped[1]}}</p>
            <template v-if="mode==='idle'">
              <p>{{mini?'仅可使用本机记录预填，缺项由你补充。':'只读整理对话与回执，也可仅使用本机记录。'}}</p>
              <div class="actions">
                <Button v-if="!mini" size="sm" @click="populate()">模型整理</Button>
                <Button :variant="mini?'default':'outline'" size="sm" @click="populate(true)">事实预填 · 不调用模型</Button>
              </div>
            </template>
            <Button v-if="mode==='loading'" variant="outline" @click="cancel">停止生成</Button>
            <template v-if="mode==='failed'"><Button @click="populate(true)">事实预填 · 不调用模型</Button><Button variant="outline" @click="populate()"><RotateCw/>模型整理</Button></template>
            <Button v-if="mode==='channel'" @click="open(-3)">回看未结事项</Button>
            <Button v-if="mode==='pending'" @click="mode='idle'">核对原请求 W-021</Button>
            <Button v-if="mode==='revoked'" @click="mode='clean';view='chat'">新建干净话题</Button>
            <Button v-if="mode==='unknown'" @click="finish">核对原请求 H-024</Button>
            <small v-if="mode==='idle'&&scene==='pending'">已核对 W-021，清单已写入一次。</small>

          </div>
        </template>
        <template v-else>
          <div v-if="mode==='stale'" class="warning">
            <b>摘要已过期</b><p>第 25 轮新增 CSV 要求，请重新整理。</p>
          </div>
          <div class="review-bar">
            <h3>{{manual?'事实预填':'交接摘要'}}</h3>
            <Button v-if="!deleted" variant="ghost" size="xs" @click="open(-1)"><BookOpen/>来源 · {{sources.length}} 轮</Button>
            <span v-else class="fine">原交接话题已删除</span>
            <Button v-if="!isDone" variant="ghost" size="xs" :aria-expanded="expanded" aria-controls="handoff-details" @click="expanded=!expanded">
              <ChevronUp v-if="expanded"/><PencilLine v-else-if="mode==='ready'"/><ChevronDown v-else/>
              {{expanded?'收起':mode==='ready'?'编辑摘要':'查看详情'}}
            </Button>
          </div>
          <div v-if="conflict&&!isDone" class="phone-rule">
            <div class="rule-heading">
              <b><CircleAlert :size="14"/>手机号规则冲突</b>
              <span><button data-slot="rule-source" @click="open(2)">第 2 轮脱敏</button> · <button data-slot="rule-source" @click="open(19)">第 19 轮明文</button></span>
            </div>
            <div class="rule-options" role="radiogroup" aria-label="本次交接的手机号规则">
              <label v-for="item in phoneOptions" :key="item.id">
                <input type="radio" name="phone" v-model="phoneRule" :value="item.id"/>{{item.label}}
              </label>
            </div>
          </div>
          <div id="handoff-details">
            <div v-if="expanded||isDone" class="summary-grid" :class="{readonly:isDone}">
              <SummaryFields :spec="spec" :text="isDone?saved:editingParts" :readonly="isDone||mode==='stale'" :hidden-source="deleted"
                :conflict="conflict&&!isDone" :resolved="conflict&&isDone" :late="late&&mode!=='stale'" :manual="manual" :issue="issue?.field"
                @update="(i,v)=>draft[i]=v" @source="open"/>
              <div v-if="!isDone" class="edit-tools">
                <span>{{limit.toLocaleString('en-US')}} / 8,000 字 · 每栏最多 2,500 字</span>
                <Button variant="ghost" size="xs" @click="open(-4)">放弃交接</Button>
              </div>
            </div>
            <dl v-else class="brief-list">
              <dt>{{spec?'进展':'范围'}}</dt>
              <dd>{{spec?draft[0]:conflict?'只导出勾选项。':draft[1]}}</dd>
              <dt v-if="spec">约定</dt><dd v-if="spec">{{draft[1]}}</dd>
              <template v-if="late&&mode!=='stale'"><dt>要求</dt><dd>{{draft[0]}}</dd></template>
              <dt><label v-if="manual" for="part5">下一步</label><template v-else>下一步</template></dt>
              <dd>
                <Textarea v-if="manual" id="part5" v-model="draft[5]" rows="2" :aria-invalid="issue?.field===5" placeholder="补充下一步，例如仅列出差异" />
                <template v-else>{{draft[5]}}</template>
              </dd>
            </dl>
          </div>
          <div v-if="mode==='ready'" class="handoff-note">
            <label for="handoff-note">备注 <span>选填</span></label>
            <Textarea id="handoff-note" v-model="note" rows="2" :aria-invalid="issue?.field==='note'" placeholder="补充想带到新话题的内容…" />
          </div>
          <div v-if="isDone&&savedNote" class="handoff-note"><b>备注</b><p>{{savedNote}}</p></div>
        </template>
      </div>
      <footer class="panel-foot actions">
        <button v-if="issue" data-slot="feedback" :aria-label="issue.text" class="error" @click="locateIssue"><CircleAlert :size="14"/><span role="alert">{{issue.text}}</span></button>
        <span v-else-if="mode==='ready'" class="foot-hint"><ShieldCheck/>草稿与授权留在原话题</span>
        <Button :variant="isEditing?'outline':'ghost'" size="sm" @click="closeReview">{{isEditing?'取消':isDone?'关闭':'返回原话题'}}</Button>
        <Button v-if="mode==='stale'" size="sm" @click="populate()"><RotateCw/>重新整理</Button>
        <Button v-else-if="mode==='ready'" size="sm" class="finish" :disabled="!!issue" @click="finish">{{actionLabel}}<ArrowRight/></Button>
        <Button v-else-if="isDone" variant="outline" size="sm" @click="open(0)"><BookOpen/>查看追踪</Button>
      </footer>
    </DialogContent>
  </Dialog>
    <SourceDialog :spec="spec" :editing="view==='panel'&&!isDone" @restore="returnFocus" :automatic="scene==='auto'&&!child" :selected="selected" :evidence="currentRows" :host="host" :child="child" :done="isDone" :manual="manual" :deleted="deleted" :late="late&&mode!=='stale'" :cold="scene==='cold'" @select="open" @close="selected=null"/>
</template>

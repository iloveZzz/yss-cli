<script setup lang="ts">
import { computed, ref, nextTick } from 'vue'
import { Button } from './components/ui/button'
import { Textarea } from './components/ui/textarea'
import SummaryFields from './components/SummaryFields.vue'
import SourceDialog from './components/SourceDialog.vue'
import { useHandoff } from './useHandoff'
import { type Scene, stops } from './study'
import {
  ShieldCheck, CircleCheck, ChevronRight, ArrowUpRight, History, ChevronLeft, MessagesSquare,
  GitBranch, ListChecks, Paperclip, BookOpen, FileText, ScanText, Gauge, Info, ArrowRight,
  CircleAlert, LoaderCircle, NotebookPen, FileClock, FileX2, RotateCw, SquarePen, Activity
} from '@lucide/vue'
const props=defineProps<{scene:Scene}>()
const {mini,deleted,late,host,mode,child,draft,manual,saved,conflict,excluded,currentRows,limit,invalid,view,editor,
  showPanel,populate,cancel,resolve,switchTopic,confirm,composed,status,check}=useHandoff(props.scene)
const selected=ref<number|null>(null)
const intro=ref(true)
const channel=computed(()=>props.scene==='channel'||props.scene==='signed')
const safe=computed(()=>mode.value!=='revoked'&&mode.value!=='clean')
const isDone=computed(()=>mode.value==='done')
const isEditing=computed(()=>mode.value==='ready'||mode.value==='stale')
const cutoff=computed(()=>late&&mode.value!=='stale'?25:24)
const stopped=computed(()=>mode.value in stops?stops[mode.value as keyof typeof stops]:null)
const confirmBtn=ref<HTMLElement|null>(null)
const mainTitle=ref<HTMLElement|null>(null)
function open(n:number) {
  if(n===-5){selected.value=null;cancel();nextTick(()=>mainTitle.value?.focus());return}
  selected.value=n
}
function finish(){
  confirm()
  nextTick(()=>{if(isDone.value)mainTitle.value?.focus();else confirmBtn.value?.focus()})
}
function openReview(){
  if(mode.value==='idle')populate()
  else showPanel()
}
const pct=computed(()=>host.usage==='未知'||child.value||!safe.value?'—':host.usage)
</script>
<template>
  <div class="workspace" :class="{onPanel:view==='panel'}">
    <aside class="rail">
      <div class="who"><img :src="host.face" alt=""><div><b>{{host.name}}</b><span>{{channel?'频道 · 3 位成员':'普通单聊'}}</span></div></div>
      <h2>话题</h2>
      <Button class="nav-item" :class="{chosen:!child}" variant="ghost" v-if="!deleted&&safe" :aria-current="!child?'page':undefined" @click="switchTopic(false);view='chat'">
        <MessagesSquare/> 联系人导出规则
      </Button>
      <Button v-if="isDone" class="nav-item" :class="{chosen:child}" variant="ghost" @click="switchTopic(true)" :aria-current="child?'page':undefined"><GitBranch/>导出规则 · 续办</Button>
      <div v-else-if="!safe" class="fine">{{ mode==='clean'?'新话题':'历史材料不可用' }}</div>
      <template v-if="currentRows.length">
        <h2 class="line">原话题依据 <span>{{currentRows.length}} 条</span></h2>
        <nav aria-label="查看原话题依据">
          <Button v-for="r in currentRows" variant="ghost" :key="r.n" class="anchor" @click="open(r.n)">
            <span :class="{hot:r.n===23}">{{r.n}}</span>
            <div><strong :class="{obsolete:r.n===8}">{{r.title}}</strong><small>{{r.kind}} · {{r.time}}</small></div>
          </Button>
        </nav>
      </template>
      <div v-if="deleted" class="fine">原交接话题已删除</div>
      <div class="rail-tail">
        <Button v-if="safe" variant="ghost" class="nav-item" @click="open(0)"><Activity/> 执行追踪</Button>
        <Button variant="ghost" class="nav-item" @click="open(-2)"><Info/> 演练说明</Button>
      </div>
    </aside>
    <section class="chat" aria-label="对话">
      <div class="chat-top line">
        <h1 ref="mainTitle" tabindex="-1">{{!safe?'新话题':child?'联系人导出规则 · 续办':'联系人导出规则'}}</h1>
        <Button v-if="safe" size="sm" class="meter" variant="ghost" @click="open(0)"><Gauge/>{{host.host}}{{mini?' · 受限':''}} · {{pct==='—'?'占用未知':pct}}</Button>
        <Button v-if="safe" size="icon-sm" class="phone-only" variant="ghost" aria-label="演练说明" @click="open(-2)"><Info/></Button>
      </div>
      <div class="chat-scroll" tabindex="0">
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
            <p>{{channel?'原话题已归档。':''}}带入你确认的六栏摘要。未发送旧草稿，未沿用旧批准，也没有执行文件操作。</p>
            <Button v-if="!deleted" variant="outline" size="sm" @click="switchTopic(false)"><History/>回看原话题</Button>
            <span v-else class="fine">原交接话题已删除</span>
          </article>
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
          <div class="date">今天 · 原话题节选{{channel?' · 事项 032':''}}</div>
          <div class="bot">
            <img :src="host.face" alt="">
            <div>
              <div class="byline">{{host.name}} <span>10:26</span></div>
              <p>{{mode==='pending'?'已提交核对清单，等待写入结果。':'已写入第一版核对清单，范围是全部筛选结果。'}}</p>
              <Button variant="outline" class="file" @click="open(21)"><FileText/><div>export-check.md<small>{{mode==='pending'?'等待回执':'候选稿 · 第 21 轮'}}</small></div><ChevronRight/></Button>
            </div>
          </div>
          <div class="bubble">这次改一下，只导出我勾选的联系人。</div>
          <div class="bot"><img :src="host.face" alt=""><div><div class="byline">{{host.name}} <span>10:42</span></div><p>收到，已调整范围。{{scene==='conflict'?'手机号的处理方式有两种说法。':'之前确认的手机号脱敏要求继续有效。'}}</p></div></div>
          <div class="bubble">先核对一下现在的规则，文件先别改。</div>
          <div class="bot"><img :src="host.face" alt=""><div class="grow">
            <div class="byline">{{host.name}} <span>10:43</span></div>
            <p>核对结果如下。{{mode==='pending'?'原请求仍待核对。':'清单仍是旧版，本轮没有改文件。'}}</p>
            <div class="diff">
              <div class="line"><b><ListChecks/> 规则核对</b><Button variant="ghost" size="xs" @click="open(-1)">查看依据<ArrowUpRight/></Button></div>
              <section><span>导出范围</span><div><s>全部筛选结果</s> <ArrowRight/> <strong>仅勾选项</strong></div></section>
              <section><span>手机号</span><div>{{scene==='conflict'?'原记录有冲突，请核对': '隐藏中间四位'}}</div></section>
              <section><span>文件状态</span><div>{{mode==='pending'?'待核对':'待修订 · 仅核对'}}</div></section>
            </div>
          </div></div>
          <div v-if="late" class="bubble">再加一条，只核对 CSV 格式。</div>
        </template>
        <div v-else class="success"><ShieldCheck/><h2>{{stopped?.[0]}}</h2><p>{{stopped?.[1]}}</p></div>
      </div>
      <div class="chat-foot">
        <div v-if="isDone&&!child" class="hint"><Button size="sm" variant="ghost" @click="switchTopic(true)"><GitBranch/>回到已创建的续办话题 <ArrowRight/></Button></div>
        <div v-if="!isDone&&safe" class="hint line">
          <span><Gauge :size="16"/>{{mode==='channel'?'有未结事项':mode==='pending'?'有待核对的操作':host.usage==='未知'?'占用未知':mini?'上下文较长':'接近上下文上限'}}</span>
          <Button size="xs" variant="ghost" @click="openReview">{{mode==='idle'?(mini?'用事实预填':'生成交接摘要'):isEditing?'审阅交接摘要':'查看交接状态'}} <ChevronRight/></Button>
        </div>
        <p v-if="isDone&&!child&&channel" class="fine">原话题已归档，仅供回看。你的草稿仍可取回。</p>
        <Button v-if="isDone" variant="outline" size="sm" class="narrow" @click="showPanel">查看已确认摘要</Button>
        <Button v-if="mode==='revoked'" class="narrow" @click="showPanel">查看恢复方式</Button>
        <div v-if="safe" class="composer">
          <Textarea :readonly="isDone&&!child&&channel" aria-label="当前话题未发草稿" v-model="composed" rows="1" placeholder="写下新话题的第一条消息…"/>
          <div class="line"><span><SquarePen/> {{composed?'未发送 · 仅本话题':'当前话题'}} </span>
            <Button size="xs" variant="secondary" v-if="!(isDone&&!child&&channel)" :disabled="!composed.trim()" @click="check">{{mini?'核对续聊依据':'预览输入'}}<ArrowRight/></Button>
          </div>
          <p v-if="status" role="status" class="fine">{{status}}</p>
        </div>
      </div>
    </section>
    <section class="panel" aria-label="交接摘要">
      <header class="panel-title line">
        <Button class="narrow" variant="ghost" size="icon-sm" aria-label="回到对话" @click="view='chat'"><ChevronLeft/></Button>
        <span class="title-icon"><NotebookPen :size="19"/></span>
        <h2>{{isDone?'已确认摘要':isEditing?'审阅交接摘要':'整理交接'}}</h2>
        <small v-if="isDone||isEditing">{{manual?'事实预填':isDone?'已采用':'草稿'}}</small>
      </header>
      <div ref="editor" class="panel-content" tabindex="0">
        <template v-if="stopped">
          <div class="stop">
            <LoaderCircle v-if="mode==='loading'" class="spin"/>
            <FileX2 v-else-if="mode==='revoked'||mode==='failed'"/><FileClock v-else-if="mode==='channel'||mode==='pending'||mode==='unknown'"/><ScanText v-else/>
            <h3 role="status" tabindex="-1" ref="confirmBtn">{{stopped[0]}}</h3>
            <p>{{stopped[1]}}</p>
            <Button v-if="mode==='idle'" @click="populate()">{{mini?'用事实预填六栏':'生成交接摘要'}}</Button>
            <Button v-if="mode==='loading'" variant="outline" @click="cancel">停止生成</Button>
            <template v-if="mode==='failed'"><Button @click="populate(true)">用事实预填六栏</Button><Button variant="outline" @click="populate()"><RotateCw/>重新生成</Button></template>
            <Button v-if="mode==='channel'" @click="open(-3)">回看未结事项</Button>
            <Button v-if="mode==='pending'" @click="mode='idle'">核对原请求 W-021</Button>
            <Button v-if="mode==='revoked'" @click="mode='clean';view='chat'">新建干净话题</Button>
            <Button v-if="mode==='unknown'" @click="finish">核对原请求 H-024</Button>
            <small v-if="mode==='idle'&&scene==='pending'">已核对 W-021，清单已写入一次。</small>
            <small v-if="mode==='idle'&&mini">不再调用模型。请自行补齐缺项。</small>
          </div>
        </template>
        <template v-else>
          <div v-if="scene==='signed'" class="fine channel-state"><CircleCheck/>事项 032 已签收，仅采用本事项的共享材料</div>
          <div class="coverage" v-if="!deleted">
            <div class="line"><b>原话题 · 截至第 {{cutoff}} 轮</b><Button variant="ghost" size="xs" @click="open(-1)">查看范围 <ChevronRight/></Button></div>
            <div class="segments" aria-hidden="true"><i v-for="n in cutoff" :key="n" :class="{used:currentRows.some(r=>r.n===n),gap:n===15}"></i></div>
            <div class="legend"><span>摘录 {{currentRows.length-(mode==='stale'?1:0)}} 轮</span><span>部分缺失</span><span>未逐字带入</span></div>
          </div>
          <div v-else class="fine">原交接话题已删除。仅显示已确认摘要。</div>
          <Button v-if="!deleted" variant="ghost" class="gap-link" @click="open(15)"><Paperclip/>第 15 轮日志仅有片段，核对规则不受影响<ArrowUpRight/></Button>
          <div class="warning" v-if="mode==='stale'"><b>草稿已过期</b><p>第 25 轮补充了 CSV 要求。请重新生成，旧稿不能提交。</p></div>
          <div class="warning" v-if="conflict">
            <b>手机号处理有冲突</b>
            <p>第 2 轮要求脱敏，第 19 轮旧表要求明文。请明确本次范围。</p>
            <div class="actions"><Button variant="outline" size="xs" @click="open(19)">看旧表</Button><Button size="xs" @click="resolve(false)">确认脱敏</Button><Button size="xs" variant="outline" @click="resolve(true)">排除手机号处理</Button></div>
          </div>
          <div v-else-if="scene==='conflict'&&!isDone" class="line resolved"><b>{{excluded?'已排除手机号处理':'已确认脱敏'}}</b><Button size="xs" variant="ghost" @click="conflict=true;draft[1]='只导出勾选项。手机号规则待核对。'">重新选择</Button></div>
          <p class="fine" v-if="manual">仅用本机记录预填，未调用模型。请核实来源并补齐下一步。</p>
          <SummaryFields :text="isDone?saved:draft" :readonly="isDone||mode==='stale'" :hidden-source="deleted" :conflict="conflict" :resolved="scene==='conflict'&&!conflict" :late="late&&mode!=='stale'" :manual="manual" @update="(i,v)=>draft[i]=v" @source="open"/>
        </template>
      </div>
      <footer v-if="isEditing" class="panel-foot">
        <div class="line fine"><span v-if="invalid" class="error" role="alert"><CircleAlert/>{{invalid}}</span>
          <span v-else><ShieldCheck/> 不继承批准，不自动发送草稿</span><span>{{limit}} / 8,000</span>
        </div>
        <div class="actions">
          <Button variant="outline" size="sm" @click="open(-4)">放弃草稿</Button>
          <Button v-if="mode==='stale'" size="sm" @click="populate()"><RotateCw/>重新生成</Button>
          <Button v-else size="sm" :disabled="Boolean(invalid)" @click="finish">确认并开新话题 <ArrowRight/></Button>
        </div>
      </footer>
      <footer v-else-if="isDone" class="panel-foot">
        <Button variant="outline" size="sm" @click="open(0)"><BookOpen/> 核对恢复依据</Button>
      </footer>
    </section>
    <SourceDialog :selected="selected" :evidence="currentRows" :host="host" :child="child" :done="isDone" :manual="manual" :deleted="deleted" :late="late&&mode!=='stale'" :cold="scene==='cold'" @select="open" @close="selected=null"/>
  </div>
</template>

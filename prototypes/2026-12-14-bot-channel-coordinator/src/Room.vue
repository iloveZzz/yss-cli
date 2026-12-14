<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ArrowLeft, ArrowRight, Check, CircleCheck, CircleDot, FileText, FolderOpen, ListChecks, LockKeyhole, MessageCircle, Paperclip, Pause, Play, Route, SendHorizontal, ShieldCheck, Star, UsersRound, X } from '@lucide/vue'
import { Button } from './components/ui/button'
import { Card } from './components/ui/card'
import { Textarea } from './components/ui/textarea'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './components/ui/dialog'
import Identity from './Identity.vue'
import Pick from './Pick.vue'
import Glyph from './Glyph.vue'
import { auditDocs, back, change, channels, direct, docs, flow, front, inherit, lead, log, material, names, none, projects, question, release, reused, spec, test, type Starter } from './scenarios'

const props = defineProps<{index: number; leader: string; reply: string; legacy: boolean; main: string; overrides: Record<string,string>; starter?: Starter}>()
defineEmits<{back: []}>()
const channel = channels[props.index]
const reply = ref(props.reply)
const host = ref(props.leader), project = ref(props.main), members = ref([...new Set([props.leader, ...channel.people])])
const file = [material,release,change][props.index]
const ambiguous = '我想继续上次那个问题。'
const preset = ref(props.starter)
const text = ref(preset.value?.text || ''), chosen = ref(preset.value?.people.slice() || [])
const special = ref(''), modal = ref(''), candidate = ref(projects[0]), successor = ref(host.value)
const feed = ref<HTMLElement>()
const questions = ref<{by: string; text: string}[]>([])
const note = ref('')
const editor = () => document.querySelector<HTMLTextAreaElement>('.compose textarea')
const taskTitle = ref<HTMLElement>()
const trackingTitle = ref<HTMLElement>()
let afterClose: 'task' | 'message' | 'settings' | null = null
function focusTask() {
  nextTick(() => {
    const target = current.value ? taskTitle.value : trackingTitle.value
    target?.focus({preventScroll:true})
    target?.scrollIntoView({block:'nearest'})
  })
}
function closeDialog(where: NonNullable<typeof afterClose>) {
  afterClose = where
  modal.value = ''
}
function restoreFocus(event: Event) {
  const target = afterClose
  afterClose = null
  if (!target) return
  event.preventDefault()
  nextTick(() => {
    if (target === 'message') editor()?.focus()
    else if (target === 'task') focusTask()
    else document.querySelector<HTMLElement>('.roomhead h1')?.focus()
  })
}
// The next action can occupy the exact position of the previous button.
function guardRepeatedAction(event: MouseEvent | KeyboardEvent) {
  if (!(event.target instanceof Element) || !event.target.closest('[data-slot="button"]')) return
  const repeated = event instanceof MouseEvent
    ? event.detail > 1
    : event.repeat && (event.key === 'Enter' || event.key === ' ')
  if (!repeated) return
  event.preventDefault()
  event.stopPropagation()
}
function shortcut(event: KeyboardEvent) {
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (!event.repeat) send()
}
function memberRole(p: string) {
  const info = []
  if (p===host.value) info.push('新事项主持 · 协调只读')
  if (p===reply.value) info.push('默认答复')
  if (channel.people.includes(p)) info.push(actual(p,project.value))
  else if (p!==host.value) info.push('仅协调核对 · 只读')
  return info.join(' / ')
}
const configNote = ref('')
const quick = computed(() => props.index === 0
  ? [['确认后再开发', flow], ['普通问答', question], ['查后端', direct], ['只读改派', auditDocs], ['日志里的 @', log], ['归属不明',ambiguous]]
  : [['普通问答', '请概括所附材料。'], ['归属不明', ambiguous]])
type Phase = 'rules'|'binding'|'auth'|'coding'|'verify'|'stale'|'sign'|'done'|'read'|'next'|'unknown'|'held'|'switch'
type Matter = {
  id: number; title: string; host: string; phase: Phase; people: string[]; scope: string; text: string
  kind: 'flow'|'starter'|'read'|'explain'|'legacy'; result: string; history: string[]; paused: boolean
  approved: string[]; received: string[]; returned: string[]; stopWriting: boolean; pinned: boolean; reassigned: boolean
}
const matters = ref<Matter[]>([])
function add(kind: Matter['kind'], title: string, stage: Phase, who: string[], result: string, input: string) {
  const id = matters.value.length + 1
  matters.value.push({id, title, host: host.value, phase: stage, people: [...who], scope: project.value, text: input,
    kind, result, history: [], paused: false, approved: [], received: [], returned: [], stopWriting: false, pinned: chosen.value.length > 0, reassigned: false})
  active.value = id
}
const active = ref(0)
const current = computed(() => matters.value.find(m => m.id===active.value))
if (props.legacy) {
  add('legacy','退款影响核查','read',[back,front],'已整理两侧影响及缺口。','请核对退款影响，汇总两端材料。')
  add('legacy','支付记录复核','read',[spec,test],'已核对清单。','核对本次提交的支付记录。')
  active.value = 1
}
const steps: Record<Phase,string> = {
  rules: '等你确认规则', binding:'待核对工程', auth:'待分别授权', coding:'开发进行中', verify:'待独立复验',
  stale:'证据已过期',sign:'待用户签收',done:'已完成',read:'核对材料中',next:'等待后续回报',
  unknown:'执行结果未知',held:'等待你决定',switch:'已改派余项',
}
const descriptions: Record<Phase,string> = {
  rules:'仅未发货订单可退款，已发货返回 409。前后端尚未启动，确认规则不授予写权限。',
  binding:'继续需要工程访问。保留本话题及其他事项原有范围，取消后仍可讨论。',
  auth:'只授权当前规则 v1 所需的修改。各自获准后才能启动，对方不随之获权。',
  coding:'两端已分别获准。独立复验须等两端当前版本的有效回报。',
  verify:'两端已完成。测试仅获准在此次核对范围内独立复验，需交回与版本一致的记录。',
  stale:'测试回报对应旧前端 F1，与当前 F2 不符。保留两端成果，只补前端相关验证。',
  sign:'测试已按 F2 与 B2 验证未发货、已发货两个分支。写入待你签收。',
  done:'本次工作已报结。过程和证据仍可在此查看。',
  read:'仅核对随附材料。已接受字段清单，等待金额核对。',
  next:'首份结果已核实，后续成员按各自职责处理。',
  unknown:'未核实原结果，暂停改派和重试。先查原始执行记录。',
  held:'被点名的成员拒绝了剩余工作。保留已采纳部分，等待你决定是否换人。',
  switch:'已保留字段清单，仅将剩余金额核对交给同频道有权阅读材料的成员。',
}
function actual(p: string, main: string) {
  if (main===none) return docs
  const override = props.overrides[p]
  if (override && override!==inherit) return override
  return p===front ? projects[1] : main
}
const draft = computed(() => text.value.trim())
// 只为固定的工程查询演示读权限，编辑后的文字不能沿用原请求的授权入口。
const needsMatter = computed(() => [ambiguous,'继续','继续。','继续上次的问题'].includes(draft.value))
const backendCheck = computed(() => props.index===0 && /^只查后端退款接口为什么报错[。?？]?$/.test(draft.value))
const materialsOnly = computed(() => props.index===0 && /^只查后端/.test(draft.value) && /材料|附件|不读工程|不要读工程/.test(draft.value))
const route = computed(() => {
  const t = draft.value
  if (!t) return {type:'empty', who:'', why:'选择示例或输入消息'}
  if (needsMatter.value) return {type:'ask',who:'',why:'先确定原事项 · 点名不会改变归属'}
  if (chosen.value.length===1) return {type:'single',who:chosen.value[0],why:'明确点名 · 仅交给该成员'}
  if (chosen.value.length>1) return {type:'group',who:host.value,why:'多人分工 · 由协调员统一跟进'}
  if (t===log || t===question || t==='请概括所附材料。' || /^(请)?(解释|概括|什么是)/.test(t))
    return {type:'chat',who:reply.value,why:'普通问答 · 不新建事项'}
  if (materialsOnly.value) return {type:'single',who:back,why:'唯一专业匹配 · 仅本次材料'}
  if (backendCheck.value) return {type:'lookup',who:back,why:'唯一专业匹配 · '+(project.value===none?'需要核对工程':actual(back,project.value))}
  if (t===flow || t===auditDocs || /协调|组织|分工|前后端|跟进/.test(t))
    return {type:'group',who:host.value,why:'协作事项 · 先核对目标和依赖'}
  if (/是什么|什么意思/.test(t)) return {type:'chat',who:reply.value,why:'普通问答 · 不新建事项'}
  return {type:'ask',who:'',why:'需要澄清 · 暂不派工'}
})
function fill(value: string, item?: Starter) {
  text.value = value
  preset.value = item
  chosen.value = item ? [...item.people] : []
  note.value = ''
  special.value = ''
}
function toggle(p: string) {
  chosen.value = chosen.value.includes(p) ? chosen.value.filter(n=>n!==p) : [...chosen.value,p]
  note.value = ''
}
function say(by: string, message: string) { questions.value.push({by,text:message}) }
function clear() {
  fill('')
  nextTick(() => {
    if (feed.value) feed.value.scrollTop = feed.value.scrollHeight
    if (afterClose) return
    if (current.value) focusTask()
    else editor()?.focus()
  })
}
function send() {
  const t = draft.value, r = route.value, picks = chosen.value
  if (!t || modal.value) return
  note.value = ''
  if (needsMatter.value) {
    note.value = matters.value.length
      ? '要继续哪件事？请先选一件查看进度。原文与点名仍保留，尚未派工。'
      : '当前没有可续办的事项。请说明新的目标或单独提问，尚未派工。'
    return
  }
  if (r.type==='ask') {
    note.value = '请说明要处理的事项、所需结果或接手成员。保留草稿，尚未派工。'
    return
  }
  if (preset.value?.text===t && !picks.includes(preset.value.people[0])) {
    note.value = '缺少首步负责人“'+preset.value.people[0]+'”。请重新选中该成员，或改写请求说明新的分工，尚未派工。'
    return
  }
  if (r.type==='single' && (t===flow || /开发|修改|执行|写入|上线/.test(t))) {
    note.value = '仅点名 '+r.who+'。请明确该成员这一份工作与执行条件。当前没有启动或增加其他人。'
    return
  }
  if (t===flow && (props.index!==0 || (picks.length>0 && (!channel.people.every(p=>picks.includes(p)) || picks.length!==channel.people.length)))) {
    note.value = '指定人选与规则、开发、测试三个阶段不一致。请核对名单，或取消指定后按分工推进。'
    return
  }
  if (backendCheck.value && r.type==='single' && r.who!==back) {
    note.value = '选中的成员与后端核查不匹配。请确认接手人。'
    return
  }
  if ((backendCheck.value && r.type==='single') || r.type==='lookup') {
    if (project.value!==none) {
      modal.value='direct'
      return
    }
    modal.value='direct'
    candidate.value=projects[0]
    return
  }
  if (r.type==='chat' || r.type==='single') {
    active.value=0
    say('你',t)
    say(r.who,materialsOnly.value ? '仅根据所附材料，错误码 409 对应订单进入发货流程。未读取工程。' :
      t===log ? '这是日志中的文字，没有新增成员选择或派工。' :
      t===question ? '所附规则 v1 仅允许未发货订单退款，已进入发货流程时返回 409。' :
      '仅由我接手本次消息。可见材料为“'+file+'” 未访问工程。')
    clear()
    return
  }
  if (picks.length>1 && [question,log,'请概括所附材料。'].includes(t)) {
    add('explain','材料分工解读','read',picks,'已分别核对材料中的事实与适用边界，未读取工程。',t)
    record(names[picks[0]]+'提取资料中的事实，其余指定成员分别核对本专业适用范围。')
  } else if (t===flow) {
    add('flow','退款规则与开发验收','rules',channel.people,'退款规则 v1 已实现。前端 F2、后端 B2、测试 T2 相互对应，两个分支复验通过。',t)
    record('Spec 已按随附材料整理规则 v1，等待用户确认。')
  } else if (t===auditDocs && props.index===0) {
    if (picks.length && (picks.length!==2 || !picks.includes(spec) || !picks.includes(test))) {
      note.value = '本例由 Spec 和测试核对。请核对指定的两位成员，或取消指定后自动选择。'
      return
    }
    const reviewers = picks.length ? picks : [spec,test]
    add('read','退款材料核对','read',reviewers,'字段及金额已核对，依据为所附规则 v1 与联调记录。未读取工程。',t)
    record('字段清单已采纳。剩余金额核对由'+reviewers[0]+'负责。')
  } else if (preset.value && preset.value.text===t && picks.length>1
    && picks.every(p => preset.value!.people.includes(p))) {
    const result = picks.length===preset.value.people.length ? preset.value.result : '已汇总最终指定成员的只读意见。未选成员的职责不在本次核对范围内。'
    const ordered = preset.value.people.filter(p => picks.includes(p))
    add('starter',preset.value.title,'read',ordered,result,t)
    record('仅使用本次材料。先由'+ordered[0]+'核对，后续成员等首份结果。')
  } else {
    note.value = '由'+host.value+'先澄清预期结果和分工。演练仅模拟完整预设，修改后的草稿不会沿用原案例派工。'
    return
  }
  clear()
}
function record(event: string) {
  current.value?.history.push(event)
  nextTick(()=>{ if (feed.value) feed.value.scrollTop=feed.value.scrollHeight })
}
function controlWriting() {
  const m = current.value!
  m.stopWriting = !m.stopWriting
  record(m.stopWriting ? '用户已停写。禁止新写入，已启动的写入已请求停止，等待核实真实结果。' :
    '用户明确解除停写并要求继续。已核对原有回报，未授权部分仍须独立授权。')
}
function advance(phase: Phase, event: string) {
  if (!current.value) return
  current.value.phase = phase
  record(event)
}
function confirmRules() {
  const m = current.value!
  advance(m.scope===none?'binding':'auth','用户确认规则 v1，尚未授权修改。')
}
function bind() {
  const m = current.value!
  if (project.value===none) project.value=candidate.value
  m.scope=project.value
  advance('auth','仅本事项启用工程范围，主工程为'+project.value+'。原材料保留。')
  closeDialog('task')
}
function readDirect() {
  if (project.value===none) project.value=candidate.value
  active.value=0
  say('你',draft.value)
  say(back,'只读核查 · '+actual(back,project.value)+'。示例接口在订单进入发货流程后返回 409，未改动代码。')
  closeDialog('message')
  clear()
}
function busy(m: Matter, p: string) {
  const target = actual(p,m.scope)
  return matters.value.some(other=>other.approved.some(worker=>
    !other.returned.includes(worker) && actual(worker,other.scope)===target))
}
function authorize(p: string) {
  const m = current.value!
  if (m.approved.includes(p) || m.paused || m.stopWriting || busy(m,p)) return
  m.approved.push(p)
  record('用户授权'+p+'修改'+actual(p,m.scope)+'中的退款功能。'+(m.host===p?'以专业身份直接处理，无自派。':'仅启动该份工作。'))
  if (m.approved.length===2) m.phase='coding'
}
// 接管期间仅收件。核实后的结果单独记录，交还主持不重置验收进度。
function verifyReturns(m: Matter) {
  if (m.paused) return
  for (const p of m.received) {
    if (m.returned.includes(p)) continue
    m.returned.push(p)
    record(names[p]+' '+(p===front?'F2':'B2')+' 已核实。'+(m.stopWriting?'本次写入在收到停止请求前已完成。':''))
  }
  if (m.phase==='coding' && m.returned.length===2) m.phase='verify'
}
function receipt(p: string) {
  const m = current.value!
  if (!m.approved.includes(p) || m.received.includes(p)) return
  m.received.push(p)
  record(names[p]+'已回报 '+(p===front?'F2':'B2')+'。'+(m.paused?'接管中，仅收件，待核实。':''))
  verifyReturns(m)
}
function takeover() {
  const m = current.value!
  m.paused=!m.paused
  record(m.paused?'用户接管，暂停新增启动，保留在途回报。':'用户交还主持，复核依赖、授权与收件记录。')
  if (!m.paused) verifyReturns(m)
}
function reassign(m: Matter) {
  m.reassigned = true
  advance('switch',(m.pinned?'用户指定':m.people[0]+'拒绝剩余金额核对。自动改由')+
    m.people[1]+'接手金额，已复核材料读权。保留原字段清单，不重复核对。')
}
function refuse() {
  const m = current.value!
  if (m.pinned) advance('held',m.people[0]+'拒绝余项，没有自动改派。')
  else reassign(m)
}
function finish() {
  const m = current.value!
  advance('done',m.kind==='flow'?'用户签收本次修改。':'已核实结果，按只读条件汇总。')
}
function changeLead() {
  if (modal.value==='reply') {
    reply.value=successor.value
    configNote.value='普通问答改由'+reply.value+'接手。协调员和在办事项保持不变。'
    closeDialog('settings')
    return
  }
  if (!members.value.includes(successor.value)) members.value.push(successor.value)
  if (modal.value==='transfer') {
    const m = current.value!
    record('用户明确移交，'+m.host+' → '+successor.value+'。原有回执保留，授权不转移。')
    m.host=successor.value
  } else {
    host.value=successor.value
    configNote.value='新事项由'+host.value+'主持。已有事项保留原主持。'
  }
  closeDialog(modal.value==='transfer'?'task':'settings')
}
function taskState(m: Matter, person: string, i: number) {
  if (m.phase==='done' && m.reassigned) return i===0?'字段已采纳':'金额已核实'
  if (m.phase==='done') return '已核实'
  if (m.kind==='flow') {
    if (person===spec) return '规则 v1 已提交'
    if (person===test) return m.phase==='sign'?'通过 · T2':m.phase==='stale'?'待定向复验':m.phase==='verify'?'独立复验中':'等前后端'
    if (m.returned.includes(person)) return person===front?'已核实 · F2':'已核实 · B2'
    if (m.received.includes(person)) return '已收件'
    if (m.approved.includes(person)) return '执行中'
    return m.phase==='rules'?'等用户确认':m.phase==='binding'?'等核对工程':m.stopWriting?'停写中':'未授权'
  }
  if (m.kind==='read') {
    if (i===0) return m.phase==='unknown'?'结果未知':m.phase==='read'?'金额核对中':'仅字段已采纳'
    return m.reassigned && i===1?'已接手金额':'参与核对'
  }
  if (m.kind==='starter' && m.phase==='read' && i>0) return '等首份结果'
  return m.phase==='next' && i===0?'已核实':'只读核对中'
}
function scopeFor(p: string, m: Matter) {
  if (m.kind!=='flow'||p===spec||m.scope===none) return docs
  if (p===test) return '独立验收 · 两端成果'
  return actual(p,m.scope)+' · '+(props.overrides[p] && props.overrides[p]!==inherit?'频道指定':p===front?'助手默认':'主工程')
}
function viewMatter(id: number) {
  active.value=id
  note.value=''
  focusTask()
}
watch(active,()=>{
  note.value=''
  nextTick(()=>{ if(feed.value) feed.value.scrollTop=feed.value.scrollHeight })
})
watch(note, value => {
  if (!value || modal.value) return
  nextTick(() => {
    editor()?.focus()
    document.querySelector<HTMLElement>('.clarify, #draft-error:last-child')?.scrollIntoView({block:'nearest'})
  })
})
watch(() => [active.value,current.value?.phase,current.value?.received.length,current.value?.stopWriting], () => {
  if (modal.value || afterClose) return
  // Keep focus when an action removes its trigger.
  nextTick(()=>{
    if (document.activeElement===document.body) {
      if (current.value) focusTask()
      else editor()?.focus()
    }
  })
})
</script>

<template>
  <main class="room">
    <div class="between wrap roomhead">
      <div class="row">
        <Button size="icon" variant="ghost" aria-label="返回场景库" @click="$emit('back')"><ArrowLeft/></Button>
        <Glyph :icon="channel.icon"/><div><h1 tabindex="-1">{{ legacy?'原有研发频道':channel.name }}</h1>
          <p>{{ members.length }} 位成员 · {{project===none?'未绑定工程':project}} · {{index===2?'全程只读':'话题 01'}}</p></div>
      </div>
      <div class="row wrap"><Button variant="outline" @click="successor=reply;modal='reply'"><Star class="gold"/>答复 · {{ names[reply] }}<span class="sub">更换</span></Button>
        <Button variant="outline" @click="successor=host;modal='lead'"><Route/>协调 · {{names[host]}}<span class="sub">更换</span></Button>
      </div>
    </div>
    <div v-if="configNote || (legacy && host===spec)" class="notice between wrap" role="status">
      <span>{{configNote||'沿用原默认助手兼任协调员，既有事项仍由原主持跟进。'}}</span>
      <Button v-if="legacy && !members.includes(lead) && host===spec" variant="outline" @click="successor=lead;modal='lead'">一键增配</Button>
    </div>
    <section class="sheet workspace">
      <article class="conversation">
        <div class="between wrap channelbar">
          <h2><MessageCircle/>频道消息</h2>
          <span class="sub">{{project===none?'仅使用本次材料':'按事项核对访问范围'}}</span>
        </div>
        <div ref="feed" class="feed" aria-live="polite">
          <div v-if="!questions.length && !current" class="welcome">
            <Identity :person="host"/>
            <h2>{{names[host]}}负责跟进协作事项</h2>
            <p>可以直接提问，也可以请我安排多位成员协作。</p>
            <Button v-for="item in channel.starters" :key="item.title" variant="outline" class="start" @click="fill(item.text,item)"><FileText/>{{item.title}}<ArrowRight/></Button>
          </div>
          <div v-for="(q,i) in questions" :key="i" :class="['message',{'mine':q.by==='你'}]">
            <Identity v-if="q.by!=='你'" :person="q.by"/><div><b>{{q.by}}</b><p>{{q.text}}</p></div>
          </div>
          <template v-if="current">
            <div class="message mine"><div><b>你 · 事项 {{ current.id }}</b><p>{{current.text}}</p></div></div>
            <div class="message">
              <Identity :person="current.host"/><div>
                <b>{{current.host}} · 事项主持</b>
                <p>{{current.kind==='flow'?'先核对规则，再分别授权开发，最后由测试复验。':current.kind==='starter'?'我会先核实首份材料，再安排后续核对。':'仅使用随附材料，按分工汇总回报。'}}</p>
              </div>
            </div>
            <div class="events">
              <div v-for="(event,i) in current.history" :key="i"><CircleCheck/>{{event}}</div>
            </div>
            <Card v-if="current.phase==='done'" class="result"><h3><CircleCheck/>统一汇报 · {{names[current.host]}}</h3><p>{{current.result}}</p><small>依据 · {{current.kind==='flow'?'规则 v1 / 前端 F2 / 后端 B2 / 独立复验 T2':file}}</small></Card>
          </template>
        </div>
        <div class="compose">
          <div class="row wrap quick">
            <span>试一试</span>
            <Button v-for="[label,v] in quick" :key="label" variant="outline" size="sm" @click="fill(v)">{{ label }}</Button>
            <Button variant="ghost" size="sm" @click="modal='starters'">起步案例</Button>
          </div>
          <div class="inputbox">
            <div class="row wrap people" role="group" aria-label="指定成员">
              <span class="row"><UsersRound/>指定成员</span>
              <Button v-for="p in members" :key="p" size="sm" variant="ghost" :aria-pressed="chosen.includes(p)" @click="toggle(p)"><Check v-if="chosen.includes(p)"/>{{ names[p] }}</Button>
            </div>
            <Textarea :model-value="text" aria-label="频道消息" placeholder="向频道提问，或选择上方示例…" @update:model-value="v=>{text=String(v);note=''}" :aria-invalid="note?true:undefined" :aria-describedby="note?'draft-error route-preview':'route-preview'" @keydown="shortcut"/>
            <div class="file row"><Paperclip/>{{file}}</div>
            <div class="between wrap sendrow">
              <div id="route-preview" aria-live="polite"><b v-if="route.who" class="blue">{{ route.who }} · </b>{{route.why}}</div>
              <Button :disabled="!draft" @click="send"><SendHorizontal/>发送</Button>
            </div>
          </div>
          <p v-if="note" id="draft-error" class="warning" role="alert">{{note}}</p>
          <div v-if="note && needsMatter && matters.length" class="row wrap clarify">
            <Button v-for="m in matters" :key="m.id" size="sm" variant="outline" @click="viewMatter(m.id)">查看 #{{m.id}} {{m.title}}</Button>
          </div>
        </div>
      </article>
      <aside class="tracking" @click.capture="guardRepeatedAction" @keydown.capture="guardRepeatedAction">
        <div class="between wrap"><h2 ref="trackingTitle" tabindex="-1"><ListChecks/>协作事项 <span class="count">{{matters.length}}</span></h2>
          <Button v-if="current" size="sm" variant="ghost" @click="viewMatter(0)">回到频道</Button>
        </div>
        <div v-if="matters.length" class="switcher">
          <Button v-for="m in matters" :key="m.id" variant="outline" :aria-pressed="active===m.id" @click="viewMatter(m.id)">#{{m.id}} {{m.title}} · {{names[m.host]}}</Button>
        </div>
        <template v-if="!current">
          <div v-if="!matters.length" class="empty">
            <Route/><b>还没有协作事项</b>
            <p>普通问答直接回复。需要多人配合或持续跟进时，会在这里显示分工。</p>
          </div>
          <h3><UsersRound/>频道成员</h3>
          <div v-for="p in members" :key="p" class="row roster-row">
            <Identity :person="p"/><div><b>{{p}}</b><small>{{memberRole(p)}}</small></div>
            <Star v-if="p===reply" class="gold"/><Route v-if="p===host" class="blue"/>
          </div>
        </template>
        <template v-else>
          <div class="between wrap taskhead">
            <div><h3 ref="taskTitle" tabindex="-1" aria-describedby="matter-state">#{{current.id}} {{current.title}}</h3><p>主持 · {{current.host}}　{{current.kind==='flow' && current.scope!==none?current.scope:docs}}</p></div>
            <Button v-if="current.phase!=='done' && current.kind==='legacy'" size="sm" variant="outline" @click="successor=host;modal='transfer'">明确移交</Button>
          </div>
          <div v-for="(p,i) in current.people" :key="p" class="work">
            <Identity :person="p"/><div><b>{{names[p]}}{{p===current.host?(channel.people.includes(p)?' · 专业身份':' · 协调核对'):''}}</b><small>{{scopeFor(p,current)}}</small></div>
            <span :class="{'ok':taskState(current,p,i).includes('核实')}">{{ taskState(current,p,i) }}</span>
          </div>
          <Card :class="['decision',{warn:['stale','held','unknown'].includes(current.phase)}]" aria-live="polite">
            <div class="between wrap"><h3 id="matter-state"><CircleDot/>{{current.paused?'用户已接管':current.stopWriting && current.phase==='auth'?'新写入已暂停':steps[current.phase]}}</h3>
              <Button v-if="current.phase!=='done'" variant="ghost" size="sm" @click="takeover"><Play v-if="current.paused"/><Pause v-else/>{{current.paused?'交还主持':'接管'}}</Button>
            </div>
            <p>{{current.paused?'暂停新的自动动作。在途成果仍可收件，恢复后重新核对。':current.stopWriting && ['auth','coding'].includes(current.phase)?'更换授权或交还主持都不会解除停写。':current.kind!=='read' && current.phase==='read'?'已核对材料范围，等待首份只读结果。':descriptions[current.phase]}}</p>
            <template v-if="['auth','coding'].includes(current.phase)">
              <Button v-if="!current.stopWriting" variant="outline" @click="controlWriting"><LockKeyhole/>停止写入</Button>
              <template v-else>
                <p class="warning">新写入已暂停。{{current.returned.length===current.approved.length?'无待核实的写入。':'在途工作已请求停止，须核清原结果。'}}</p>
                <Button v-if="!current.paused && current.returned.length===current.approved.length" @click="controlWriting">解除停写并继续</Button>
              </template>
            </template>
            <template v-if="!current.paused">
              <Button v-if="current.phase==='rules'" @click="confirmRules">确认规则 v1<ArrowRight/></Button>
              <Button v-if="current.phase==='binding'" @click="candidate=project===none?projects[0]:project;modal='bind'"><FolderOpen/>{{project===none?'首次绑定工程':'核对本事项范围'}}</Button>
              <template v-if="current.phase==='auth' && !current.stopWriting">
                <template v-for="p in [front,back]" :key="p">
                  <p v-if="!current.approved.includes(p) && busy(current,p)" class="warning">{{names[p]}}正在等待 {{actual(p,current.scope)}} 的在途写入结束。</p>
                  <Button v-else-if="!current.approved.includes(p)" @click="special=p;modal='approve'">核对{{names[p]}}写入 · {{actual(p,current.scope)}}</Button>
                </template>
              </template>
              <template v-if="current.phase==='verify'">
                <Button @click="advance('sign','测试 T2 核对 F2、B2 两个分支通过。')">模拟收到有效复验</Button>
                <Button variant="outline" @click="advance('stale','测试回报使用旧前端 F1，不能签收。')">模拟收到旧版证据</Button>
              </template>
              <Button v-if="current.phase==='stale'" @click="advance('verify','仅请求补验前端 F2 相关分支。')">请求定向复验</Button>
              <Button v-if="current.phase==='sign'" @click="finish"><Check/>签收本次修改</Button>
              <template v-if="current.phase==='read'">
                <Button v-if="current.kind==='starter'" @click="advance('next','首份结果已核实，后续工作已启动。')">模拟首份回报</Button>
                <Button v-else @click="finish">模拟核对完成</Button>
                <template v-if="current.kind==='read'">
                  <Button variant="outline" @click="refuse">模拟成员拒绝余项</Button>
                  <Button variant="outline" @click="advance('unknown','回报中断，尚不清楚核对是否完成。')">模拟回报中断</Button>
                </template>
              </template>
              <Button v-if="current.phase==='unknown'" @click="advance('read','查明原成员仍在处理，不重复派工。')">核对原记录 · 仍在执行</Button>
              <Button v-if="current.phase==='held'" @click="reassign(current)">指定{{names[current.people[1]]}}接手余项</Button>
              <Button v-if="['next','switch'].includes(current.phase)" @click="finish">模拟收到剩余结果</Button>
              <Button v-if="current.phase==='done'" variant="outline" @click="viewMatter(0)">查看频道</Button>
            </template>
            <template v-for="p in [front,back]" :key="p">
              <Button v-if="current.approved.includes(p) && !current.received.includes(p)" variant="outline" @click="receipt(p)">模拟{{names[p]}}回报</Button>
            </template>
          </Card>
        </template>
      </aside>
    </section>
    <p class="footnote">演练使用固定案例。返回场景库会清空本次模拟对话和事项。</p>
    <Dialog :open="!!modal" @update:open="v=>{if(!v) modal=''}">
      <DialogContent class="popup" @click.capture="guardRepeatedAction" @keydown.capture="guardRepeatedAction" :show-close-button="false" @close-auto-focus="restoreFocus">
        <template v-if="modal==='lead'||modal==='transfer'">
          <DialogHeader><DialogTitle>{{modal==='lead'?'指定频道协调员':'移交当前事项'}}</DialogTitle>
            <DialogDescription>{{modal==='lead'?'仅影响新事项。默认答复和已有事项主持保持不变。':'仅移交所选事项，核对在途结果与范围。原授权不随移交转移。'}}</DialogDescription>
          </DialogHeader>
          <div v-if="modal==='transfer' && current" class="scope">
            <b>#{{current.id}} {{current.title}} · {{current.host}}主持</b><p>仅本次材料 · {{steps[current.phase]}} · 无待处理回执</p>
            <p>已安排 {{current.people.map(p=>names[p]).join('、')}} 核对，已用 2 次分工额度。移交不重复启动。</p>
          </div>
          <Pick v-model="successor" label="接手协调员" :options="modal==='lead'?[...new Set([lead,reused,...members])]:members"/>
          <p>{{members.includes(successor)?'已有成员 · 不新增席位':successor===lead?'新建专职协调员 · 只读':'复用已核对的协调助手 · 只读'}}</p>
          <DialogFooter><Button variant="outline" @click="modal=''">取消</Button><Button :disabled="successor===(modal==='lead'?host:current?.host)" @click="changeLead">{{modal==='lead'?'应用到新事项':'确认移交'}}</Button></DialogFooter>
        </template>
        <template v-else-if="modal==='reply'">
          <DialogHeader><DialogTitle>指定默认答复助手</DialogTitle>
            <DialogDescription>用于之后未点名的普通问题。频道协调员和每件事的主持保持不变。</DialogDescription>
          </DialogHeader>
          <Pick v-model="successor" label="默认答复助手" :options="members"/>
          <DialogFooter><Button variant="outline" @click="modal=''">取消</Button>
            <Button :disabled="successor===reply" @click="changeLead">应用到普通问答</Button>
          </DialogFooter>
        </template>
        <template v-else-if="modal==='bind'||modal==='direct'">
          <DialogHeader><DialogTitle>{{project===none?'在原话题首次绑定工程':'核对本次工程范围'}}</DialogTitle>
            <DialogDescription>只继续下列请求，保留原材料。其他事项不获得访问权，绑定后本话题不可更换主工程。</DialogDescription>
          </DialogHeader>
          <h3>{{modal==='direct'?draft:'#'+current?.id+' '+current?.title}}</h3>
          <Pick v-if="project===none" v-model="candidate" label="选择主工程" :options="projects"/><p v-else>主工程 · {{project}}</p>
          <div class="scope">
            <p v-for="p in (modal==='direct'?[back]:[front,back])" :key="p">{{p}} · {{actual(p,project===none?candidate:project)}} · {{modal==='direct'?'仅查接口':'写入待另行授权'}}</p>
          </div>
          <DialogFooter><Button variant="outline" @click="modal=''">取消</Button><Button @click="modal==='direct'?readDirect():bind()">{{modal==='direct'?(project===none?'绑定并允许本次只读':'允许本次只读'):'确认范围并继续'}}</Button></DialogFooter>
        </template>
        <template v-else-if="modal==='approve' && current">
          <DialogHeader><DialogTitle>核对{{names[special]}}写入</DialogTitle><DialogDescription>仅限本事项、规则 v1 和下列工程。其他成员需分别授权。</DialogDescription></DialogHeader>
          <div class="scope"><b>#{{current.id}} {{current.title}}</b><p>{{special}} · 专业执行</p><p>{{actual(special,current.scope)}} · {{special===front?'退款页面与错误提示':'退款接口与状态判断'}}</p>
            <p v-if="current.host===special">当前成员兼任主持。由你授权该专业份额，不另行自派。</p>
          </div>
          <DialogFooter><Button variant="outline" @click="modal=''">暂不授权</Button><Button @click="authorize(special);closeDialog('task')"><ShieldCheck/>允许本次修改</Button></DialogFooter>
        </template>
        <template v-else-if="modal==='starters'">
          <DialogHeader><DialogTitle>起步案例</DialogTitle><DialogDescription>填入可编辑草稿并显示指定成员，发送前不启动。</DialogDescription></DialogHeader>
          <Button v-for="item in channel.starters" :key="item.title" variant="outline" class="sample" @click="fill(item.text,item);closeDialog('message')"><span><b>{{ item.title }}</b><small>{{ item.text }}</small></span><ArrowRight/></Button>
        </template>
        <DialogClose as-child><Button class="popup-x" variant="ghost" size="icon" aria-label="关闭"><X/></Button></DialogClose>
      </DialogContent>
    </Dialog>
  </main>
</template>

<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import { ArrowRight, ArrowDown, Bot, Check, CircleCheck, ClipboardCheck, FileCheck2, FilePenLine, FolderOpen, GitPullRequestArrow, ListFilter, LockKeyhole, Pause, ShieldAlert, Tags } from '@lucide/vue'
import SourcePreview from '@/features/document-viewer/ui/SourcePreview.vue'
import { useRoute, useRouter } from 'vue-router'
import { setDocument } from './offline'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogTitle, DialogHeader, DialogDescription, DialogFooter } from '@/components/ui/dialog'
import { tagExample, type Model } from './useScenario'
const { model } = defineProps<{ model: Model }>()
const { s, area, count, total, pending, readonly, conflicted, hasDraft, act, navigate } = model
const route=useRoute()
const router=useRouter()
const clause=computed(()=>/^(FR|AC)-/.test(String(route.query.focus||''))?String(route.query.focus):undefined)
watchEffect(()=>{
  if(area.value!=='scope') return
  const sections=model.rules.value.map(r=>'## '+r.id+' '+r.title+'\n\n'+r.body)
  const ac=model.objective.value.map((t,i)=>'### AC-'+String(i+1).padStart(2,'0')+'\n\n'+t+'。')
  const manual=model.experiences.value.map((t,i)=>'### AC-'+(i+11)+'\n\n'+t+'，由'+(i?'产品':'业务')+'负责人体验签收。')
  setDocument(['# 患者管理',...sections,'## 验收标准',...ac,...manual].join('\n\n'))
})
const dialog = ref(false)
const checked = ref(false)
const focusTarget = ref<HTMLElement>()
const trigger = ref<InstanceType<typeof Button>>()

const exportPending = computed(() => s.value.missing.includes(8))
function closeFocus() {
  if (s.value.risk) trigger.value?.$el?.focus()
  else focusTarget.value?.focus()
}
function decide(expand: boolean) {
  if (expand && !checked.value) return
  act({type:expand?'expand':'keep'}); dialog.value=false
}
</script>

<template>
  <div :class="area==='scope'?'stack':'columns'">
    <div v-if="area==='content'" class="stack">
      <div class="line"><h2>待确认事项</h2><Badge variant="secondary">{{ s.risk?'待决定 1 项':'待决定 0 项' }}</Badge></div>
      <article v-if="s.risk" id="export-choice" tabindex="-1" class="panel decision">
        <div class="line"><span class="symbol warm"><ShieldAlert/></span><h2>{{ readonly?'等待负责人决定':'待你决定' }}</h2>
          <Badge class="amber">权限扩大</Badge><span class="push"></span><small>FR-06 · 数据导出</small>
        </div>
        <h3>主管可以导出全组患者吗？</h3>
        <p>导出文件会包含其他成员负责的患者。只需确认新增的数据范围。</p>
        <div class="diff">
          <div><small>当前 · V{{ s.version }}</small><b>仅本人负责的患者</b></div>
          <ArrowRight/><div><small>本次要求</small><b>本人及同组成员负责的患者</b></div>
        </div>
        <div class="line"><span class="muted">影响导出验收 AC-09、10</span><span class="push"></span>
          <Button v-if="!readonly && !conflicted" ref="trigger" @click="checked=false; dialog=true">查看影响并决定<ArrowRight/></Button>
        </div>
      </article>
      <article v-else class="panel" tabindex="-1" id="decision-done" ref="focusTarget">
        <div class="panel-title"><CircleCheck class="okay"/><h2>暂无待决定事项</h2></div>
        <div class="task"><h3>{{s.exportIn?s.team?'已采用主管导出本组患者':'维持仅本人负责范围':'导出未纳入本次范围'}}</h3>
          <p>{{exportPending?'原任务留在旧版本。只需重新核验 AC-09、AC-10。':s.started?'本轮按已采用的规则继续。':'核对列表和编辑的范围及验收后再采用。'}}</p>
          <div class="line pad-top"><Button @click="navigate(s.started?'checks':'scope')">{{s.started?'查看本轮验收':'核对首次采用范围'}}</Button><Button variant="outline" @click="navigate('history')">查看决定记录</Button></div>
        </div>
      </article>
      <article class="panel">
        <div class="panel-title"><FileCheck2/><h2>本轮范围</h2><span class="push"/><Button variant="link" @click="navigate('scope')">查看规格<ArrowRight/></Button></div>
        <div class="entry"><div class="fill"><h3>患者列表与编辑</h3><p>{{s.tag?'更换标签保留位置，清空后回焦，提交时校验必填。':'按可见范围查询，可以修改标签，提交时校验必填。'}}</p></div><Badge class="blue">{{s.version?'已采用':'拟采用'}}</Badge></div>
        <div v-if="s.exportIn" class="entry"><div class="fill"><h3>数据导出</h3><p>{{s.team?'允许主管导出本组患者的编号和标签，跨组拒绝。':'只能导出本人负责的患者编号和标签。'}}</p></div><Badge class="blue">已采用</Badge></div>
      </article>
    </div>
    <div v-else-if="area==='scope'" class="stack">
      <article v-if="!s.started" class="panel decision">
        <div class="line"><span class="symbol"><FolderOpen/></span><h2>{{ s.version?'首次范围已采用':'首次采用' }}</h2></div>
        <h3>{{ s.version?'已采用列表与编辑，尚未开轮':'先确定已经说清的范围' }}</h3>
        <p>列表和编辑已对齐 8 项客观验收、2 项体验及相应原型。导出不在本次范围内，采用本身不会启动研发。</p>
        <div v-if="!readonly && !conflicted" class="line pad-top">
          <Button variant="outline" @click="navigate('checks')">查看明细</Button>
          <Button v-if="!s.version" @click="act({type:'adopt'})">采用列表与编辑</Button>
          <Button v-else id="start-round" @click="act({type:'start'})">模拟已获研发授权并开轮</Button>
          <Button v-if="!hasDraft" variant="outline" @click="navigate('draft','idea')">新建草稿</Button>
        </div>
      </article>
      <article v-else-if="s.closed" class="panel decision">
        <div class="line"><span class="symbol" :class="s.lost?'warm':'mint'"><CircleCheck/></span><h2>{{ s.lost?'原结案保留，证据待复核':'本轮已完成' }}</h2></div>
        <h3>{{ s.lost?'AC-01 不能继续计为有效通过':'指定测试环境已验收' }}</h3>
        <p>{{ s.lost?'已保留原凭证与结论，核对期间不会恢复写入。':'原范围、采用版本和验收结果均已保留。新想法不改变本轮结论。' }}</p>
        <Button class="pad-top" variant="outline" @click="navigate('checks',s.lost?'objective-title':'checks-title')">{{ s.lost?'核对证据':'查看验收结果' }}<ArrowRight/></Button>
      </article>
      <div class="notice line" id="adopted" tabindex="-1">
        <span>正文可读 · {{s.version?'采用版 V'+s.version:'拟采用范围'}}</span>
        <span class="push"/><Button v-if="!readonly&&hasDraft" variant="link" @click="navigate('draft','idea')">查看草稿</Button>
        <Button variant="link" @click="navigate('clauses')">规则与验收<ArrowRight/></Button>
      </div>
      <section v-if="s.started && !s.closed && !readonly && !conflicted && !s.tag" class="request">
        <div class="line"><GitPullRequestArrow/><b>模拟负责人的明确指令</b></div>
        <p>“这轮给标签加清空按钮，清空后回焦，提交时仍校验必填。”</p>
        <Button variant="outline" :disabled="s.unknown" @click="act({type:'tag'})">发出指令并纳入本轮</Button>
        <small v-if="s.unknown">先核对标签依赖</small>
      </section>
      <SourcePreview spec-id="patient" source-path="docs/spec/patient.md" :refresh-key="s.version"
        :clause="clause" @clear-clause="router.replace({query:{...route.query,focus:undefined}})"/>
    </div>
    <div v-else class="stack">
      <article v-if="s.started && !s.closed" class="panel">
        <div class="panel-title"><span class="symbol violet"><Bot/></span><h2>Bot 任务</h2><span class="push"></span><small>本轮影响</small></div>
        <div class="task" id="tag-dependencies" tabindex="-1">
          <div class="line"><h3>标签交互</h3><span class="push"></span><Badge :class="s.unknown||s.missing.includes(7)?'amber':'green'">{{ s.unknown?'待核对':s.missing.includes(7)?'待补验':'可继续' }}</Badge></div>
          <p>{{ s.unknown?'共用依赖尚未核清，暂停相关写入。':s.missing.includes(7)?s.tag?'旧任务暂停。按新规则补验必填校验与回焦。':'待补齐标签实测。':'材料、依赖和授权有效，独立执行。' }}</p>
        </div>
        <div v-if="s.exportIn" class="task">
          <div class="line"><h3>导出权限</h3><span class="push"></span><Badge :class="exportPending||s.risk?'amber':'green'"><Pause v-if="exportPending"/>{{ exportPending?'旧任务暂停':s.risk?'等决定':'已核实' }}</Badge></div>
          <p>{{ s.risk?'在决定前不扩大可见范围。':exportPending?'原结果留在旧版。只需复验两项导出行为。':'已核对当前权限范围及候选。' }}</p>
        </div>
        <div v-if="!readonly && !conflicted" class="entry"><Button variant="outline" @click="act({type:'unknown'})">{{ s.unknown?'模拟依赖已核清':'模拟标签依赖不明' }}</Button></div>
      </article>
      <div v-else class="panel blank">{{s.closed?'本轮已结案，原任务只供查阅。':'尚未开轮，没有派发任务。'}}<Button variant="outline" @click="navigate('scope')">返回规格</Button></div>
      <div v-if="s.started" class="panel">
        <div class="panel-title"><h2>任务依据</h2></div>
        <div class="task"><h3>第 1 轮 · 采用版 V{{ s.version }}</h3><p>同一轮次、原步骤仍有效、原材料可核实且权限未变，才允许独立任务继续。旧结果始终归原版本。</p></div>
      </div>
    </div>
    <aside v-if="area!=='scope'" class="stack">
      <article class="panel"><div class="panel-title"><ClipboardCheck/><h2>本轮影响</h2></div>
        <div class="task">
          <h3>{{s.started?'有效通过 '+count+' / '+total+' 项':'拟采用 8 项实测和 2 项体验'}}</h3>
          <p v-if="s.risk">仅导出范围待决定，当前授权保持不变。</p>
          <p v-if="s.started">{{s.unknown?'标签依赖待核对，暂停相关写入。':s.closed?'原结案保留。':s.missing.includes(7)?'标签规则待补验。':'标签任务独立，原材料与权限可核对。'}}</p>
          <p v-if="s.started&&pending">{{pending}} 项体验等待指定验收人签收。</p>
          <div class="line pad-top">
            <Button variant="outline" v-if="s.risk&&area!=='content'" @click="navigate('content','export-choice')">查看待决定事项</Button>
            <Button variant="outline" v-if="area!=='delivery'&&s.started" @click="navigate('delivery')">查看 Bot 任务</Button>
            <Button variant="link" v-if="s.started&&!s.closed" @click="navigate('checks')">本轮验收<ArrowRight/></Button>
          </div>
        </div>
      </article>
      <article v-if="!readonly && area==='content'" class="panel"><div class="panel-title"><FilePenLine/><h2>个人草稿</h2><span class="push"/><Button variant="link" @click="navigate('draft','idea')">{{hasDraft?'查看草稿':'新建草稿'}}</Button></div>
        <div class="task"><p class="clip">{{s.draft || (s.tagDraft?tagExample:'还没有个人草稿。')}}</p><p>仅本人可见，不计入本轮待办。</p></div>
      </article>
      <article class="panel recent">
        <div class="panel-title"><h2>最近记录</h2><span class="push"></span><Button variant="link" @click="navigate('history','history-title')">全部记录<ArrowRight/></Button></div>
        <div v-for="(log,i) in s.log.slice(0,2)" :key="i" class="recent-row"><small>{{ log[0] }}</small><p>{{ log[1] }}</p></div>
      </article>
    </aside>
    <Dialog v-model:open="dialog"><DialogContent @close-auto-focus.prevent="closeFocus">
      <DialogHeader><DialogTitle>确认主管导出的数据范围</DialogTitle><DialogDescription>患者管理 · 仅处理本次扩权，个人草稿不纳入。</DialogDescription></DialogHeader>
      <div class="impact"><h3>会新增哪些访问权限？</h3><p>主管可下载同组其他成员负责的患者编号和标签。文件下载后可离线留存。其他组、姓名及联系方式仍排除在外。</p></div>
      <p>旧导出任务将暂停，AC-09、10 待复验。{{ s.unknown?'标签仍需核对自身依赖。':s.missing.includes(7)?'标签仍按自身要求补验。':'独立的标签任务继续。' }}本次不实际导出数据。</p>
      <p v-if="conflicted" role="alert">另一窗口已修改场景，请关闭后刷新。</p>
      <div class="agree"><Checkbox id="agree" v-model="checked" /><Label for="agree">我已核对本组范围、字段和文件可留存的后果</Label></div>
      <DialogFooter><Button variant="outline" :disabled="conflicted" @click="decide(false)">维持仅本人</Button>
        <Button :disabled="!checked || conflicted" @click="decide(true)"><Check/>确认并纳入本轮</Button></DialogFooter>
    </DialogContent></Dialog>
  </div>
</template>

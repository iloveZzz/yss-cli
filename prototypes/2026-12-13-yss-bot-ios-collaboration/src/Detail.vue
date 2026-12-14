<script setup lang="ts">
import { ref } from 'vue'
import { Button as B } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { ArrowRight, CornerDownRight, Check, ShieldCheck, ChevronRight, X, FileDiff, Fingerprint, Monitor, ImagePlus, CircleCheck, LockKeyhole, GitBranch, Send, RefreshCw, TriangleAlert, Layers, ExternalLink, Clock3 } from '@lucide/vue'
import { s, receipts, receipt, show, stop, members, chooseRange, preview, openJob, honey, mint, grape, lagoon, blue, status, tab, send, attach, removePhoto } from './model'
import example from '@mobile/art/felt/review-files.webp'
import windowArt from '@mobile/art/felt/review-window.webp'
const file=ref<HTMLInputElement>()
function filePicked(){
  attach(file.value?.files?.[0])
  if(file.value) file.value.value=''
}
function onPaste(e:ClipboardEvent){
  if(e.clipboardData?.files.length){e.preventDefault();attach(e.clipboardData.files[0])}
}
</script>
<template>
  <div v-if="s.scope===2&&s.job!==4" class="note"><Monitor/>临时查看办公室 · 返回后保留家中筛选</div>
  <div v-if="s.created&&[0,1].includes(s.job)" class="note"><LockKeyhole/>原话题已归档，以下为历史记录。</div>
  <div v-if="receipts.length" role="status" class="note success"><CircleCheck/>最新回执 · {{receipts[0]}}</div>
  <template v-if="s.job===0 && s.view===0">
    <div class="who row"><img :src="honey" alt=""><b>测试助手 · B</b><small>09:38</small><em class="auto">{{s.stopped.includes('B')?'已停止':s.answer?'已答复':'等你回答'}}</em></div>
    <div v-if="s.oldNotice" class="box">
      <small>办公室 · 导出 · 第 3 轮 · 卡片 Q-18 / v1</small>
      <h3>原通知 · 只读</h3><p>09:36 桌面已答复「不导出联系方式」。新问题 Q-19 仍待办理。</p>
      <B class="soft" @click="s.oldNotice=false">返回当前问题</B>
    </div>
    <div v-else-if="s.answer||s.stopped.includes('B')" class="box">
      <h3>{{s.answer?'答复已采用':'原轮已停止'}}</h3><p v-if="s.answer">{{s.answer}}</p>
      <p>{{s.stopped.includes('B')?'这组问题已关闭。':'办公室已受理 · 09:42，测试助手已继续验证。'}}</p>
      <B class="soft" @click="s.view=1">查看分工 <ArrowRight/></B>
    </div>
    <div v-else class="box">
      <h3>这次要导出哪些客户？</h3><p>范围会影响导出数量和验证方式。</p>
      <h4>1 · 导出范围</h4>
      <B v-for="(v,i) in ['仅导出勾选项','全部客户']" :key="v" :id="i===0?'range':undefined" class="option" :aria-pressed="s.range===v" @click="chooseRange(v)">
        <span class="radio"/>{{v}}<small class="auto">{{i?'需指定筛选范围':'当前 36 条'}}</small>
      </B>
      <template v-if="s.range==='全部客户'">
        <Label for="extra">筛选范围</Label>
        <Input id="extra" v-model="s.extra" placeholder="例如，本月跟进的客户" @input="s.problem=''"/>
      </template>
      <p class="small" v-if="s.invalid&&s.range!=='全部客户'">已移除不适用的筛选范围。文件格式仍可保留。</p>
      <h4>2 · 文件格式</h4>
      <div class="row split"><B v-for="(v,i) in ['Excel','CSV']" :key="v" :id="i===0?'format':undefined" class="option" :aria-pressed="s.format===v" @click="s.format=v;s.problem=''"><span class="radio"/>{{v}}</B></div>
      <p role="alert" v-if="s.problem" class="warn">{{s.problem}}</p>
      <B class="primary" @click="preview">核对答案 <ArrowRight/></B>
      <B class="link" @click="s.oldNotice=true">打开上一题的历史通知</B>
    </div>
    <B v-if="!s.created" class="item block" @click="openJob(1)"><img :src="mint" alt=""><span class="grow"><small>同一话题的另一件事</small><b>客户去重 · {{status(1)}}</b></span><ChevronRight/></B>
  </template>
  <template v-else-if="s.job===0&&s.view===1">
    <div class="section"><h3>助手分工 <span>{{members.length}}</span></h3><small>客户工具 · 客户端</small></div>
    <div class="block">
      <div v-for="g in members" :key="g.id" class="item branch" :class="{indent:g.id.length>1}">
        <CornerDownRight v-if="g.id.length>1"/><img :src="g.icon" alt="">
        <span class="grow"><b>{{g.name}} · {{g.id}}</b><small>{{s.stopped.includes(g.id)?'已停止':g.id==='B'&&s.answer?'验证中':g.task}}</small></span>
        <B v-if="!s.stopped.includes(g.id)" class="link red" @click="stop(g.id)">{{g.id==='A'?'停止分支':'停止 '+g.id}}</B>
      </div>
    </div>
    <div v-if="s.partial" class="box">
      <small>停止回执 R-41 · 第 1 次执行</small>
      <p>A 已停止 · 09:44</p><p>A1 停止失败 · 主机未接受请求。B 继续。</p>
      <B class="soft red" @click="stop('A1')">重新核对 A1</B>
    </div>
    <div class="note"><GitBranch/>{{s.stopped.includes('A')?'停止只影响已确认的分工，已生成的成果仍可核对。':'A 委派了校验任务。停止分支前会列出所有受影响的助手。'}}</div>
    <B v-if="!s.stopped.includes('B')&&!s.answer" class="item block" @click="s.view=0"><img :src="honey" alt=""><span class="grow"><small>测试助手在等你</small><b>回答导出范围问题</b></span><ArrowRight/></B>
    <B class="item block" @click="openJob(1)"><img :src="mint" alt=""><span class="grow"><small>同一会话 · 独立事项</small><b>客户去重 · {{status(1)}}</b></span><ChevronRight/></B>
    <B v-if="!s.frozen" class="link red" @click="show('emergency')">查看急停与整会话范围</B>
  </template>
  <template v-else-if="s.job===1">
    <div class="row who"><img :src="mint" alt=""><b>清洗助手 · C</b><small>09:32</small><em class="auto">第 3 轮</em></div>
    <div class="box">
      <h3>{{s.stopped.includes('C')&&s.approval.startsWith('已拒绝')?'已拒绝 · 本轮已停止':s.approval|| (s.stopped.includes('C')?'原轮已停止':'允许本轮写入？')}}</h3>
      <p>按手机号去重，保留最近跟进的记录。只修改导出前的筛选逻辑。</p>
      <div class="inset"><small>已知改动 · 1 个文件</small><b>merge.ts <span class="plus">+12</span> <span class="red">−3</span></b><small>本轮可写目录 · 客户端</small><code>src/customers/</code></div>
      <p class="small">目录内还可能新增文件，越界将停止。原授权剩余 2 轮。</p>
      <template v-if="!s.approval&&!s.stopped.includes('C')">
        <B class="primary" @click="show('auth')"><Fingerprint/>核验并批准本轮</B>
        <B class="soft" @click="s.approval='已拒绝 · 继续只读分析'">拒绝写入</B>
        <p class="small">拒绝后继续只读分析。</p>
      </template>
      <div v-else aria-live="polite">
        <div v-if="s.approval==='结果待核实'">
          <div class="note caution"><Clock3/>提交后网络中断。请查询原请求，无需重新批准。</div>
          <B class="primary" @click="receipt('已受理')"><RefreshCw/>查询原请求</B>
        </div>
        <div v-else-if="s.approval==='已受理'"><p>办公室已接受本轮批准，尚未写入。</p><B class="primary" @click="receipt('写入完成')">查看执行结果</B></div>
        <p v-else-if="s.approval==='写入完成'">已写入 merge.ts · 仍需验证，尚未签收。</p>
        <p v-else-if="s.approval.includes('桌面')">未采用手机的决定，目录没有写入。</p>
        <p v-if="s.stopped.includes('C')">C 已停止，本轮不再继续。</p>
        <small v-if="s.approval">办公室 · 请求 R-32 · 09:43</small>
      </div>
    </div>
    <div class="note"><LockKeyhole/>新增写权、追加预算和上调权限请回桌面办理。</div>
  </template>
  <template v-else-if="s.job===2||s.job===0">
    <template v-if="s.job===0">
      <div class="box"><h3>导出预检</h3><p>校验助手已检查 36 条样本，发现 4 条重复记录。导出与去重分别验证。</p>
        <div v-for="(label,i) in ['符合格式','需复核']" :key="label" class="row bar"><small>{{label}}</small><span><i :style="{width:(i?11:89)+'%'}"></i></span><b>{{i?4:32}}</b></div>
        <small>样本 36 条 · 09:20 · 本轮预检</small>
      </div>
      <div class="section"><h3>关联的工程交付</h3></div>
      <B class="item block" @click="openJob(2)"><img :src="grape" alt=""><span class="grow"><b>导出接口改造</b><small>查看差异、验证与预览</small></span><ArrowRight/></B>
    </template>
    <template v-else>
      <div class="row who"><img :src="grape" alt=""><b>后端助手</b><small>09:12</small><em class="auto">{{status(2)}}</em></div>
      <div class="box">
        <h3>导出接口已支持勾选范围</h3>
        <p>传入客户编号后，只返回指定记录。未勾选时返回空列表，避免意外导出全部客户。</p>
        <div class="inset"><small>客户服务 · 候选版本 3 · export.ts</small><code class="minus">− return findAll()</code><code class="plus">+ return findByIds(ids)</code>
          <code>  23　记录导出范围（未变）</code><code class="minus">− 41　写入全部列</code><code class="plus">+ 41　排除敏感列</code></div>
        <div class="row proof"><CircleCheck/>28 项接口测试通过</div><small>09:12 · 本地验证 · 设备联调尚未完成</small>
        <B class="item compact" @click="show('prototype')"><Layers/><span class="grow">查看导出预览</span><ChevronRight/></B>
      </div>
      <div class="box" v-if="s.created">
        <h3>原话题已归档</h3><p>只可查看原版交付与历史回执，请在桌面核对后续安排。</p>
        <B class="soft" @click="show('handoff')">定位桌面原话题</B>
      </div>
      <div class="box" v-else>
        <h3>{{['回桌面写回工作树','桌面已打开原话题','已写回，待正式签收','桌面已签收'][s.delivered]}}</h3>
        <p>{{s.delivered===3?'桌面已确认版本 3 · 09:56。':s.delivered===2?'桌面已写回版本 3。仍需在桌面逐项验收。':'在办公室主机核对版本与变更。查看预览不会写入文件。'}}</p>
        <B v-if="s.delivered<3" class="primary" @click="show('handoff')"><Monitor/>定位桌面原话题</B>
      </div>
    </template>
  </template>
  <template v-else-if="s.job===3">
    <div class="box" @paste="onPaste">
      <h3>发送给谁？</h3>
      <B v-for="(a,i) in ['设计助手','资料助手']" :key="i" class="option" :aria-pressed="s.agent===i" @click="s.agent=i;s.error=''"><span class="radio"/>{{a}}<small class="auto">{{i?'仅文字':'支持看图'}}</small></B>
      <Label for="draft">消息 · 可直接粘贴截图</Label>
      <Textarea id="draft" v-model="s.text" placeholder="请帮我检查这张截图…"/>
      <div v-if="s.photo" class="row thumbnail"><img :src="s.photo" alt="待发图片" @error="s.error='图片无法读取，请移除后重新选择'"><B class="orb" aria-label="移除图片" @click="removePhoto"><X/></B></div>
      <div v-else class="row split">
        <input type="file" hidden ref="file" accept="image/png,image/jpeg,image/webp,image/gif" @change="filePicked">
        <B class="soft" @click="file?.click()"><ImagePlus/>选图</B><B class="soft" @click="s.photo=example;s.error=''">用示例截图</B>
      </div>
      <p class="warn" v-if="s.error" role="alert">{{s.error}}</p>
      <B class="primary" :disabled="!s.photo&&!s.text.trim()||s.error.startsWith('图片无法')" @click="send"><Send/>发送给{{s.agent?'资料':'设计'}}助手</B>
      <small>仅在本页演示。图片不会上传。</small>
    </div>
    <div class="box" v-if="s.sent" role="status"><b>{{s.original}}已收到 · 09:42</b><p>{{s.sent}}</p><img class="preview" v-if="s.attachment" :src="s.attachment" alt="已发送的截图"></div>
  </template>
  <template v-else-if="s.job===6">
    <div class="row who"><img :src="lagoon" alt=""><b>桌面助手</b><em class="auto">{{s.trusted?'受信设备':'普通设备'}}</em></div>
    <div class="box">
      <h3>{{s.foreground||'允许本次切到前台？'}}</h3><p>已授权应用 · 预览，窗口「导出样张」。仅允许本次切换，核对后再决定。</p>
      <img class="preview" :src="windowArt" alt="模拟的窗口检查点插图">
      <template v-if="!s.foreground">
        <B class="primary" :disabled="!s.trusted" @click="show('face')"><Fingerprint/>逐笔核验</B>
        <p v-if="!s.trusted" class="small">仅该主机的受信设备可批准。</p>
        <div class="row split"><B v-for="x in ['拒绝','放弃','急停']" :key="x" class="soft" @click="x==='急停'?show('halt'):s.foreground='已'+x">{{x}}</B></div>
        <B class="link" @click="s.trusted=!s.trusted">模拟切换为{{s.trusted?'普通':'受信'}}设备</B>
      </template>
    </div>
    <div class="note"><ShieldCheck/>跨范围上传、登录接管和继续执行只能在办公室桌面办理。</div>
  </template>
  <template v-else>
    <div class="box">
      <h3>{{s.job===4?'仅支持基础会话':'新的报表话题'}}</h3>
      <p>{{s.job===4?'家中主机无法核实委派范围。可查看、对话或急停原轮，升级后再办理分工。':'旧话题已归档，原草稿留在原处。这里尚未发送消息。'}}</p>
      <B v-if="s.job===4" class="soft" disabled>停止分支 · 需要升级</B>
      <p v-if="s.history[s.job-4]" role="status">{{s.history[s.job-4]}}</p>
      <Label for="simple">消息</Label><Input id="simple" v-model="s.legacyText[s.job-4]" placeholder="输入消息"/>
      <B class="primary" :disabled="!s.legacyText[s.job-4].trim()" @click="s.history[s.job-4]='已发送 · '+s.legacyText[s.job-4];s.legacyText[s.job-4]=''">发送消息</B>
    </div>
    <B class="link" v-if="s.job===4" @click="s.scope=1;tab(2)">切回办公室 <ArrowRight/></B>
  </template>
</template>

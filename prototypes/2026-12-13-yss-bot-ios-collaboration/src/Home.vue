<script setup lang="ts">
import { computed } from 'vue'
import { ChevronRight, ArrowRight, Check, ArrowUpRight, History, SquarePen, ScanLine, Fingerprint, ShieldCheck, Bell, ListChecks, Monitor, FolderOpen, CircleCheck, LockKeyhole } from '@lucide/vue'
import { Button as B } from '@/components/ui/button'
import { s, pending, hosts, jobs, isOffice, blue, honey, grape, mint, lagoon, coral, show, openJob, status,tab } from './model'
const current = computed(()=>s.created?5:0)
const conversations = computed(()=>[current.value,3,2,6,4].filter(i=>!s.scope||jobs[i].host===s.scope))
const tasks = computed(()=>[0,1,2,3,6].filter(i=>{
  if(s.scope&&jobs[i].host!==s.scope)return false
  const state=i===6&&s.foreground?'已结束':status(i)
  return !s.filter || (s.filter===1?!['进行中','已中止','已签收','已结束','已发送'].includes(state):s.filter===2?state==='进行中':['已中止','已签收','已结束'].includes(state))
}))
const inbox = computed(()=>[
  {i:0,label:'确认导出范围',info:'测试助手 · 联动澄清',stamp:'09:38',face:honey,done:s.answer|| (s.stopped.includes('B')?'已中止':'')},
  {i:1,label:'允许本轮写入？',info:'清洗助手 · 客户去重',stamp:'09:32',face:mint,done:s.approval||(s.stopped.includes('C')?'已中止':'')},
  {i:6,label:'请求切换到前台',info:'桌面助手 · 导出预览',stamp:'09:24',face:lagoon,done:s.foreground},
])
const progressed=computed(()=>inbox.value.filter(x=>x.done))
</script>
<template>
  <template v-if="s.tab===0">
    <template v-if="isOffice">
      <div class="section"><h3>等我处理 <span>{{pending}}</span></h3><small>办公室 · 7F2A</small></div>
      <B v-if="!inbox[0].done" class="hero" @click="openJob(0)">
        <span class="row"><img :src="honey" alt=""><b>测试助手</b><small>客户导出</small><small class="auto">09:38</small></span>
        <strong>这次要导出哪些客户？</strong>
        <span class="copy">确认导出范围和文件格式后，我就可以继续验证导出结果。</span>
        <span class="row"><span class="mini">回答问题 <ArrowRight/></span><small>2 个问题</small></span>
      </B>
      <div class="block" v-if="inbox.some(x=>x.i&&!x.done)">
        <B class="item" v-for="x in inbox.filter(x=>x.i&&!x.done)" :key="x.i" @click="openJob(x.i)">
          <img :src="x.face" alt=""><span class="grow"><b>{{x.label}}</b><small>{{x.info}}</small></span>
          <small>{{x.stamp}}</small><ChevronRight/>
        </B>
      </div>
      <div v-if="!pending" class="note"><CircleCheck/>这台主机的待办已处理</div>
      <template v-if="s.delivered<3">
        <div class="section"><h3>需桌面继续</h3><small>1 项</small></div>
        <B class="item block" @click="openJob(2)"><img :src="grape" alt="">
          <span class="grow"><b>导出接口改造</b><small>后端助手 · {{status(2)}}</small></span><ArrowUpRight/>
        </B>
      </template>
      <div class="section"><h3>最近回执</h3><small>今天</small></div>
      <div class="block">
        <B v-for="x in progressed" :key="x.i" class="item" @click="openJob(x.i)">
          <img :src="x.face" alt=""><span class="grow"><b>{{x.label}}</b><small>{{x.done}}</small></span><ChevronRight/>
        </B>
        <B class="item" @click="openJob(2)"><span class="glyph good"><Check/></span><span class="grow"><b>接口测试已完成</b><small>客户服务 · 28 项通过</small></span><small>09:12</small><ChevronRight/></B>
      </div>
    </template>
    <div v-else class="box empty"><Monitor/><h3>家中没有可核实的待办</h3><p>旧主机仅支持基础会话。升级后可以同步事项和审批。</p><B class="soft" @click="openJob(4)">查看基础会话</B></div>
  </template>
  <template v-if="s.tab===1">
    <B class="item block resume" @click="openJob(s.last[s.scope])"><span class="glyph"><History/></span>
      <span class="grow"><small>回到上次会话</small><b>{{jobs[s.last[s.scope]].name}} · {{hosts[jobs[s.last[s.scope]].host].split(' · ')[0]}}</b></span><ArrowRight/>
    </B>
    <div class="section"><h3>最近会话</h3><B v-if="isOffice" class="link" @click="show('create')"><SquarePen/>另建话题</B></div>
    <div class="block">
      <B class="item" v-for="i in conversations" :key="i" @click="openJob(i)">
        <img :src="jobs[i].icon" alt=""><span class="grow"><b>{{i===0||i===4?'客户工具':jobs[i].name}}</b>
        <small>{{hosts[jobs[i].host]}} · {{ i===0?'客户导出与去重':status(i) }}</small></span><ChevronRight/>
      </B>
    </div>
    <div class="note"><FolderOpen/>点频道进入当前话题。另建前会核对旧话题与所选工程。</div>
    <B v-if="s.created&&isOffice" class="link" @click="openJob(0)">查看已归档的客户导出与去重</B>
  </template>
  <template v-if="s.tab===2">
    <div class="segment" :style="{ '--at':s.filter, '--count':4 }"><B v-for="(f,i) in ['全部','待处理','进行中','已结束']" :key="i" :aria-pressed="s.filter===i" @click="s.filter=i">{{f}}</B></div>
    <div class="section"><h3>工作事项 <span>{{tasks.length}}</span></h3><small>按最近更新</small></div>
    <div class="block">
      <B v-for="i in tasks" :key="i" class="item task" @click="openJob(i,i===0?1:0)">
        <img :src="jobs[i].icon" alt=""><span class="grow">
          <span class="row"><b>{{jobs[i].name}}</b><em class="auto" :class="{green:status(i)==='进行中'}">{{status(i)}}</em></span>
          <small>{{jobs[i].kind}} · {{jobs[i].via}}</small><small>{{hosts[jobs[i].host]}}</small>
        </span><ChevronRight/>
      </B>
    </div>
    <template v-if="s.scope!==1&&!s.filter">
      <div class="section"><h3>仅基础会话</h3><small>不计入事项</small></div>
      <B class="item block" @click="openJob(4)"><img :src="honey" alt=""><span class="grow"><b>客户导出</b><small>家中 · 9C13 · {{status(4)}}</small></span><ChevronRight/></B>
    </template>
    <div v-if="!tasks.length&&(s.scope!==2||s.filter)" class="box empty"><ListChecks/><p>此筛选下没有工作</p><B class="soft" @click="s.filter=0">查看全部</B></div>
    <B v-if="isOffice" class="link" @click="show('dispatch')">只读派发工程交付 <ArrowRight/></B>
    <div v-if="s.dispatch&&isOffice" class="note" role="status">办公室已受理 · 仅检查导出接口兼容性</div>
  </template>
  <template v-if="s.tab===3">
    <div class="section"><h3>已配对</h3><small>{{s.paired?3:2}} 台主机</small></div>
    <div class="block">
      <B class="item" v-for="i in [1,2]" :key="i" @click="s.hostInfo=i;show('connection')">
        <span class="glyph"><Monitor/></span><span class="grow"><b>{{hosts[i]}}</b><small>{{i===1?(s.trusted?'受信设备':'普通设备')+' · 直连':'旧版主机 · 加密中继'}}</small></span>
        <em class="green">在线</em><ChevronRight/>
      </B>
      <div class="item" v-if="s.paired"><span class="glyph"><Monitor/></span><span class="grow"><b>演示机 · 3A20</b><small>配对完成 · 未同步</small></span></div>
    </div>
    <div class="section"><h3>设备与安全</h3></div>
    <div class="block">
      <B class="item" @click="show('lock')"><Fingerprint/><span class="grow"><b>生物识别</b><small>批准写入前核验 · 固定 10 分钟</small></span><ChevronRight/></B>
      <B class="item" @click="show('push')"><Bell/><span class="grow"><b>通知预览</b><small>锁屏不显示工作内容</small></span><ChevronRight/></B>
      <B class="item" @click="show('pair')"><ScanLine/><span class="grow"><b>扫码配对</b><small>需要在桌面上发起</small></span><ChevronRight/></B>
    </div>
    <div class="note"><ShieldCheck/>主机的授权、核验和草稿彼此独立。要更改设备授信，请回到对应的桌面。</div>
  </template>
</template>

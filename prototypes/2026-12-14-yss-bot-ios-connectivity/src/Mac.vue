<script setup lang="ts">
import { computed } from 'vue'
import { Monitor, Wifi, Globe2, Smartphone, QrCode, Power, PanelTop, CheckCircle2, Minimize2, ArrowUpRight, Laptop, Inbox } from '@lucide/vue'
import QrcodeVue from 'qrcode.vue'
import { Button } from './components/ui/button'
import { Checkbox } from './components/ui/checkbox'
import { Label } from './components/ui/label'
import { s, count, network, serviceLabel, availability, up, canIssue, issue, clearCode, minimize, enable, startService, reconcile } from './demo'
const cardScene=computed(()=>s.id==='receipt'||s.id==='legacy')
</script>
<template>
  <section class="desktop" aria-label="Mac 工作台">
    <div class="chrome">
      <i aria-hidden="true"></i><b>YSS 工作台</b>
      <Button v-if="s.window==='open' && !cardScene" class="plain" @click="minimize"><Minimize2/>退托盘</Button>
    </div>
    <div v-if="s.window!=='open'" class="closed">
      <div class="tile"><PanelTop/></div>
      <h2>{{s.window==='tray'?'已退到托盘':'桌面已退出'}}</h2>
      <p>{{serviceLabel}} · {{availability}}</p>
      <p>{{s.message}}</p>
      <Button class="primary" @click="s.window='open'">打开工作台</Button>
      <Button v-if="s.window==='tray'" class="line" @click="s.modal='quit'">退出桌面</Button>
    </div>
    <div v-else class="settings">
      <div class="hostline">
        <div class="tile"><Laptop/></div>
        <div class="grow"><h2>移动连接</h2><p>设计室 Mac　·　指纹 7C4A 92B1</p></div>
        <small :class="['state',{warn:!up||s.waiting||s.handoverFailed}]" aria-live="polite">{{serviceLabel}}</small>
      </div>

      <div v-if="s.id==='receipt'||s.id==='legacy'||s.running||s.awaiting" class="group taskline">
        <div class="row" v-if="s.running||s.awaiting">
          <Inbox/><div class="grow"><b>J17 · 核对发布差异</b><p>正在执行{{s.awaiting?'　·　Q23 发布范围等待答复':''}}</p><p v-if="s.newTask">J24 · 整理发布说明 · 执行中</p></div>
        </div>
        <div v-if="s.id==='receipt'" class="row">
          <Inbox/><div class="grow"><b>Q23 · 发布说明包含哪些版本？</b><p>{{s.desktopHandled?'桌面已答 · 仅正式版':s.receipt==='received'?'手机答复已受理':'等待答复 · 同一原卡'}}</p></div>
          <Button v-if="!s.desktopHandled && s.receipt==='unknown'" class="line" :disabled="!up" @click="s.desktopHandled=true;reconcile()">桌面答复「仅正式版」</Button>
        </div>
        <div v-if="s.id==='legacy'" class="row" :class="{located:s.activeCard}" aria-live="polite">
          <PanelTop/><div><b>{{s.activeCard?'已定位 · ':''}}G08 · 允许 Safari 本次切到前台？</b><p>发布检查 / 核对预览　·　{{s.expired?'原窗口已变更，本笔失效':s.approvedAt?'本笔已批准 · '+s.approvedAt:'等待确认'}}</p></div>
        </div>
      </div>

      <h3>允许连接的网络</h3>
      <div class="group">
        <div class="row">
          <Wifi/><div class="grow"><b>仅当前私网</b><p>{{s.lan?network+' · Wi-Fi　换网后需重新选择':'只对选中的网络开放移动连接'}}</p></div>
          <small v-if="s.lan" class="ok"><CheckCircle2/>已开启</small>
          <Button v-else class="primary" :disabled="!up" @click="s.modal='network'">选择网络</Button>
        </div>
        <div class="row">
          <Globe2/><div class="grow"><b>离开公司也能用</b><p>{{s.relay==='none'?'需由企业配置中继':s.relay==='old'?'中继版本较低，请联系管理员升级':s.relay==='down'?'企业中继不可用':'企业中继 · 已允许此设备使用'}}</p></div>
          <small :class="{warn:s.relay==='old'||s.relay==='down'}">{{s.relay==='ready'?'已配置':s.relay==='none'?'未配置':'跨网未启用'}}</small>
        </div>
      </div>
      <h3>配对设备 <span>{{count}} / 5</span></h3>
      <div class="group">
        <div v-if="s.qr" class="row code">
          <QrcodeVue v-if="s.seconds" :size="86" render-as="svg" :value="'YSS-DEMO-ONLY-'+s.qr" aria-label="演示码，不包含真实凭据"/>
          <div class="grow"><b>{{!s.seconds?'已过期':s.moved?'仅限小周的 iPhone 修复':'使用 iPhone 扫码'}}</b>
            <p>{{s.seconds?'演示码 · '+s.seconds+' 秒后过期':'请重新生成'}}</p>
            <Button class="plain" @click="issue">重新生成</Button>
          </div>
          <Button class="line" @click="clearCode">收起</Button>
        </div>
        <div class="row" v-else>
          <Smartphone/><div class="grow"><b>{{s.paired?'小周的 iPhone':'配对第一部 iPhone'}}</b>
            <p>{{s.moved?'名额已满 · 修复原设备不占新名额':s.paired?(s.id==='repair'?'另有 4 台设备 · 原授权保留':s.id==='legacy'?'受信设备 · 每笔高权需独立核验':'已登记 · 普通设备'):s.lan?'核对主机指纹，邀请仅可用一次':'请先开启一个可用网络'}}</p>
          </div>
          <Button v-if="!s.paired||s.moved" :class="canIssue?'primary':'line'" :disabled="!canIssue||s.blocked" @click="issue"><QrCode/>{{s.moved?'生成修复码':'生成配对码'}}</Button>
          <small v-else class="ok"><CheckCircle2/>已配对</small>
        </div>
      </div>
      <p v-if="cardScene" class="notice">此处演练原卡办理。服务操作见 <a href="#stay">常驻交接</a> 和 <a href="#stop">停止服务</a>。</p>
      <template v-else>
      <h3>服务与启动</h3>
      <div class="group">
        <div class="row"><Monitor/>
          <div class="grow"><b>退出桌面后仍可连接</b><p>{{!up?serviceLabel:s.waiting?'空闲后自动切换，现在请先退托盘':s.persistent?'普通任务继续运行，窗口操作需重开桌面':'当前随桌面退出，关闭窗口可退到托盘'}}</p></div>
          <Button v-if="!up" class="line" @click="startService">{{s.service==='unknown'?'核对停止结果':'手动启动服务'}}</Button>
          <Button v-else-if="!s.persistent" class="line" @click="enable">{{s.waiting?'取消等待':s.handoverFailed?'重试常驻':'开启常驻'}}</Button>
          <Button v-else class="plain" @click="s.modal='off'">关闭常驻及自启</Button>
        </div>
        <div v-if="s.persistent" class="row auto">
          <Checkbox id="resume" :model-value="s.login" :disabled="s.service==='unknown'" @update:model-value="s.login=$event===true"/>
          <Label for="resume">本人登录后自动恢复服务</Label><small>不重跑中断任务</small>
          <Button v-if="s.service==='off'" class="plain" @click="s.modal='off'">关闭常驻及自启</Button>
        </div>
      </div>
      <p v-if="s.message" class="notice" aria-live="polite">{{s.message}}</p>
      <section v-if="s.records.length" class="record-list" aria-live="polite" aria-label="本机操作记录">
        <h3>本机操作记录</h3>
        <div class="group">
          <div v-for="record in s.records" :key="record.time" class="service-record">
            <b>{{record.time}} · 本机操作人 · 小周 · {{record.reason==='quit'?'退出桌面':'停止本次服务'}}</b>
            <p v-for="task in record.tasks" :key="task.id" :class="{warn:task.pending}">
              {{task.id}} {{task.pending?'待核实':'已中止'}} · {{task.label}}（{{task.status}}）
            </p>
            <p :class="{warn:record.pending}">{{record.pending?'停服待核实':'服务已停止'}}{{record.verifiedAt?' · 已核实 '+record.verifiedAt:''}}</p>
          </div>
        </div>
      </section>
      <div class="bottom">
        <Button v-if="s.persistent && up" class="plain danger" @click="s.modal='stop'"><Power/>停止本次服务</Button>
        <Button class="line" @click="s.modal='quit'">退出桌面<ArrowUpRight/></Button>
      </div>
      </template>
    </div>
  </section>
</template>

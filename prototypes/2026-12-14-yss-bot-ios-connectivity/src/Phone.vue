<script setup lang="ts">
import { BatteryFull, Wifi, Signal, ScanLine, ShieldCheck, Fingerprint, ArrowRight, CloudOff, Laptop, ChevronRight, CircleCheck, RefreshCw, Globe2, LockKeyhole } from '@lucide/vue'
import { Button } from './components/ui/button'
import { s, online, connection, tabs, time, recoverConnection, scan, confirmDevice, answer, relayOk, reconcile, manualRetry } from './demo'
import blue from '@mobile/art/felt/blue.webp'
import mint from '@mobile/art/felt/mint.webp'
</script>
<template>
  <section class="phone" aria-label="iPhone">
    <div class="iosbar"><strong>{{time.replace(/^0/, '')}}</strong><i></i><span><Signal/><span v-if="s.cell">5G</span><Wifi v-else-if="!s.connectionLost"/><BatteryFull/></span></div>
    <div class="screen" :key="s.tab">
      <div v-if="s.match" class="welcome">
        <div class="large-icon"><ShieldCheck/></div>
        <h2>核对主机身份</h2>
        <p>请与 Mac 上显示的指纹逐字核对。</p>
        <article class="glass identity"><b>设计室 Mac</b><strong>7C4A 92B1</strong>
          <p>{{s.moved?'原设备 · 旧地址失效 → 当前私网':s.relay==='ready'?'当前私网与企业中继 · 普通设备':'仅当前私网 · 普通设备'}}</p>
        </article>
        <Button class="primary" @click="confirmDevice">{{s.moved?'核实并修复':'确认配对'}}</Button>
        <Button class="plain" @click="s.match=false">取消</Button>
      </div>
      <div v-else-if="!s.paired" class="welcome">
        <div class="art" aria-hidden="true"><div class="felt-monitor"></div><img :src="blue" alt=""></div>
        <h2>连接你的工作台</h2>
        <p>先在 Mac 打开「移动连接」，<br>再扫描配对码，核对主机指纹。</p>
        <Button class="primary" :disabled="!s.seconds" @click="scan"><ScanLine/>模拟扫码配对</Button>
        <small>{{s.seconds?'已发现桌面演示码':'等待桌面生成配对码'}}</small>
      </div>
      <template v-else>
        <h2>{{tabs[s.tab]![0]}}</h2>
        <article class="glass machine">
          <div class="flex items-center gap-3">
            <div class="tile"><Laptop/></div>
            <div><h4>设计室 Mac</h4><p>指纹 7C4A 92B1</p></div>
          </div>
          <div class="split" aria-live="polite"><small class="state" :class="{warn:!online || s.relay==='old' || s.relay==='down'}">{{connection}}</small><small>{{online?'刚刚同步':'上次同步 '+s.lastSync}}</small></div>
        </article>
        <article v-if="s.blocked" class="glass alert"><h4><LockKeyhole/>主机指纹已变化</h4><p>期望 7C4A 92B1，收到 3F80 D561。已停止连接。请在可信桌面核实身份。</p></article>
        <article v-else-if="s.moved" class="glass">
          <h4><RefreshCw/>所有地址均不可用</h4><p>从可信桌面取得原设备修复码。保留草稿、回执和已有授权。</p>
          <Button class="primary" :disabled="!s.seconds" @click="scan"><ScanLine/>扫码修复连接</Button>
        </article>
        <article v-else-if="!online" class="glass">
          <h4><CloudOff/>{{s.connectionLost?'网络已断开':'暂未连到主机'}}</h4>
          <p>{{s.connectionLost?'恢复后只查询原请求，不会重发。':'确认 Mac 已唤醒、服务已启动，或返回获准的私网。'}}</p>
        </article>

        <p v-if="s.id==='repair' && online && s.tab!==3" class="repair-result" role="status">修复完成，已保留原资料</p>
        <template v-if="s.tab===3">
          <article v-if="!s.blocked && !s.moved" class="glass">
            <h4><Globe2/>连接路径</h4>
            <div class="split"><span>私网直连</span><b>{{s.cell||!s.lan?'不在当前私网':online?'可用':'待连接'}}</b></div>
            <div class="split"><span>企业中继</span><b>{{s.relay==='none'?'未配置':s.relay==='old'?'跨网未启用':s.relay==='down'?'已中断':!online?'待连接':relayOk?'中继已通':'待验证'}}</b></div>
            <template v-if="s.relay!=='none'">
              <div class="split"><span>离开公司</span><b :class="s.crossValid && online && relayOk?'ok':''">{{s.crossValid&&relayOk&&online?'跨网已验证':s.cross?'上次已验证':'跨网待实测'}}</b></div>
              <p v-if="s.cross">{{s.cross}} · 蜂窝 · 企业中继</p>
              <p v-if="s.cross && !s.crossValid && relayOk && online">请切换到蜂窝重新实测。</p>
              <template v-if="!s.cross">
              <p v-if="s.relay==='old'">请管理员升级中继，配对仍有效。</p>
              <p v-else-if="relayOk && online">中继可用。切换到蜂窝后自动实测。</p>
              <Button v-else-if="s.relay==='ready' && online" class="soft" @click="recoverConnection">验证中继</Button>
              </template>
            </template>
            <p v-else>只能在已选私网内连接。</p>
          </article>
          <article v-if="s.id==='repair'" class="glass"><h4>原设备资料</h4><p>1 份草稿 · 1 笔待核实（R18）· 未新增授权</p><small v-if="online" class="ok"><CircleCheck/>修复完成，已保留原资料</small></article>
          <article v-else-if="online" class="glass">
            <h4>现在能做什么</h4>
            <p>{{s.window==='quit'?'普通任务可继续。桌面已退出，窗口操作请重开工作台。':s.persistent?'常驻已生效。退出桌面后普通任务仍可继续。':'普通协作可用。退出桌面将中断连接。'}}</p>
            <Button class="plain" @click="s.tab=2">查看任务<ArrowRight/></Button>
          </article>
        </template>
        <template v-else-if="s.tab===0">
          <article v-if="s.id==='legacy'" class="glass">
            <h4><Fingerprint/>Safari 本次切到前台</h4>
            <p>发布检查助手 · 原卡 G08</p>
            <p>已有授权仅限「发布预览」窗口本次切前台。</p>
            <p v-if="s.approvedAt" class="ok">主机已核实并批准本笔 · {{s.approvedAt}}</p>
            <template v-else-if="s.expired||!s.modern||s.window==='quit'">
              <p v-if="s.expired" class="warn">目标窗口已更换，本笔已失效。未切换窗口，请回桌面核对 G08。</p>
              <p v-else class="warn">{{!s.modern?'主机无法独立核实本次高权确认，请在桌面处理。':'桌面已退出，请先打开工作台。'}}</p>
              <Button class="soft" @click="s.modal='location'">查看桌面位置<ChevronRight/></Button>
            </template>
            <Button v-else class="soft" :disabled="!online" @click="s.modal='auth'"><Fingerprint/>逐笔核验</Button>
          </article>
          <article v-if="s.id==='receipt'||s.id==='legacy'" class="glass">
            <h4>发布说明包含哪些版本？</h4><p>{{s.receipt==='draft'?'普通待答':s.receipt==='unknown'?'提交记录':'原卡回执'}} · Q23</p>
            <p v-if="s.receipt!=='draft'">原答复　仅正式版</p>
            <p v-if="s.draftAfterSend">独立新稿（未发送）　{{s.draftAfterSend}}</p>
            <template v-if="s.receipt==='draft'">
              <p>答复草稿　仅正式版</p><Button class="primary" :disabled="!online" @click="answer">提交普通答复</Button>
            </template>
            <template v-if="s.receipt==='unknown'"><p class="warn">待核实 · 原请求 R23</p><p v-if="online && s.lookup==='missing'">暂查不到记录，不能据此重发。</p><Button class="line" :disabled="!online" @click="reconcile">查询原回执</Button></template>
            <template v-if="s.receipt==='declined'">
              <p class="warn">主机明确未受理 · R23</p>
              <p>原卡与授权有效。核对原内容「仅正式版」后，可按原编号重试。</p>
              <Button class="primary" :disabled="!online" @click="manualRetry">确认原内容并重试</Button>
            </template>
            <p v-if="s.receipt==='desktop'"  class="ok">桌面已办理 · 仅正式版 · {{s.receiptAt}}<br>原请求 R23 已失效，未重复提交。</p>
            <p v-if="s.receipt==='received'" class="ok">主机已受理 · 手机 · R23 · {{s.receiptAt}}</p>
          </article>
          <article v-else-if="s.id==='repair'" class="glass">
            <h4>原回执 R18 · 待核实</h4>
            <p>{{online?'已重连，尚未查到原受理结果。':'等待原主机连接。'}}原请求不会重发。</p>
          </article>
          <article v-else class="glass"><h4>{{s.awaiting && online?'Q23 · 发布范围待答':online?'暂无新待办':'待联网后刷新'}}</h4><p>{{s.awaiting&&online?'这项答复会受停服影响。':'仅展示本次连接演练涉及的原卡。'}}</p></article>
        </template>
        <article v-else class="glass">
          <h4><img :src="s.tab===2?mint:blue" alt="" width="30">{{s.tab===2?'核对发布差异':'发布检查助手'}}</h4>
          <p>{{!online?'离线快照 · 当前进度待核实':s.running?'J17 正在执行 · 已核对 8 个文件':s.interrupted?'原轮已中断 · 未重派':'上轮已结束 · 12 个文件'}}</p>
          <p v-if="s.id==='repair'">本机草稿 · 请补充验证依据</p>
          <Button class="plain" @click="s.tab=0">前往收件箱<ChevronRight/></Button>
        </article>
      </template>
    </div>
    <nav v-if="s.paired && !s.match" aria-label="手机导航">
      <Button v-for="([label,icon],i) in tabs" :key="label" class="plain" :aria-pressed="s.tab===i" @click="s.tab=i"><component :is="icon"/>{{label}}</Button>
    </nav>
    <div class="home-indicator"></div>
  </section>
</template>

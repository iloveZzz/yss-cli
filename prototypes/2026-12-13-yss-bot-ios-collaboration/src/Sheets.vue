<script setup lang="ts">
import { partialStop } from './model'
import { computed } from 'vue'
import { Button as B } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Check, X, Monitor, ArrowRight, ScanFace, TriangleAlert, ChevronRight, Bell, Moon, RotateCcw } from '@lucide/vue'
import { s, dark, start, active, scenes, hosts, finishOffice, affected, continuing, sheet, restore, close, show, stop, stopNow, openJob, receipt, status, tab } from './model'
function revealChange(){
  requestAnimationFrame(()=>document.querySelector('.sheet .body')?.scrollTo(0,0))
}
const title:Record<string,string>={
  invalid:'未找到演练场景', host:'选择主机', menu:'演练与外观', connection:'主机信息', pair:'配对新主机',lock:'设备核验',push:'锁屏通知', dispatch:'只读派发',
  create:'另建频道话题', emergency:'选择要停止的工作',answer:'核对本组答案',auth:'批准本轮写入',face:'核对前台窗口',prototype:'客户导出 · 预览',handoff:'在办公室桌面继续',halt:'急停桌面助手？'
}
const heading=computed(()=>sheet.value==='stop'?s.target==='all'?'中止整会话？':s.target==='A'?'停止 A 的分支？':s.target==='D'?'急停家中原轮？':'停止 '+s.target+'？':title[sheet.value])
</script>
<template>
  <Dialog :open="!!sheet" @update:open="v=>{if(!v)close()}">
    <DialogContent :show-close-button="false" class="sheet" :class="{night:dark}" @close-auto-focus="restore">
      <div class="row"><DialogTitle>{{heading}}</DialogTitle><B class="orb auto" aria-label="关闭" @click="close"><X/></B></div>
      <DialogDescription class="intro">{{sheet==='menu'?'切换或重置场景会清空本次演练。':'模拟数据 · 不连接真实设备'}}</DialogDescription>
      <div :key="sheet" class="body">
        <template v-if="sheet==='invalid'"><p>请检查链接，或返回今日待办。</p><B class="primary" @click="start('inbox')">返回今日待办</B></template>
        <template v-if="sheet==='host'">
          <B class="item" v-for="(n,i) in hosts" :key="n" @click="s.scope=i;close()"><Monitor/>{{n}}<Check v-if="s.scope===i" class="auto"/></B>
          <p>收件箱、会话和任务将同步筛选。</p>
        </template>
        <template v-if="sheet==='menu'">
          <div class="row split"><B class="soft" @click="dark=!dark"><Moon/>切换外观</B><B class="soft" @click="start(active)"><RotateCcw/>重置</B></div>
          <B v-for="c in scenes" :key="c[0]" class="item" @click="start(c[0])"><component :is="c[2]"/>{{c[1]}}<ChevronRight class="auto"/></B>
        </template>
        <template v-if="sheet==='stop'">
          <div class="note caution" role="alert" v-if="s.changed"><TriangleAlert/>新增 A2，原确认已失效。请核对以下新范围。</div>
          <p>{{s.target==='D'?'家中 · 9C13':'办公室 · 7F2A'}} · 客户工具</p>
          <h4>将停止 {{affected.length}} 项工作</h4>
          <div v-for="g in affected" class="item" :key="g.id"><img :src="g.icon" alt=""><span class="grow"><b>{{g.id}} · {{g.name}}</b><small>{{g.task}} · {{g.id==='C'?'去重':g.id==='D'?'家中':'导出'}}</small></span></div>
          <p v-if="continuing.length">仍继续 · {{continuing.map(g=>g.id+' '+g.name).join('、')}}</p>
          <p>不会撤销已完成的改动。</p>
          <B class="danger" :disabled="!affected.length" @click="stopNow">{{s.changed?'重新确认':'确认停止'}} {{affected.length}} 项</B>
          <B class="soft" @click="close">取消</B>
          <B class="link" v-if="s.target==='A'&&!s.added&&!s.stopped.includes('A1')" @click="partialStop">模拟 A 停止、A1 失败</B>
          <B class="link" v-if="['A','all'].includes(s.target)&&!s.added&&!s.stopped.includes('A')" @click="s.added=true;stopNow();revealChange()">模拟确认时新增 A2</B>
        </template>
        <template v-if="sheet==='emergency'">
          <p>选择明确的原轮，或另行核对整会话。确认前不会中止。</p>
          <B class="item" v-for="id in (s.job===0?['B','A1']:['C'])" :key="id" :disabled="s.stopped.includes(id)" @click="stop(id)">急停 {{id}} 原轮 {{s.stopped.includes(id)?'· 已停':''}}<ChevronRight class="auto"/></B>
          <B class="soft red" :disabled="status(0)==='已中止'&&status(1)==='已中止'" @click="stop('all')">中止整会话 · 含去重与导出</B>
        </template>
        <template v-if="sheet==='answer'">
          <p>办公室 · 客户工具 · 客户导出</p><div class="inset"><small>测试助手 B · 原轮</small><b>{{s.summary}}</b></div>
          <B class="primary" @click="s.answer=s.summary;close()">确认提交</B><B class="soft" @click="close">返回修改</B>
        </template>
        <template v-if="sheet==='auth'||sheet==='face'">
          <div class="auth"><ScanFace/><b>模拟面容核验</b></div>
          <p>办公室 · 7F2A</p>
          <p>{{sheet==='auth'?'清洗助手 · 第 3 轮 · 仅 src/customers/。本次核验窗口固定 10 分钟。':'预览 · 导出样张。仅本次允许切换到前台，窗口变化将使本次批准失效。'}}</p>
          <B class="primary" @click="sheet==='auth'?receipt('已受理'):(s.foreground='已批准本次切前台',close())">核验通过并批准</B>
          <B class="soft" @click="close">取消核验</B>
          <template v-if="sheet==='auth'"><B class="link" @click="receipt('结果待核实')">模拟提交后断网</B><B class="link" @click="receipt('桌面已先拒绝')">模拟桌面先拒绝</B></template>
        </template>
        <template v-if="sheet==='halt'"><p>办公室 · 仅停止桌面助手的本轮预览，不影响其他任务。</p><B class="danger" @click="s.foreground='已急停';close()">确认急停</B></template>
        <template v-if="sheet==='handoff'">
          <div class="inset"><small>办公室 · 7F2A / 客户服务</small><b>客户工具 / 客户导出</b><p>工程交付 · 导出接口改造 · 版本 3</p></div>
          <p v-if="s.created" role="status">原话题已归档。在桌面历史中按以上工程、话题和版本查找，不另建副本。</p>
          <p v-else>在桌面打开原话题，进入对应交付查看差异和验收。手机仅查看进度。</p>
          <B class="soft" @click="close">返回成果</B>
          <B v-if="!s.created" class="link" @click="s.delivered++;close()">{{['模拟桌面已打开','模拟桌面已写回','模拟桌面已签收'][s.delivered]}} <ArrowRight/></B>
        </template>
        <template v-if="sheet==='prototype'">
          <div class="sample"><b>导出客户</b><p>已选择 36 条 · Excel</p>
            <div v-for="row in ['华北 · 12','华东 · 16','西南 · 8']" :key="row"><Check/>{{row}}</div><strong>导出勾选项</strong>
          </div>
          <p>静态预览 · 版本 3。完整交互与试验在桌面进行。</p>
          <B class="primary" v-if="s.delivered<3" @click="show('handoff')">定位桌面原话题</B>
        </template>
        <template v-if="sheet==='create'">
          <p>办公室 · 客户工具。确认后「客户导出与去重」将归档，旧草稿仍保存在原话题。</p>
          <B class="option" :aria-pressed="!!s.project" @click="s.project=s.project?'':'报表工程'"><span class="radio"/>报表工程 · 先询问</B>
          <p v-if="!s.frozen&&!s.created" class="warn">原话题还有未闭合事项，暂不能归档。</p>
          <B v-if="!s.created" class="primary" :disabled="!s.project||!s.frozen" @click="s.created=true;s.project='';openJob(5)">确认归档并另建</B>
          <p v-else>本场景已创建新话题。</p>
          <B class="soft" @click="close">取消</B>
          <B class="link" v-if="!s.frozen" @click="finishOffice">模拟桌面已办结旧话题</B>
        </template>
        <template v-if="sheet==='connection'">
          <h4>{{hosts[s.hostInfo]}} · 在线</h4><p>{{s.hostInfo===1?'直连 · 已验证当前能力，可按授权办理。':'中继 · 旧版无法核实委派范围。请在家中升级工作台。'}}</p>
          <B class="primary" @click="s.scope=s.hostInfo;tab(1)">查看此主机会话</B>
        </template>
        <template v-if="sheet==='lock'"><p>应用密码仅用于解锁。锁定或切到后台后，下一次批准写入需再次使用生物识别。切前台始终逐笔核验。</p><B class="soft" @click="close">知道了</B></template>
        <template v-if="sheet==='push'"><div class="inset"><b class="row"><Bell/>YSS Bot</b><p>有一条工作动态，请解锁查看。</p></div><B class="primary" @click="openJob(0)">模拟解锁并定位原卡</B></template>
        <template v-if="sheet==='pair'">
          <p>在桌面设备管理中出示一次性配对码，扫码后核对短指纹。配对码 120 秒内有效。</p><div class="inset"><small>模拟扫码结果</small><b>演示机 · 3A20</b></div>
          <B class="primary" :disabled="s.paired" @click="s.paired=true;close()">{{s.paired?'已配对':'指纹一致，模拟配对'}}</B>
        </template>
        <template v-if="sheet==='dispatch'">
          <p>办公室 · 客户服务 · 后端助手</p><div class="inset"><b>检查导出接口兼容性</b><p>仅分析当前工程，不写文件，不签发工程授权。</p></div>
          <B class="primary" :disabled="!!s.dispatch" @click="s.dispatch=true;close()">{{s.dispatch?'已受理':'确认只读派发'}}</B>
        </template>
      </div>
    </DialogContent>
  </Dialog>
</template>

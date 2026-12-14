<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { RotateCcw, FlaskConical, ArrowRight, ChevronRight } from '@lucide/vue'
import { Button } from './components/ui/button'
import Mac from './Mac.vue'
import Phone from './Phone.vue'
import Confirm from './Confirm.vue'
import {s,current,scenes,reset,changeNetwork,fromHash,clockTick,expireCode,restoreRelay,carrier,complete,loginAgain,busy,up} from './demo'
import brand from '@mobile/art/felt/blue.webp'
fromHash()
let timer:number
onMounted(()=>{
  timer=window.setInterval(clockTick,1000)
  document.addEventListener('visibilitychange',clockTick)
  window.addEventListener('hashchange',fromHash)
})
onUnmounted(()=>{
  clearInterval(timer)
  document.removeEventListener('visibilitychange',clockTick)
  window.removeEventListener('hashchange',fromHash)
})
</script>

<template>
  <header class="top">
    <div class="wrap top-line">
      <div class="flex items-center gap-2"><img :src="brand" width="31" alt=""><b>YSS Bot</b><ChevronRight/><h1>iPhone 连接与工作台常驻</h1></div>
      <div class="flex items-center gap-3"><small class="offline"><FlaskConical/>离线演练</small><Button class="line" @click="reset()"><RotateCcw/>重置本场景</Button></div>
    </div>
    <nav class="wrap scenes" aria-label="选择演练场景">
      <a v-for="([id,label],i) in scenes" :key="id" :href="'#'+id" :aria-current="s.id===id?'page':undefined"><span>0{{i+1}}</span>{{label}}</a>
    </nav>
  </header>
  <main>
    <section class="wrap events" aria-label="模拟事件">
      <div><ArrowRight/>{{current[2]}}</div>
      <Button v-if="s.id==='pair' && s.lan && !s.paired && !s.qr && s.relay==='none'" class="line" @click="s.relay='ready'">模拟企业中继已配置</Button>
      <Button v-if="s.id==='pair' && s.paired && !s.changedNetwork && up" class="line" @click="changeNetwork">模拟更换私网</Button>
      <div v-if="s.id==='relay'">
        <Button v-if="s.relay==='old'" class="line" @click="s.relay='ready'">模拟中继升级</Button>
        <Button v-else-if="!s.connectionLost" class="line" @click="carrier">{{s.cell?'回到公司 Wi-Fi':'切到蜂窝'}}</Button>
        <Button v-if="s.cross && s.relay==='ready'" class="line" @click="s.relay='down';s.tested=false;s.crossValid=false">模拟中继中断</Button>
        <Button v-if="s.relay==='down'" class="line" @click="restoreRelay">恢复中继</Button>
      </div>
      <div v-if="s.id==='receipt' && s.receipt==='unknown'">
        <Button v-if="!s.desktopHandled" class="line" :aria-pressed="s.lookup==='missing'" @click="s.lookup='missing'">暂查不到记录</Button>
        <Button v-if="!s.desktopHandled" class="line" :aria-pressed="s.lookup==='declined'" @click="s.lookup='declined'">明确未受理</Button>
        <Button v-if="s.connectionLost" class="line" @click="carrier">恢复到蜂窝网络</Button>
      </div>
      <Button v-if="s.id==='repair' && s.moved" class="line" :disabled="s.blocked||s.match" :aria-pressed="s.changed" @click="s.changed=!s.changed">{{s.changed?'模拟指纹改变 ✓':'模拟指纹改变'}}</Button>
      <div v-if="(s.id==='stay' && s.running) || (s.id==='stop' && !s.persistent && busy)">
        <Button v-if="s.waiting" class="line" :aria-pressed="s.failHandover" @click="s.failHandover=!s.failHandover">{{s.failHandover?'模拟交接失败 ✓':'模拟交接失败'}}</Button>
        <Button class="line" @click="complete">{{s.id==='stop'?'模拟所有任务办结':'模拟任务完成'}}</Button>
      </div>
      <Button v-if="s.id==='stop' && busy && !s.newTask && s.persistent" class="line" :aria-pressed="s.recheck" @click="s.recheck=!s.recheck">{{s.recheck?'确认后新增任务 ✓':'确认后新增任务'}}</Button>
      <Button v-if="s.id==='stop' && busy && s.persistent" class="line"  :aria-pressed="s.loseStop" @click="s.loseStop=!s.loseStop">{{s.loseStop?'模拟回包丢失 ✓':'模拟回包丢失'}}</Button>
      <Button v-if="['stay','stop'].includes(s.id) && !busy && s.service!=='unknown'" class="line" @click="loginAgain">模拟本人重新登录</Button>
      <Button v-if="s.id==='receipt' && s.receipt==='unknown' && !s.draftAfterSend" class="line" @click="s.draftAfterSend='另列预览版的差异'">模拟另写新稿</Button>
      <Button v-if="s.id==='legacy' && s.modern && !s.approvedAt && !s.expired" class="line" :aria-pressed="s.changeTarget" @click="s.changeTarget=!s.changeTarget">{{s.changeTarget?'核验后更换窗口 ✓':'核验后更换窗口'}}</Button>
      <Button v-if="s.id==='legacy' && !s.modern && up" class="line" @click="s.modern=true">模拟主机升级</Button>
      <Button v-if="s.qr && s.seconds" class="line" @click="expireCode">模拟过期</Button>
    </section>
    <div class="stage wrap" :key="s.id">
      <Mac/><Phone/>
    </div>
    <footer class="wrap">交互原型 V1.0.1　·　演练数据仅在当前页面有效。二维码、网络、任务与核验均为模拟。</footer>
  </main>
  <Confirm/>
</template>

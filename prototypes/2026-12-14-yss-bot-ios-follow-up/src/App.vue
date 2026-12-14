<script setup lang="ts">
import { onUnmounted } from 'vue'
import { Button } from './components/ui/button'
import { RotateCcw, Wifi, WifiOff, MonitorSmartphone, Smartphone, ArrowRightLeft, Info } from '@lucide/vue'
import { s, brand, scenes, reset, toggleNetwork, dispose, open, sendAlert, allowTest } from './demo'
import Mac from './Mac.vue'
import Phone from './Phone.vue'
function route() {
  reset(scenes.findIndex((v) => v[0] === location.hash.slice(1)))
}
route()
window.addEventListener('hashchange', route)
onUnmounted(() => {
  window.removeEventListener('hashchange', route)
  dispose()
})
</script>
<template>
  <header class="mast">
    <div class="bar frame">
      <div class="row">
        <img :src="brand" width="33" alt="" />
        <h1>离桌协作与任务续办</h1>
        <span class="version">V1.3</span>
      </div>
      <div class="row">
        <span class="caption"><MonitorSmartphone /> 双端演练 · 模拟数据</span>
        <Button class="quiet" @click="reset(s.scene)"><RotateCcw />重置</Button>
      </div>
    </div>
  </header>
  <main class="frame">
    <nav aria-label="演练场景" class="scenes">
      <a
        v-for="([id, title], n) in scenes"
        :key="id"
        :href="'#' + id"
        :aria-current="s.scene === n ? 'page' : undefined"
        @click.prevent="reset(n)"
        ><span>0{{ n + 1 }}</span
        >{{ title }}</a
      >
    </nav>
    <div class="tools row">
      <p class="caption"><Info />{{ scenes[s.scene][2] }}</p>
      <div class="row modes">
        <Button class="soft" :aria-pressed="!s.online" @click="toggleNetwork"
          ><Wifi v-if="s.online" /><WifiOff v-else />{{ s.online ? '模拟断网' : '恢复连接' }}</Button
        >
        <Button v-if="s.scene === 1 && allowTest" class="soft" @click="sendAlert('suspend')"
          >模拟授权挂起</Button
        >
        <Button
          v-if="s.scene === 2 && !s.revoked"
          class="soft"
          @click="() => { s.device = s.device ? 0 : 1; open('inbox') }"
          ><ArrowRightLeft />切到手机 {{ s.device ? 'A' : 'B' }}</Button
        >
        <Button
          v-if="s.scene === 0 || s.scene === 1"
          class="soft"
          :aria-pressed="s.lose"
          :disabled="!!s.answer"
          @click="s.lose = !s.lose"
          >模拟答复丢回包</Button
        >
        <Button
          v-if="s.scene === 3"
          class="soft"
          :aria-pressed="s.unreachable"
          @click="() => { s.unreachable = !s.unreachable; s.test = 0 }"
          >{{ s.unreachable ? '恢复网关' : '网关故障' }}</Button
        >
      </div>
    </div>
    <div class="devices">
      <Mac />
      <Phone />
    </div>
    <div role="status" aria-live="polite" class="tip" v-if="s.hint">{{ s.hint }}</div>
    <footer>
      <span
        ><Smartphone />iPhone {{ s.device ? 'B' : 'A' }} ·
        {{ s.revoked ? '配对已撤销' : s.online ? '蜂窝网络' : '当前离线' }}</span
      ><span>仅本页模拟 · 不连接主机、Apple 或公网服务</span>
    </footer>
  </main>
</template>

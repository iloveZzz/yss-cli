<script setup lang="ts">
import { shallowRef as ref, onMounted, onUnmounted, watchEffect } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { setReducedMotion } from '@mobile/motion'
import { CircleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import Phone from './Phone.vue'
import Studio from './Studio.vue'
const night = ref(false)
const system = useMediaQuery('(prefers-reduced-motion: reduce)')
const reduce = ref(false)
watchEffect(() => setReducedMotion(system.value || reduce.value), { flush: 'sync' })
watchEffect(() => {
  document.documentElement.dataset.theme = night.value ? 'dark' : 'light'
  document
    .querySelector('meta[name=theme-color]')
    ?.setAttribute('content', night.value ? '#151d2b' : '#eff2f5')
})

const scenes = [
  ['inbox', '跨主机待办', '选 9A4F，打开库存待办。'],
  ['approval', '长会话审批', '点文件插图，查看两处差异。'],
  ['conflict', '桌面抢先办理', '选「拒绝写入」，核对桌面决定。'],
  ['unknown', '弱网与回执', '先拟新稿，再核对超时请求。'],
  ['handoff', '桌面人工接管', '在电脑上完成登录。'],
  ['stalled', '主机停滞', '试试急停当前轮次。'],
  ['offline', '离线草稿', '先拟稿，唤醒 7B12 后手动发送。'],
  ['delivery', '工程交付', '试试核验时更新规格版本。'],
  ['hosts', '主机管理', '点设备，查看连接与权限。'],
]
const scene = ref(''),
  rev = ref(0)
function sync() {
  scene.value = location.hash.slice(1) || 'inbox'
  rev.value++
}
function choose(key: string) {
  history.replaceState(null, '', '#' + key)
  sync()
}
sync()
onMounted(() => window.addEventListener('hashchange', sync))
onUnmounted(() => window.removeEventListener('hashchange', sync))
</script>
<template>
  <div class="stage">
    <main class="frame" aria-label="YSS Bot 工作台">
      <div class="status-bar" aria-hidden="true">
        <span>9:43</span><i></i>
        <svg viewBox="0 0 74 16" width="74" height="16" fill="currentColor">
          <rect x="0" y="9" width="3.3" height="4.8" rx="1" />
          <rect x="4.6" y="7" width="3.3" height="6.8" rx="1" />
          <rect x="9.2" y="4" width="3.3" height="9.8" rx="1" />
          <rect x="13.8" y="1.5" width="3.3" height="12.3" rx="1" />
          <path
            d="M23 5q7.8-6.9 15.6 0M26 8.2q4.8-4.2 9.6 0M29 11.5q1.8-1.6 3.6 0"
            stroke="currentColor"
            fill="none"
            stroke-width="2.4"
            stroke-linecap="round"
          />
          <rect
            x="46"
            y="1.9"
            width="24"
            height="12.2"
            rx="3.5"
            fill="none"
            stroke="currentColor"
            opacity=".58"
          />
          <rect x="47.7" y="3.6" width="20.6" height="8.8" rx="2" />
          <path d="M71.8 5.6q3.5 2.4 0 4.8Z" />
        </svg>
      </div>
      <Phone
        v-if="scenes.some((s) => s[0] === scene)"
        :key="rev"
        :scene="scene"
        :scenes="scenes"
        :night="night"
        :system="system"
        :reduced="system || reduce"
        @motion="reduce = !reduce"
        @theme="night = !night"
        @select="choose"
      />
      <div v-else class="privacy stack">
        <CircleAlert />未找到该演练场景<Button @click="choose('inbox')">返回收件箱</Button>
      </div>
    </main>
    <Studio
      :scenes="scenes"
      :scene="scene"
      :night="night"
      :system="system"
      :reduced="system || reduce"
      @motion="reduce = !reduce"
      @theme="night = !night"
      @select="choose"
    />
  </div>
</template>

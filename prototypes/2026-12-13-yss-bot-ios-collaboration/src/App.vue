<script setup lang="ts">
import { watch, onBeforeUnmount } from 'vue'
import { enter, setReducedMotion, move, spring } from '@mobile/motion'
import { attachBackGesture } from '@mobile/backGesture'
import { ChevronLeft, ChevronRight, ChevronDown, Ellipsis, Moon, Sun, RotateCcw, Signal, Wifi, BatteryFull, Square, Monitor, PanelTop } from '@lucide/vue'
import { Button as B } from '@/components/ui/button'
import { active, start, dark, hosts, scenes, pending, tab, tabs, job, back, show, s, screen, scroller, blue, stop } from './model'
import Home from './Home.vue'
import Detail from './Detail.vue'
import Sheets from './Sheets.vue'

const motion = matchMedia('(prefers-reduced-motion:reduce)')
const syncMotion = () => setReducedMotion(motion.matches)
syncMotion()
motion.addEventListener('change', syncMotion)
onBeforeUnmount(() => motion.removeEventListener('change', syncMotion))
watch(scroller, (view, _, cleanup) => {
  if (view?.parentElement) cleanup(attachBackGesture(view.parentElement,
    () => s.job >= 0 && !document.querySelector('[role="dialog"]'), back))
})
watch(() => [s.tab,s.job,s.view,s.filter,s.scope], (next, old) => {
  const surface = scroller.value
  if (!surface) return
  if (next[1] !== old[1]) {
    if (next[1] < 0) enter(surface,-18,0,280)
    else move(surface,[{opacity:.35,transform:'scale(.9)'},{opacity:1,transform:'none'}],320,0,spring)
  } else {
    const i = next.findIndex((n,i)=>n!==old[i])
    if (i>=0) enter(surface,14*Math.sign(next[i]-old[i]),0,235)
  }
}, {flush:'post'})

function route(){
  const name=location.hash.slice(1)||'inbox'
  if(scenes.some(c=>c[0]===name)) start(name)
  else { start('invalid'); show('invalid') }
}
if(location.hash)route()
window.addEventListener('hashchange',route)
</script>

<template>
  <main class="studio" :class="{night:dark}">
    <aside>
      <div class="identity"><img :src="blue" alt=""> YSS Bot <span>iOS</span>
        <B class="orb auto" :aria-label="dark?'浅色模式':'深色模式'" @click="dark=!dark"><Sun v-if="dark"/><Moon v-else/></B>
      </div>
      <h1>移动协作中心</h1>
      <p>在 iPhone 上跟进任务，处理助手的请求。</p>
      <div class="row chapter"><b>演练场景</b><B class="link auto" @click="start(active)"><RotateCcw/>重置场景</B></div>
      <div class="index">
        <B v-for="c in scenes" :key="c[0]" :aria-pressed="active===c[0]" @click="start(c[0])">
          <component :is="c[2]"/>{{ c[1] }}<ChevronRight class="auto"/>
        </B>
      </div>
      <div class="instruction" aria-live="polite">{{ scenes.find(c=>c[0]===active)?.[3] }}</div>
      <small>模拟数据 · 切换场景会重置演练，不连接真实主机</small>
    </aside>
    <section class="phone" aria-label="iPhone 演练">
      <div class="system"><b>9:41</b><i></i><span><Signal/><Wifi/><BatteryFull/></span></div>
      <header v-if="s.job<0" class="root">
        <div class="row">
          <h2 tabindex="-1" ref="screen">{{ tabs[s.tab][0] }}</h2>
          <B v-if="s.tab!==3" class="pill auto" @click="show('host')"><Monitor/>{{ hosts[s.scope] }}<ChevronDown/></B>
          <B v-else class="pill auto" @click="show('pair')">添加主机</B>
          <B class="orb" aria-label="演练与外观" @click="show('menu')"><Ellipsis/></B>
        </div>
      </header>
      <header v-else class="navhead">
        <div class="row">
          <B class="orb" :aria-label="'返回'+tabs[s.tab][0]" @click="back"><ChevronLeft/></B>
          <div class="center">
            <h3 ref="screen" tabindex="-1">{{job.name}}</h3>
            <small>{{ hosts[job.host] }} · {{job.via}}</small>
          </div>
          <B v-if="(s.job===4&&!s.stopped.includes('D'))||([0,1].includes(s.job)&&!s.frozen)" class="orb red" aria-label="原轮急停与中止范围" @click="s.job===4?stop('D'):show('emergency')"><Square/></B>
          <B v-else class="orb" aria-label="演练与外观" @click="show('menu')"><Ellipsis/></B>
        </div>
        <div v-if="s.job===0" class="segment" :style="{ '--at':s.view, '--count':3 }">
          <B v-for="(v,i) in ['对话','分工','成果']" :key="v" :aria-pressed="s.view===i" @click="s.view=i;scroller?.scrollTo(0,0)">{{ v }}</B>
        </div>
      </header>
      <div class="scroll" ref="scroller">
        <Home v-if="s.job<0"/><Detail v-else/>
      </div>
      <nav :style="{ '--at':s.tab, '--count':4 }" v-if="s.job<0" aria-label="主导航">
        <B v-for="(t,i) in tabs" :key="i" :aria-current="s.tab===i?'page':undefined" @click="tab(i)">
          <component :is="t[1]"/>{{t[0]}}<b v-if="i===0&&pending">{{pending}}</b>
        </B>
      </nav>
      <div v-else class="locator"><PanelTop/>{{job.kind}}<span>·</span>{{job.host===2?'上次同步 09:35':'刚刚同步'}}</div>
      <div class="handle"></div>
    </section>
    <Sheets/>
  </main>
</template>

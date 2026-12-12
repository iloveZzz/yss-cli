<script setup lang="ts">
import { shallowRef } from 'vue'
import {
  Check,
  RotateCcw,
  Inbox,
  ShieldCheck,
  CopyCheck,
  CloudAlert,
  Hand,
  CirclePause,
  WifiOff,
  Package,
  Monitor,
  CircleHelp,
} from '@lucide/vue'
import MotionControl from './MotionControl.vue'
import { Button } from '@/components/ui/button'
import FeltAvatar from './FeltAvatar.vue'
import Appearance from './Appearance.vue'
import TabIcon from '@mobile/TabIcon.vue'
import AppMark from '@mobile/AppMark.vue'
const sections = ['交互演练', '设计系统']
const icons = [Inbox, ShieldCheck, CopyCheck, CloudAlert, Hand, CirclePause, WifiOff, Package, Monitor]
const section = shallowRef(0)
const colors = [
  ['操作', '#245FE5', '#87B4FF'],
  ['成功', '#08765B', '#5CDEB7'],
  ['提醒', '#925005', '#FFC579'],
  ['危险', '#C12B35', '#FF9098'],
]
defineProps<{ scene: string; scenes: string[][]; night: boolean; system: boolean; reduced: boolean }>()
defineEmits<{ select: [id: string]; theme: []; motion: [] }>()
</script>
<template>
  <aside class="studio">
    <div class="studio-header row">
      <AppMark />
      <div class="grow">
        <h1>YSS Bot</h1>
        <p>移动工作台</p>
      </div>
      <MotionControl compact :system="system" :reduced="reduced" @toggle="$emit('motion')" />
      <Appearance :night="night" @change="$emit('theme')" />
    </div>
    <div class="seg" :style="{ '--at': section }" role="group" aria-label="预览内容">
      <Button
        v-for="(tab, i) in sections"
        :key="tab"
        variant="ghost"
        :aria-pressed="section === i"
        @click="section = i"
        >{{ tab }}</Button
      >
    </div>
    <template v-if="section === 0">
      <div class="scene-list">
        <Button
          v-for="(s, i) in scenes"
          :key="s[0]"
          variant="ghost"
          :aria-pressed="scene === s[0]"
          @click="$emit('select', s[0])"
        >
          <component :is="icons[i]" /><span>{{ s[1] }}<Check v-if="scene === s[0]" /></span>
        </Button>
      </div>
      <div class="studio-help">
        <p>{{ scenes.find((s) => s[0] === scene)?.[2] || '请选择一个演练场景。' }}</p>
        <Button
          variant="ghost"
          :disabled="!scenes.some((s) => s[0] === scene)"
          @click="$emit('select', scene)"
          ><RotateCcw />重置当前</Button
        >
      </div>
      <small>本地模拟 · 切换场景会重置数据</small>
    </template>
    <div v-else class="gallery">
      <section>
        <h3>界面颜色</h3>
        <div class="ramp">
          <div v-for="c in colors" :key="c[0]">
            <i :style="{ background: night ? c[2] : c[1] }"></i>
            {{ c[0] }}<small>{{ night ? c[2] : c[1] }}</small>
          </div>
        </div>
      </section>
      <section>
        <h3>助手头像</h3>
        <div class="ramp">
          <div v-for="(name, i) in ['后端研发', '前端验收', '运行分析', '订单协作频道']" :key="name">
            <FeltAvatar host="9A4F" :bot="name" />{{ ['后端', '前端', '分析', '频道'][i] }}
          </div>
        </div>
      </section>
      <section>
        <h3>导航图标</h3>
        <div class="ramp">
          <div v-for="i in 4" :key="i"><TabIcon :index="i - 1" /><TabIcon :index="i - 1" active /></div>
        </div>
      </section>
      <section>
        <h3>文字层级</h3>
        <div class="row"><strong class="spec-title">收件箱</strong><small>32 · 页面标题</small></div>
        <div class="row"><strong>核对文件变更</strong><small>17 · 事项名称</small></div>
        <div class="row"><small>订单服务 · 9A4F</small><small>13 · 来源</small></div>
      </section>
      <small><CircleHelp /> 切换右上角的外观，查看浅色与深色的区别。</small>
    </div>
  </aside>
</template>

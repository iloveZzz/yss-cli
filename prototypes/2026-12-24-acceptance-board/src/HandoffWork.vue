<script setup lang="ts">
import { ref, computed } from 'vue'
import { Button } from '@/components/ui/button'
import { History, ArrowRightLeft, MessagesSquare, ChevronRight, ShieldCheck, RotateCcw } from '@lucide/vue'
import type { Task } from './model'
import type { Pilot } from './pilot'
import { clearedFor } from './trail'
import Choice from './Choice.vue'
import { moveWork } from './team'
const props = defineProps<{ t: Task; p: Pilot }>()
const emit = defineEmits<{ act: [event: Parameters<typeof moveWork>[1], who: string] }>()
const target = ref('')
const options = computed(() =>
  Object.fromEntries(
    [...new Set([props.p.defaultOps, '运维 Bot', '工程 Bot', '前端 Bot', '测试 Bot', '林舟'])]
      .filter(
        (n) => n !== props.t.owner && (!props.t.primary || ['林舟', '测试 Bot', '工程 Bot'].includes(n)),
      )
      .map((n) => [n, n === '林舟' ? '林舟 · 人工接管' : n]),
  ),
)
const human = computed(() => props.t.owner === '林舟')
function switchOwner() {
  emit('act', 'switch', target.value)
  target.value = ''
}
</script>
<template>
  <section v-if="t.work" class="workdetail">
    <div class="pilotfacts">
      <span>{{
        t.bot?.archivedIds ? '移动端 MVP · 旧版' : t.primary ? '移动端 MVP' : '工程维护 · 无需 Spec'
      }}</span><span>{{ t.work.attempt }} 次执行</span>
    </div>
    <div v-if="t.work.order && p.member === 'engineer'" class="order-receipt">
      <b>{{ t.work.order.purpose }} · {{ t.work.order.source }}</b>
      <small
        >{{ t.work.order.version || '无规格' }} · {{ t.lead }}负责 · {{ t.work.order.duty }} ·
        {{ t.local ? '仅本机' : '团队可见' }}</small
      >
      <p>交付终点　{{ t.work.order.endpoint }} {{ t.work.order.branch }}</p>
      <p>预期成果　{{ t.work.order.output }}</p>
      <small v-if="t.work.attempt === 0">已登记，尚未启动。下方确认仅授权本次只读执行。</small>
    </div>
    <p>{{ t.bot?.result }}</p>
    <div v-if="p.member === 'engineer' && t.work.mode !== 'done'" class="setupbox">
      <template v-if="t.work.mode === 'running'">
        <b>第 {{ t.work.attempt }} 次执行 · {{ t.owner }}</b>
        <small>更换执行者前须确认原执行已停止。</small>
        <Button :disabled="!p.online" @click="emit('act', 'end', '')">{{
          human ? '完成人工核对' : t.work.order ? '模拟收到核验通过的回执' : '模拟核对成功'
        }}</Button>
        <Button v-if="t.work.order && !human" variant="outline" :disabled="!p.online" @click="emit('act', 'end', 'missing')">模拟缺少回执</Button>
        <div class="linebuttons">
          <Button variant="outline" :disabled="!p.online" @click="emit('act', 'fail', '')">模拟失败</Button
          ><Button variant="outline" :disabled="!p.online" @click="emit('act', 'stop', '')"
            >停止并核对退出</Button
          >
        </div>
      </template>
      <template v-else>
        <template v-if="t.owner !== '未配置'">
          <b><ShieldCheck />{{ human ? '林舟已接管' : '只读执行 · ' + t.owner }}</b
          ><small>限本次目标和工程。不修改文件，不提交或发布。</small>
          <Button :disabled="!p.online || (!human && !p.enabled)" @click="emit('act', 'start', '')"
            ><RotateCcw v-if="!human && t.work.mode === 'failed'" />{{
              human ? '开始人工核对' : t.work.mode === 'failed' ? '原 Bot 重试' : '确认只读执行'
            }}</Button
          >
        </template>
        <b><ArrowRightLeft />{{ t.owner === '未配置' ? '选择执行者' : '换人接手' }}</b>
        <Choice label="接手成员" v-model="target" :options="options" />
        <small>保留任务编号、目标和历史。改派后再次确认执行。</small>
        <Button variant="outline" :disabled="!target" @click="switchOwner">{{
          target === '林舟' ? '确认人工接管' : t.owner === '未配置' ? '确认关联' : '确认改派'
        }}</Button>
      </template>
      <small v-if="!p.online || (!human && !p.enabled)" class="treeblocked"
        >请核对研发端连接和频道派发权限。</small
      >
    </div>
    <details class="d21-more" v-if="p.member === 'engineer' && !clearedFor(p, t)">
      <summary><MessagesSquare />原频道消息<ChevronRight /></summary>
      <p>{{ t.work.prompt }}</p>
    </details>
    <h3><History />执行与交接</h3>
    <ol class="loglines">
      <li v-for="(entry, i) in t.work.log" :key="i">{{ entry }}</li>
    </ol>
  </section>
</template>

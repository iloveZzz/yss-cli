<script setup lang="ts">
import { ref, computed } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import {
  ArrowRight,
  CircleCheck,
  MessageSquareReply,
  Monitor,
  MessageCircleQuestion,
  Repeat2,
  Wifi,
  WifiOff,
  History,
} from '@lucide/vue'
import { answers, type Answer, type Change } from './handoff'
import type { Pilot } from './pilot'
import { members } from './team'
import Choice from './Choice.vue'
const props = defineProps<{ p: Pilot }>()
const emit = defineEmits<{
  answer: [v: Answer]
  switch: []
  connect: []
  deliver: []
  update: [change: Change]
  cancel: []
  lose: []
  restart: []
  assign: [to?: 'tester' | 'product']
  recheck: []
  recover: []
  unknown: []
}>()
const choice = ref<Answer>(answers[0])
const q = computed(() => props.p.request)
</script>
<template>
  <section class="handoff">
    <div class="pilotfacts">
      <span>AC-MUI-63</span><span>Q32 · 第 {{ q.revision }} 版</span><span>协调 Bot 转问</span>
    </div>
    <div class="handoff22" aria-label="接续进度">
      <span class="reached"><CircleCheck />已转问</span><ArrowRight />
      <span :class="{ reached: q.receipt }"
        ><component :is="q.receipt ? CircleCheck : MessageSquareReply" />{{
          q.receipt
            ? members[q.receipt.by] + '已答复'
            : !q.open
              ? '已取消'
              : q.permitted
                ? '待' + members[q.assignee] + '答复'
                : '指派已撤回'
        }}</span
      >
      <ArrowRight /><span :class="{ reached: q.acknowledged }"
        ><component :is="q.acknowledged ? CircleCheck : p.online ? Monitor : WifiOff" />{{
          !q.open
            ? '已停止'
            : q.acknowledged
              ? '已接续'
              : !q.permitted
                ? '已暂停'
                : p.applied
                  ? '待核回执'
                  : !p.online
                    ? '研发端离线'
                    : q.receipt && (!p.enabled || p.recovery || ['affected', 'missing'].includes(q.change))
                      ? '暂缓接续'
                      : '待接续'
        }}</span
      >
    </div>
    <div class="setupbox">
      <b><MessageCircleQuestion />建档后权限发生变化，优先核对哪种情况？</b>
      <p>先选复测顺序。两个分支都需要验证。</p>
      <strong v-if="!q.open" class="treeblocked">已取消 · 不能接续</strong>
      <strong v-else-if="!q.permitted" class="treeblocked">答复权限已撤回</strong>
      <template v-else-if="q.receipt">
        <b>{{ members[q.assignee] }}已答复 · {{ q.receipt.value }}</b>
        <span class="receiptstatus">{{
          q.acknowledged
            ? '已接续 · #32 执行中'
            : !p.online
              ? '已答复，等待研发工作台接收'
              : p.receiptLost && p.applied
                ? '等待核对接续回执'
                : ['affected', 'missing'].includes(q.change)
                  ? '待复核 · 暂停本分支'
                  : p.recovery
                    ? '中断待核对 · 不自动重跑'
                    : p.enabled
                      ? '待重新核对并接续'
                      : '暂停接续 · 待核对授权'
        }}</span>
        <p v-if="!p.applied && p.online && !p.enabled" class="treeblocked">
          频道派发已停用，已保存的答复不会启动执行。请由林舟核对频道权限。
        </p>
        <p v-if="!p.applied && p.online && ['affected', 'missing'].includes(q.change)">
          {{ q.change === 'affected' ? '失权条件已修改，原答复仅对旧条件有效。' : '缺少原始版本依据。' }}协调
          Bot 需在原话题重新核对。#27 保持已完成。
        </p>
        <Button
          v-if="
            p.member === 'engineer' &&
            p.shared &&
            !p.applied &&
            p.online &&
            ['affected', 'missing'].includes(q.change)
          "
          variant="outline"
          @click="emit('recheck')"
          >模拟核实适用条款并重新转问</Button
        >
      </template>
      <template v-else-if="p.member === q.assignee">
        <Label v-for="v in answers" :key="v" class="ans"
          ><input type="radio" name="reply" :value="v" v-model="choice" />{{ v }}</Label
        >
        <Button @click="emit('answer', choice)">提交答复</Button>
        <small>仅答复本次问题，不代表业务签收。</small>
      </template>
      <template v-else><small>只有被指派的成员可以答复。</small></template>
      <div class="linebuttons" v-if="p.member === 'engineer' && q.open && !p.applied && p.shared">
        <Button variant="outline" @click="emit('assign')">{{
          q.permitted ? '撤回指派' : '重新指派给苏晴'
        }}</Button>
        <Button variant="outline" @click="emit('assign', q.assignee === 'product' ? 'tester' : 'product')"
          >改派给{{ q.assignee === 'product' ? '顾言 · 测试' : '苏晴 · 产品' }}</Button
        >
      </div>
      <small v-else-if="!p.shared">共享已关闭，产品成员无法答复。</small>
    </div>
    <section v-if="p.recovery && q.receipt && q.open && q.permitted && !p.applied" class="setupbox">
      <b>{{ p.recovery === 'unknown' ? '原进程退出状态未知' : '原工作台重启，执行已中断' }}</b>
      <p>答复已保存。等待研发核对原记录、权限和适用条款。仅恢复复测顺序，不重复执行工程操作。</p>
      <Button
        v-if="p.member === 'engineer'"
        :disabled="
          !p.online ||
          (p.recovery !== 'unknown' && (!p.enabled || ['affected', 'missing'].includes(q.change)))
        "
        @click="emit('recover')"
        >{{ p.recovery === 'unknown' ? '模拟核实原进程已退出' : '核对原记录并续办' }}</Button
      >
    </section>
    <h3>
      <History />转问与接续 <small v-if="p.member === 'engineer'">· 实际接续 {{ p.runs }} 次</small>
    </h3>
    <ol class="loglines">
      <li
        v-for="(line, i) in p.checkpoints.filter((v) => p.member === 'engineer' || !v.includes('原端已执行'))"
        :key="i"
      >
        {{ line }}
      </li>
    </ol>
    <div class="demooptions">
      <b>演示控制</b><small>仅作用于此样例</small>
      <div class="linebuttons">
        <Button variant="outline" @click="emit('switch')"
          ><Repeat2 />切换到{{
            p.member !== 'engineer' ? '研发' : q.assignee === 'tester' ? '测试成员' : '产品经理'
          }}</Button
        >
        <Button variant="outline" @click="emit('connect')"
          ><component :is="p.online ? WifiOff : Wifi" />{{ p.online ? '研发端离线' : '研发端重连' }}</Button
        >
      </div>
      <template v-if="!p.applied && q.open">
        <Label>重连前的规格变化</Label>
        <Choice
          label="规格变化"
          :model-value="q.change"
          @update:model-value="emit('update', $event as Change)"
          :options="{
            none: '条件未变',
            unrelated: '仅修改无关条款 19',
            affected: '修改失权规则 63',
            missing: '原稿不可用',
          }"
        />
        <Label
          ><Checkbox
            :model-value="p.receiptLost"
            @update:model-value="emit('lose')"
          />模拟接续后回执丢失</Label
        >
        <Button variant="ghost" class="small" @click="emit('cancel')">模拟取消原任务</Button>
      </template>
      <template v-if="q.receipt && q.open && q.permitted">
        <Button
          v-if="
            p.member === 'engineer' &&
            p.online &&
            !p.recovery &&
            (p.applied || (p.enabled && !['affected', 'missing'].includes(q.change)))
          "
          variant="outline"
          @click="emit('deliver')"
          >{{ p.applied ? '重放答复回执' : '重新核对并接续' }}</Button
        >
        <Button variant="outline" @click="emit('restart')">模拟原端重启</Button>
        <Button v-if="!p.applied" variant="outline" @click="emit('unknown')">模拟进程退出未知</Button>
        <small v-if="p.replays">已拦截 {{ p.replays }} 次重复投递</small>
      </template>
    </div>
  </section>
</template>

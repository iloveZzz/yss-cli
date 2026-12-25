<script setup lang="ts">
import { ref } from 'vue'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import type { Pilot } from './pilot'

import type { Task } from './model'
defineProps<{ p: Pilot; t: Task }>()
const emit = defineEmits<{ sign: [value: Pilot['sign'], reason: string] }>()
const reason = ref('')
function send(value: Pilot['sign']) {
  emit('sign', value, reason.value.trim())
  reason.value = ''
}
</script>
<template>
  <div class="setupbox">
    <b>业务验收 · 取消后补建</b>
    <p>仅核对 M2 × B7。旧 A9 保持取消，次日查回一条新计划。其他权限和查询场景不在本次范围。</p>
    <div class="checksummary">
      <b>工程交付</b><span>已交付至本地 · {{ p.deliveredAt }}</span> <b>业务确认</b
      ><span>{{
        { none: '尚未送验', pending: '待苏晴确认', returned: '待林舟补充', accepted: '苏晴已确认本分支' }[
          p.sign
        ]
      }}</span>
    </div>
    <template v-if="p.member === 'engineer' && ['none', 'returned'].includes(p.sign)">
      <Textarea
        v-if="p.sign === 'returned'"
        v-model="reason"
        rows="2"
        aria-label="补充材料"
        placeholder="说明补充了哪些材料"
      />
      <Button :disabled="!p.shared || (p.sign === 'returned' && !reason.trim())" @click="send('pending')">{{
        !p.shared ? '需先开启频道共享' : p.sign === 'none' ? '请苏晴验收此分支' : '补充并重新送审'
      }}</Button>
    </template>
    <template v-if="p.sign === 'pending' && p.member === 'product'">
      <Textarea v-model="reason" aria-label="验收意见" rows="2" placeholder="退回时须说明原因" />
      <div class="linebuttons">
        <Button variant="outline" :disabled="!reason.trim()" @click="send('returned')">退回补充</Button>
        <Button @click="send('accepted')">确认此分支通过</Button>
      </div>
    </template>
    <small v-for="(line, i) in p.feedback" :key="i">{{ line }}</small>
  </div>
</template>

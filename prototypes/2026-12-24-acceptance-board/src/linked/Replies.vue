<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { questions } from './sample'
import type { Linked } from './useLinked'
const {app}=defineProps<{app:Linked}>()
const {draft,answers,canReply,answer,received,pending,role}=app
</script>
<template>
  <div class="ask">
    <div v-for="(q,i) in questions" :key="q.title" class="question">
      <h3>{{i+1}}. {{q.title}}</h3>
      <small>{{q.hint}}</small>
      <div v-if="answers[i]" class="receipt" role="status">{{answers[i]}} · {{received?'原端已接收 14:47':'已保存，等待原端接收'}}</div>
      <div v-else class="flexline">
        <Button v-for="choice of q.choices" :key="choice" variant="outline" :aria-pressed="draft[i]===choice" :disabled="!canReply" @click="draft[i]=choice">{{choice}}</Button>
        <i class="grow"/>
        <Button :disabled="!draft[i]||!canReply" @click="answer(i)">保存第{{i+1}}题</Button>
      </div>
    </div>
    <div v-if="!canReply" class="caution">{{role==='reader'?'只读，等待林舟答复。':'当前状态待更新，请刷新后再答复。'}}</div>
    <div v-if="!pending&&!received" class="flexline" role="status">答复已保存，任务仍在等待中。<Button v-if="canReply" variant="outline" @click="received=true">模拟接收</Button></div>
    <div v-if="received" class="receipt" role="status">14:47 原端已接收，返回继续执行的记录。尚无新增实测或签收。</div>
  </div>
</template>

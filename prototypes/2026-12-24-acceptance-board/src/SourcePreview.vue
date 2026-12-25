<script setup lang="ts">
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { ChevronRight, MessagesSquare, GitFork, MessageSquareText, BookOpenCheck } from '@lucide/vue'
import { type Task, byId, source, status, tone, digest, lineage, owners } from './model'
const props = defineProps<{ item: Task; tasks: Task[]; assigned: string }>()
defineEmits<{ ac: [id: string]; open: [t: Task]; request: [] }>()
const trail = computed(() => [...lineage(props.item, props.tasks), props.item])
const root = computed(() => trail.value[0]!)
</script>
<template>
  <div v-if="item.bot" class="originpanel">
    <div class="originbar">
      <MessagesSquare />{{
        root.id === 50
          ? 'SCRM 研发群 · 取消提醒与补建'
          : item.bot.kind === '单聊'
            ? '测试 Bot · 单聊'
            : 'SCRM 研发群 · 就诊登记'
      }}<small>模拟回放</small>
    </div>
    <div class="prompt">
      {{
        root.id === 50
          ? '按已授权范围持续推进提醒取消和补建，独立审查并联调，止于本地候选。'
          : root.id === 40
            ? '按移动端 MVP 核对就诊登记、判重和分步恢复。阶段校验只生成候选，先不要写回。'
            : '请查清跟进保存失败、结果未知和保存成功时的不同表现。'
      }}
    </div>
    <h3>
      {{ item.parent ? '原始委派路径' : '原话题' }}<small>　{{ item.bot.project }}</small>
    </h3>
    <div class="originroute" v-for="(node, i) in trail" :key="node.id" :style="{ marginLeft: i * 14 + 'px' }">
      <GitFork v-if="i" /><Button v-if="node !== item" variant="ghost" @click="$emit('open', node)"
        >#{{ node.id }} {{ node.title }}<ChevronRight /></Button
      ><strong v-else>#{{ node.id }} {{ node.title }}</strong>
    </div>
    <div class="runinfo">
      <div class="person">
        <img :src="owners[item.owner] || owners['审查 Bot']" alt="" />{{ item.owner }} · {{ source(item)
        }}<span class="grow" /><b :class="tone(item)">{{ status(item) }}</b>
      </div>
      <p>{{ item.bot.result }}</p>
      <div v-for="attempt in item.bot.attempts" :key="attempt" class="attempt">{{ attempt }}</div>
    </div>
    <div v-if="item.id === 32" class="callout">
      <b><MessageSquareText />#40 转问 · {{ assigned }}</b>
      <p>建档后权限发生变化，先核对哪种情况？</p>
      <Button variant="outline" @click="$emit('request')">查看答复与接续</Button>
    </div>
    <div v-else-if="item.id === 28" class="callout">
      <b>隔离候选 · {{ item.bot.result.includes('已审阅') ? '已审阅' : '等待审阅' }}</b
      >请在原委派的工作树结果中查看差异。审阅、接收、写回和验收分别记录，当前预览不执行这些操作。
    </div>
    <p v-else-if="item.id === 21" class="footnote">只有原委派允许重试且权限有效时，才可在 Bot 工作区重试。</p>
    <h3>Spec 引用 · {{ item.bot.scope }}</h3>
    <template v-if="item.ids.length">
      <small>pd-spec · 移动端 MVP · 正文 {{ digest }}</small>
      <Button v-for="id in item.ids" :key="id" variant="outline" class="related" @click="$emit('ac', id)"
        ><BookOpenCheck />{{ id }} {{ byId(id).title }}<ChevronRight
      /></Button>
    </template>
    <p v-else>
      {{ item.bot.reference }} ·
      {{
        item.bot.scope === '旧版'
          ? '原版本与当前正文不同，仅保留原记录。'
          : '简报只出现了编号，未明确本轮覆盖条件。'
      }}不计入本版关联。
    </p>
  </div>
</template>

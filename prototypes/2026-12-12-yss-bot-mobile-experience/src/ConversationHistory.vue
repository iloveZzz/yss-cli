<script setup lang="ts">
import { ChevronDown, MessagesSquare } from '@lucide/vue'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { Button } from '@/components/ui/button'
import FeltAvatar from './FeltAvatar.vue'
import type { Task } from './model'

defineEmits<{ toggle: [opened: boolean] }>()
const props = defineProps<{ task: Pick<Task, 'id' | 'host' | 'bot'> }>()
const notes =
  props.task.id === 'sync'
    ? [
        '比对失败订单的重试顺序',
        '已按订单号整理同步日志。',
        '检查是否漏发',
        '发现两条重试记录，正在对比时序。',
      ]
    : [
        '核对重复提交时的处理顺序',
        '已找到同一请求的第二次扣减记录。',
        '检查库存不足时的返回结果',
        '库存不足时应终止扣减，等待补充测试。',
        '比较两次执行的日志',
        '已将相同订单的两条记录归入同一组。',
        '保留原有异常处理',
        '已核对异常处理和重试边界。',
      ]
</script>
<template>
  <Collapsible v-slot="{ open }" class="history-fold" @update:open="$emit('toggle', $event)">
    <CollapsibleTrigger as-child>
      <Button variant="ghost" class="item history-trigger">
        <MessagesSquare />会话记录 <span>{{ notes.length }}</span
        ><ChevronDown />
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent force-mount :inert="!open" :aria-hidden="!open">
      <div class="fold" :data-state="open ? 'open' : 'closed'">
        <div class="fold-clip">
          <div class="stack history-list">
            <div
              v-for="(text, i) in notes"
              :key="i"
              :class="i % 2 ? 'reply' : 'bubble'"
              role="group"
              :aria-label="i % 2 ? task.bot : '我'"
            >
              <FeltAvatar v-if="i % 2" :bot="task.bot" :host="task.host" /><span class="message">{{
                text
              }}</span>
            </div>
          </div>
        </div>
      </div></CollapsibleContent
    >
  </Collapsible>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { CircleCheck, CircleAlert, Clock3, CircleDashed, GitMerge, ArrowDownToLine } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
const props = defineProps<{ value: string }>()
const tone = computed(() => {
  if (/已合并/.test(props.value)) return ['violet', GitMerge]
  if (/异常|阻塞|失败|不可用|未授权|缺失/.test(props.value)) return ['red', CircleAlert]
  if (/已完成|正常|可用|可确认|已接收|已连接|已授权|已答复|就绪|通过|已核实/.test(props.value))
    return ['green', CircleCheck]
  if (/待接收/.test(props.value)) return ['blue', ArrowDownToLine]
  if (/需|提醒|待/.test(props.value)) return ['amber', Clock3]
  return [/关闭|归档|未配置|停用|离线/.test(props.value) ? 'gray' : 'blue', CircleDashed]
})
</script>
<template>
  <Badge variant="secondary" class="status" :data-tone="tone[0]"
    ><component :is="tone[1]" />{{ value }}</Badge
  >
</template>

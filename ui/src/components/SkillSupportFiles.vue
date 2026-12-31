<script setup lang="ts">
import { computed } from 'vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { BotSkill } from '@/services/workbench-bots'

const props = defineProps<{ source: BotSkill; alternatives?: BotSkill[] }>()
const files = computed(() => Object.entries(props.source.supportFiles ?? {}).map(([path, digest]) => ({
  path, digest,
  different: digest && props.alternatives?.some(other => other.id !== props.source.id &&
    other.supportFiles?.[path] && other.supportFiles[path] !== digest),
})))
const missing = computed(() => files.value.filter(file => !file.digest).length)
</script>

<template>
  <Collapsible v-if="files.length" class="text-xs leading-relaxed wrap-anywhere">
    <CollapsibleTrigger class="text-left underline underline-offset-2">
      配套文件 {{ files.length }} 项<span v-if="missing"> · {{ missing }} 项未核实</span>
      <span v-if="files.some(f => f.different)"> · 来源间有差异</span>
    </CollapsibleTrigger>
    <CollapsibleContent>
      <ul>
        <li v-for="file in files" :key="file.path" class="mt-1">
          {{ file.path }} · {{ file.digest ? file.digest.slice(0, 12) : '缺失或不可读' }}
          <span v-if="file.different"> · 与其他来源不同</span>
        </li>
      </ul>
      <p class="text-muted-foreground">仅核对当前来源的文件摘要，不计入技能绑定。读取工程文件和运行脚本需另有权限。</p>
    </CollapsibleContent>
  </Collapsible>
</template>

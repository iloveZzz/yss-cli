<script setup lang="ts">
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { EngineeringCatalog, EngineeringInspection, EngineeringSource } from '@/services/workbench-engineering'
import { objectValue } from '@/services/workbench-platform'

const props = defineProps<{ catalog: EngineeringCatalog; inspection: EngineeringInspection; busy: boolean }>()
defineEmits<{ compare: [] }>()
const receipt = computed(() => objectValue(objectValue(props.inspection.doctor).installation))
const installed = computed(() => typeof receipt.value.bundleDigest === 'string' ? receipt.value.bundleDigest : '')
const current = computed(() => props.inspection.bundleDigest || props.catalog.bundleDigest)
const same = computed(() => !!installed.value && !!current.value && installed.value === current.value)
const versions = computed(() => [
  { label: '工作台服务', version: props.catalog.workbench?.version, source: props.catalog.workbench?.source },
  { label: '工程 CLI', version: props.inspection.processVersion, source: props.inspection.processSource ?? props.catalog.processSource },
  { label: '随包模板', source: props.inspection.source ?? props.catalog.scaffold.source, digest: current.value },
  { label: '工程实装', source: objectValue(receipt.value.source) as EngineeringSource, digest: installed.value },
])
const states: Record<string, string> = { committed: '已提交', clean: '已提交', modified: '工作树', 'working-tree': '工作树', snapshot: '构建快照' }
</script>

<template>
  <div class="version-check">
    <div class="flex flex-wrap items-center gap-2">
      <strong v-if="!installed || !current">模板版本待核实</strong>
      <strong v-else>{{ same ? '实装与随包模板一致' : '实装与随包模板不同' }}</strong>
      <span v-if="installed && current && !same" class="font-mono text-xs">{{ installed.slice(0, 10) }} → {{ current.slice(0, 10) }}</span>
      <Button v-if="catalog.operations.some(o => o.id === 'sync')" size="sm" variant="outline" type="button"
        :disabled="busy" @click="$emit('compare')">查看同步差异</Button>
    </div>
    <p v-if="!same" class="muted">本地差异按上次安装记录计算。同步预览沿用原安装范围和项目变量，不写入工程。</p>
    <p v-if="inspection.bundleDigest && inspection.bundleDigest !== catalog.bundleDigest" class="warning-text">
      CLI 随包内容已变更。下方按本次检查显示，选择配方前请刷新可用操作。
    </p>
    <Collapsible>
      <CollapsibleTrigger>核对工作台、CLI 和模板来源</CollapsibleTrigger>
      <CollapsibleContent>
        <dl class="grid gap-2 py-2 text-xs">
          <div v-for="row in versions" :key="row.label">
            <dt class="font-medium">{{ row.label }} {{ row.version }}
              <span class="muted">{{ states[row.source?.state ?? ''] ?? '来源待核实' }}</span>
            </dt>
            <dd v-if="row.source?.commit">提交 <code>{{ row.source.commit }}</code></dd>
            <dd v-if="row.source?.snapshot">快照 <code>{{ row.source.snapshot }}</code></dd>
            <dd v-if="row.digest">随包摘要 <code>{{ row.digest }}</code></dd>
          </div>
        </dl>
      </CollapsibleContent>
    </Collapsible>
  </div>
</template>

<style scoped>
.version-check { display: grid; gap: 6px; padding-block: 10px; overflow-wrap: anywhere; }
</style>

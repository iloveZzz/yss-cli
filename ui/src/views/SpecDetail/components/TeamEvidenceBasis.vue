<script setup lang="ts">
import { computed } from 'vue'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import type { EvidenceBasis, TeamRound } from '@/services/workbench-team'

const props = defineProps<{ round: TeamRound; repository: string }>()
const basis = defineModel<EvidenceBasis>({ required: true })
const emptyInputs = defineModel<boolean>('emptyInputs', { required: true })
const participants = computed(() => [...new Set(props.round.goal.value.steps.map(step => step.repository))]
  .filter(repository => repository !== props.repository))
const version = '([a-f0-9]{40}|[a-f0-9]{64})'
</script>
<template>
  <fieldset class="grid min-w-0 gap-2 rounded-md border bg-muted/20 p-2 text-xs [overflow-wrap:anywhere]">
    <legend class="px-1 font-medium">实际受测版本与输入</legend>
    <p>{{ repository }} · 请填写本次实测的提交或交付件摘要。轮次基线不能代替实测记录。</p>
    <label class="grid min-w-0 gap-1">受测版本
      <Input v-model.trim="basis.version" :pattern="version" required placeholder="40 或 64 位十六进制摘要" />
    </label>
    <label class="grid min-w-0 gap-1">受测组件摘要（选填）
      <Input v-model.trim="basis.component" pattern="[a-f0-9]{64}" placeholder="换包后核实组件复用时填写" />
    </label>
    <label class="grid min-w-0 gap-1">实际受测环境
      <Input v-model.trim="basis.environment" maxlength="4000" />
    </label>
    <p v-if="participants.length" class="text-muted-foreground">
      其他参与仓库 · {{ participants.join('、') }}。联调与终点请列出全部适用输入。
    </p>
    <div v-for="(input, index) in basis.inputs" :key="index" class="grid min-w-0 gap-1">
      <label class="grid min-w-0 gap-1">输入仓库
        <Input v-model.trim="input.repository" required placeholder="仓库标识" />
      </label>
      <label class="grid min-w-0 gap-1">实际输入版本
        <Input v-model.trim="input.version" required :pattern="version" />
      </label>
      <Button type="button" size="sm" variant="ghost" class="justify-self-start" @click="basis.inputs.splice(index, 1)">移除此输入</Button>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <Button type="button" size="sm" variant="outline"
        @click="emptyInputs = false; basis.inputs.push({ repository: participants.find(repo => !basis.inputs.some(row => row.repository === repo)) ?? '', version: '' })">
        添加实际输入
      </Button>
      <label v-if="!basis.inputs.length" class="flex items-center gap-2">
        <Checkbox v-model="emptyInputs" />本次无其他仓库输入
      </label>
    </div>
    <details v-if="round.progress.deliveries?.length">
      <summary class="cursor-pointer text-muted-foreground">查看最近受理的交付版本</summary>
      <p v-for="entry in round.progress.deliveries" :key="entry.repository">{{ entry.repository }} · {{ entry.version }}</p>
    </details>
  </fieldset>
</template>

<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import type { Signoff } from '@/services/acceptance-board'

const props = defineProps<{ clauses: string[] }>()
const rows = defineModel<Signoff[]>({ required: true })
function toggle(row: Signoff, id: string, checked: boolean) {
  row.clauses = checked ? [...row.clauses, id] : row.clauses.filter((c) => c !== id)
}
function outside(row: Signoff) {
  return row.clauses.filter((id) => !props.clauses.includes(id))
}
function add() {
  rows.value = [...rows.value, { branch: '', clauses: props.clauses.length === 1 ? [...props.clauses] : [] }]
}
</script>
<template>
  <div class="acb-box">
    <b>必须签收的分支 · {{ rows.length }}</b>
    <small>填写实测场景名称，只勾选该场景须签收的验收条件。</small>
    <fieldset v-for="(row, index) in rows" :key="index" class="signoff-item">
      <legend>场景 {{ index + 1 }}</legend>
      <div class="acb-line">
        <Input v-model="row.branch" :aria-label="'签收场景 ' + (index + 1)" placeholder="例如，拒绝转交" />
        <Button variant="ghost" :aria-label="'移除场景 ' + (index + 1)" @click="rows.splice(index, 1)">移除</Button>
      </div>
      <div class="acb-line">
        <label v-for="id in clauses" :key="id" class="acb-line">
          <Checkbox :model-value="row.clauses.includes(id)" @update:model-value="toggle(row, id, $event === true)" />{{ id }}
        </label>
      </div>
      <div v-if="outside(row).length" class="acb-line" role="alert">
        <span>{{ outside(row).join('、') }} 已不在本次范围，请恢复原选或调整签收条件。</span>
        <Button variant="outline" @click="row.clauses = row.clauses.filter((id) => clauses.includes(id))">移除范围外条件</Button>
      </div>
    </fieldset>
    <Button variant="outline" :disabled="rows.length >= 200" @click="add">添加签收场景</Button>
  </div>
</template>
<style scoped>
.signoff-item {
  min-width: 0;
  margin: 0;
  padding: 0.4rem 0;
}
.signoff-item .acb-line {
  flex-wrap: wrap;
  gap: 0.5rem;
}
.signoff-item input {
  min-width: 8rem;
  flex: 1;
}
</style>

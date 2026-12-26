<script setup lang="ts">
import { nextTick, ref } from 'vue'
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
const scope = ref<HTMLElement>()
async function focusBranch(index: number) {
  await nextTick()
  const branches = scope.value?.querySelectorAll<HTMLInputElement>('.signoff-item input[data-branch]')
  const target = branches?.[index] ?? branches?.[index - 1] ?? scope.value?.querySelector<HTMLButtonElement>('[data-add]')
  target?.focus()
}
function remove(index: number) {
  rows.value = rows.value.filter((_, i) => i !== index)
  void focusBranch(index)
}
function add() {
  const next = rows.value.length
  rows.value = [...rows.value, { branch: '', clauses: props.clauses.length === 1 ? [...props.clauses] : [] }]
  void focusBranch(next)
}
</script>
<template>
  <div ref="scope" class="acb-box">
    <b>签收场景 · {{ rows.length }}</b>
    <fieldset v-for="(row, index) in rows" :key="index" class="signoff-item">
      <legend>场景 {{ index + 1 }} · 已选 {{ row.clauses.length }} 条</legend>
      <div class="acb-line">
        <Input v-model="row.branch" data-branch :aria-label="'签收场景 ' + (index + 1)" placeholder="实测场景名称，如拒绝转交" />
        <Button variant="ghost" :aria-label="'移除场景 ' + (index + 1)" @click="remove(index)">移除</Button>
      </div>
      <div class="acb-line signoff-clauses">
        <button v-if="clauses.length > 1" class="accent" type="button" @click="row.clauses = clauses.every(id => row.clauses.includes(id))
          ? outside(row) : [...outside(row), ...clauses]">{{ clauses.every(id => row.clauses.includes(id)) ? '取消全选' : '全选本次条款' }}</button>
        <label v-for="id in clauses" :key="id" class="acb-line">
          <Checkbox :model-value="row.clauses.includes(id)" @update:model-value="toggle(row, id, $event === true)" />{{ id }}
        </label>
      </div>
      <div v-if="outside(row).length" class="acb-line" role="alert">
        <span>{{ outside(row).join('、') }} 已移出本次范围。</span>
        <Button variant="outline" @click="row.clauses = row.clauses.filter((id) => clauses.includes(id))">移除范围外条件</Button>
      </div>
    </fieldset>
    <Button data-add variant="outline" :disabled="rows.length >= 200" @click="add">添加签收场景</Button>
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
.signoff-clauses {
  max-height: 12rem;
  overflow: auto;
  padding: 0.25rem;
}
.signoff-clauses label {
  cursor: pointer;
  min-height: 1.75rem;
}
.signoff-item input {
  min-width: 8rem;
  flex: 1;
}
</style>

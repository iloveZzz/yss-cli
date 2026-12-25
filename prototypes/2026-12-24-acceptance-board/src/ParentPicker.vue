<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Search, FolderTree, Check, CornerDownRight } from '@lucide/vue'
import { fr, lineage, type Task } from './model'
import { candidates, parentKey } from './planning'
const props = defineProps<{ item: Task; tasks: Task[] }>()
const selected = defineModel<string>({ required: true })
const q = ref('')
const rows = computed(() => candidates(props.item, props.tasks))
const results = computed(() =>
  rows.value.filter((r) =>
    (r.task.id + ' #' + r.task.id + ' ' + r.task.title + ' ' + r.task.primary + ' ' + fr[r.task.primary])
      .toLowerCase()
      .includes(q.value.trim().toLowerCase()),
  ),
)
const more = ref(false)
const root = computed(() => props.item.primary + ' · ' + fr[props.item.primary] + ' › 顶层')
const path = (key: string) =>
  key === 'root' ? root.value : rows.value.find((r) => r.key === key)?.path || '原位置已不可用'
const count = computed(
  () =>
    props.tasks.filter((t) => !t.bot && lineage(t, props.tasks).some((a) => a.id === props.item.id)).length,
)
</script>
<template>
  <section class="picker23">
    <h2>#{{ item.id }}　{{ item.title }}</h2>
    <p>当前上级　{{ path(parentKey(item)) }}</p>
    <label class="search23"
      ><Search /><Input aria-label="搜索上级" v-model="q" placeholder="搜索计划编号、标题或主需求"
    /></label>
    <fieldset>
      <legend>选择新上级 · 仅列出可见的个人计划</legend>
      <label :class="{ picked: selected === 'root' }">
        <input v-model="selected" type="radio" name="parent" value="root" />
        <FolderTree /><span
          >移至顶层<small>{{ root }}</small></span
        ><Check v-if="selected === 'root'" />
      </label>
      <div class="list23">
        <small>可选计划 · {{ results.filter(r => !r.reason).length }}</small>
        <template v-for="disabled in [false,true]" :key="String(disabled)">
        <Button v-if="disabled && results.some(r => r.reason) && !q.trim()" variant="ghost" @click="more = !more">
          不可选计划 · {{ results.filter(r => r.reason).length }} {{ more ? '收起' : '展开' }}
        </Button>
        <label v-for="r in results.filter(row => !!row.reason === disabled && (!disabled || q.trim() || more))"  :key="r.key" :class="{ picked: selected === r.key, invalid: !!r.reason }">
          <input v-model="selected" type="radio" name="parent" :value="r.key" :disabled="!!r.reason" />
          <CornerDownRight v-if="r.depth" />
          <span
            >#{{ r.task.id }} {{ r.task.title
            }}<small
              >{{ r.depth ? r.path.slice(0, r.path.lastIndexOf(' › ')) : r.task.primary }} ·
              {{ r.task.ids.join('、') }}（{{ r.task.ids.length }} 条验收）</small
            ></span
          >
          <small v-if="r.reason">{{ r.reason }}</small><Check v-else-if="selected === r.key" />
        </label>
        </template>
        <p v-if="!results.length">没有匹配的计划，请换个关键词。</p>
      </div>
    </fieldset>
    <div class="destination23" aria-live="polite">
      <b>{{ selected === parentKey(item) ? '位置未变化' : '移动后' }} · {{ count }} 项下级随行</b>
      <p>{{ path(selected) }} › #{{ item.id }} {{ item.title }}</p>
      <small>负责人、状态、提醒和验收关联保持不变。</small>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, CornerDownRight, FolderTree, Search } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { canManage } from '@/features/acceptance-board'
import type { Work, BoardAction, BoardSnapshot } from '@/services/acceptance-board'

const props = defineProps<{ task: Work; board: BoardSnapshot; busy: boolean }>()
const emit = defineEmits<{ move: [action: BoardAction]; cancel: [] }>()
const query = ref('')
const destination = ref(props.task.parent)
const personal = computed(() =>
  props.board.tasks.filter((w) => w.personal && w.owner === props.board.actor && canManage(w, props.board)),
)
const tree = computed(() => {
  const index = new Map(personal.value.map((t) => [t.id, t]))
  return personal.value.map((task) => {
    const path = [task]
    const visited = new Set([task.id])
    let id = task.parent
    while (id && !visited.has(id)) {
      const parent = index.get(id)
      if (!parent) break
      visited.add(id)
      path.unshift(parent)
      id = parent.parent
    }
    return { task, path, unavailable: !!id }
  })
})
const root = computed(() => (props.task.scope?.primary || '个人计划') + ' › 顶层')
const subtree = computed(() => tree.value.filter((row) => row.path.some((t) => t.id === props.task.id)))
const children = computed(() => subtree.value.filter((r) => r.task.id !== props.task.id).map((r) => r.task.id))
const candidates = computed(() =>
  tree.value.map(({ task: t, path, unavailable }) => {
    const scope = props.task.scope
    let reason = ''
    if (t.id === props.task.id) reason = '当前计划'
    else if (children.value.includes(t.id)) reason = '下级不能成为上级'
    else if (unavailable || t.blocked) reason = '原路径或范围不可用'
    else if (t.scope?.spec !== scope?.spec || t.scope?.version !== scope?.version) reason = '来源或版本不同'
    else if (t.scope?.primary !== scope?.primary) reason = '主需求不同'
    else if (subtree.value.some((r) => r.task.projects.some((p) => !t.projects.includes(p)))) reason = '工程范围不足'
    else if (subtree.value.some((r) => r.task.scope?.clauses.some((c) => !t.scope?.clauses.includes(c))))
      reason = '未覆盖全部验收'
    const prefix = [t.scope?.primary, ...path.slice(0, -1).map((p) => '#' + p.number + ' ' + p.title)]
      .filter(Boolean)
      .join(' › ')
    const label = '#' + t.number + ' ' + t.title
    return { t, reason, prefix, label, nested: path.length > 1 }
  }),
)
const matches = computed(() =>
  candidates.value.filter((r) => (r.prefix + ' ' + r.label).toLowerCase().includes(query.value.trim().toLowerCase())),
)
const available = computed(() => matches.value.filter(row => !row.reason))
const unavailable = computed(() => matches.value.filter(row => row.reason))
const expanded = ref(false)
watch(query, value => { expanded.value = !!value.trim() })
const locate = (id: string) => candidates.value.find((r) => r.t.id === id)
const path = (id: string) => {
  const row = locate(id)
  return !id ? root.value : row ? [row.prefix, row.label].filter(Boolean).join(' › ') : '原位置不可用'
}
const basis = computed(() =>
  JSON.stringify([props.task.revision, children.value, locate(destination.value)?.t.revision, path(destination.value)]),
)
const changed = ref(false)
watch(
  basis,
  () => {
    changed.value = true
  },
  { flush: 'sync' },
)
function choose(id: string) {
  destination.value = id
  changed.value = false
}
const valid = computed(
  () =>
    !props.busy &&
    !changed.value &&
    destination.value !== props.task.parent &&
    (!destination.value || locate(destination.value)?.reason === ''),
)
function submit() {
  if (!valid.value) return
  emit('move', {
    kind: 'move',
    parent: destination.value,
    targetRevision: locate(destination.value)?.t.revision,
    descendants: children.value,
  })
}
</script>
<template>
  <div class="acb-scroll plan-picker">
    <h3>#{{ task.number }}　{{ task.title }}</h3>
    <small>当前上级　{{ path(task.parent) }}</small>
    <div class="acb-search">
      <Search /><Input v-model="query" type="search" aria-label="搜索上级" placeholder="搜索计划编号、标题或主需求" />
    </div>
    <fieldset>
      <legend>选择新上级 · 仅列出可见的个人计划</legend>
      <label class="acb-line" :class="{ picked: !destination }">
        <input type="radio" name="destination" value="" :checked="!destination" @change="choose('')" />
        <FolderTree /><span
          >移至顶层<small>{{ root }}</small></span
        ><Check v-if="!destination" />
      </label>
      <div class="plan-options">
        <p>可选计划 · {{ available.length }}</p>
        <template v-for="(group, index) in [available, unavailable]" :key="index">
          <button v-if="index && group.length" class="accent" :aria-expanded="expanded" @click="expanded = !expanded">
            不可选计划 · {{ group.length }} {{ expanded ? '收起' : '展开' }}
          </button>
        <label v-for="row in (index && !expanded ? [] : group)"  :key="row.t.id" class="acb-line" :class="{ picked: destination === row.t.id }">
          <input
            type="radio"
            name="destination"
            :value="row.t.id"
            :checked="destination === row.t.id"
            :disabled="!!row.reason"
            @change="choose(row.t.id)"
          />
          <CornerDownRight v-if="row.nested" />
          <span
            >{{ row.label
            }}<small
              >{{ row.prefix }} · {{ row.t.scope?.clauses.join('、') }}（{{
                row.t.scope?.clauses.length || 0
              }}
              条验收）</small
            ></span
          >
          <small v-if="row.reason">{{ row.reason }}</small><Check v-else-if="destination === row.t.id" />
        </label>
        </template>
        <p v-if="!matches.length">没有匹配的计划。<button class="accent" @click="query = ''">清空搜索</button></p>
      </div>
    </fieldset>
    <div class="acb-box" aria-live="polite">
      <b>{{ destination === task.parent ? '位置未变化' : '移动后' }} · {{ children.length }} 项下级随行</b>
      <p>{{ path(destination) }} › #{{ task.number }} {{ task.title }}</p>
      <small>负责人、状态、提醒和验收关联保持不变。</small>
      <button v-if="changed" class="accent" @click="choose(task.parent)">计划已变化，重新选择</button>
    </div>
  </div>
  <footer>
    <div class="acb-line">
      <span class="grow" /><Button variant="outline" :disabled="busy" @click="emit('cancel')">取消</Button>
      <Button :disabled="!valid" @click="submit">确认移动</Button>
    </div>
  </footer>
</template>
<style scoped>
.plan-picker h3 {
  font-size: 17px;
}
.plan-picker .acb-search {
  flex: none;
  max-width: none;
}
.plan-picker label {
  padding: 9px 10px;
  cursor: pointer;
  border-radius: 7px;
  flex-wrap: nowrap;
}
.plan-picker label span {
  flex: 1;
  min-width: 0;
}
.plan-picker label > small {
  max-width: 30%;
}
.plan-picker input[type='radio'] {
  width: 15px;
  min-height: 15px;
  height: 15px;
  accent-color: var(--acb-accent);
  flex: none;
}
.plan-picker label:hover {
  background: var(--acb-tint);
}
.plan-picker label:has(:disabled) {
  color: var(--acb-muted);
  cursor: not-allowed;
}
.plan-picker .picked,
.plan-picker label:focus-within {
  box-shadow: inset 0 0 0 1px var(--acb-accent);
  color: var(--acb-accent);
}
.plan-options {
  border-block: 1px solid var(--acb-line);
  max-height: 36dvh;
  overflow: auto;
}
@media (width<430px) {
  .plan-picker label {
    padding-inline: 4px;
    flex-wrap: wrap;
  }
  .plan-picker label > small {
    flex-basis: 100%;
    max-width: none;
    padding-inline-start: 24px;
  }
}
</style>

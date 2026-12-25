<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  ChevronRight,
  UserRoundPlus,
  ListTodo,
  ChevronDown,
  CircleDashed,
  CircleDot,
  Clock3,
  CircleCheck,
  Plus,
  Layers3,
  ChevronsDownUp,
  ChevronsUpDown,
  TriangleAlert,
  CornerDownRight,
  FolderTree,
  MessagesSquare,
  MessageCircleQuestion,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { lead, progress, groupKey, phase, phases } from './team'
import { active, fr, lineage, owners, status, tone, source, resultHint, finish, type Task } from './model'
const props = defineProps<{
  tasks: Task[]
  shown: Task[]
  filtering: boolean
  product: boolean
  grouping: string
}>()
const emit = defineEmits<{
  open: [t: Task]
  bot: [id: number]
  origin: [t: Task]
  add: [t: Task]
  handle: [t: Task]
  scope: [id: string]
  ac: [id: string]
}>()
const closed = defineModel<string[]>('closed', { required: true })
const marker = defineModel<number>('marker')
const icon = [CircleDashed, CircleDot, Clock3, CircleCheck]
const tree = ref<HTMLElement>()
const filterCollapse = ref<string[]>([])
watch(
  () => props.shown.map((t) => t.id).join(),
  () => {
    filterCollapse.value = []
  },
)
const folds = computed(() => (props.filtering ? filterCollapse.value : closed.value))
function setFolded(values: string[]) {
  if (props.filtering) filterCollapse.value = values
  else closed.value = values
}
function toggle(key: string) {
  setFolded(folds.value.includes(key) ? folds.value.filter((k) => k !== key) : [...folds.value, key])
}
const childrenByParent = computed(() => {
  const groups = new Map<number, Task[]>()
  for (const child of props.tasks) {
    if (!child.parent) continue
    if (!groups.has(child.parent)) groups.set(child.parent, [])
    groups.get(child.parent)!.push(child)
  }
  return groups
})
const direct = (t: Task) => childrenByParent.value.get(t.id) ?? []
const matched = computed(() => new Set(props.shown.map((t) => t.id)))
const included = computed(() => new Set(props.shown.flatMap((x) => [x, ...lineage(x, props.tasks)])))
const groups = computed(() => {
  const key = (t: Task) => groupKey(t, props.grouping)
  const nested = ['goal', 'fr'].includes(props.grouping)
  const keys = [...new Set(props.tasks.map(key))]
  return keys
    .map((k) => {
      const all = props.tasks.filter(
        (t) => key(t) === k && (nested ? included.value.has(t) : matched.value.has(t.id)),
      )
      const items = all.filter((t) => matched.value.has(t.id))
      const children = (parent?: number) =>
        nested ? all.filter((t) => t.parent === parent) : parent === undefined ? all : []
      const rows: { t: Task; depth: number; subs: Task[] }[] = []
      function descend(parent?: number, depth = 0) {
        for (const t of children(parent)) {
          const subs = children(t.id)
          rows.push({ t, depth, subs })
          if (!folds.value.includes(String(t.id))) descend(t.id, depth + 1)
        }
      }
      descend()
      return {
        k,
        items,
        rows,
        total: active.filter((a) => a.fr.includes(k)).length,
        pending: items.filter((x) => x.todo && !x.handled).length,
      }
    })
    .filter((g) => g.items.length)
})
const emptyFR = computed(() => Object.keys(fr).filter((k) => !props.tasks.some((x) => x.primary === k)))
const foldKeys = computed(() => [
  ...groups.value.map((g) => g.k),
  ...props.tasks.filter((x) => props.tasks.some((y) => y.parent === x.id)).map((x) => String(x.id)),
])
function collapse() {
  setFolded(foldKeys.value)
}
function reveal(t: Task) {
  const path = [groupKey(t, props.grouping), t.primary, ...lineage(t, props.tasks).map((x) => String(x.id))]
  setFolded(folds.value.filter((k) => !path.includes(k)))
  marker.value = t.id
  nextTick(() =>
    tree.value?.querySelector<HTMLElement>('[data-node="' + t.id + '"]')?.scrollIntoView({ block: 'center' }),
  )
}
function openTask(item: Task) {
  marker.value = item.id
  emit('open', item)
}
defineExpose({ reveal })
</script>
<template>
  <div class="hierarchy" ref="tree">
    <div class="treeheader">
      <div><FolderTree />交付目标 / 子任务 <span v-if="filtering">· 含上级路径</span></div>
      <div class="skillcol">当前进展 / 下一步</div>
      <div class="accol">对应验收</div>
      <div class="ownercol">负责人 / 执行者</div>
      <div class="statecol">工作状态</div>
      <div class="foldall">
        <Button variant="ghost" title="全部展开" aria-label="全部展开" @click="setFolded([])"
          ><ChevronsUpDown /></Button
        ><Button variant="ghost" title="全部收起" aria-label="全部收起" @click="collapse"
          ><ChevronsDownUp
        /></Button>
      </div>
    </div>
    <section v-for="g in groups" :key="g.k" class="treegroup">
      <div class="reqrow">
        <Button variant="ghost" class="reqname" :aria-expanded="!folds.includes(g.k)" @click="toggle(g.k)">
          <component :is="folds.includes(g.k) ? ChevronRight : ChevronDown" /><Layers3 class="layers" />
          <span v-if="fr[g.k]">{{ g.k }}</span><strong>{{ fr[g.k] || g.k }}</strong>
          <small>{{ filtering ? '匹配 ' : '' }}{{ g.items.length }} 项工作</small>
        </Button>
        <span v-if="g.pending" class="reqtodo"><ListTodo />{{ g.pending }} 待我处理</span>
        <Button v-if="fr[g.k]" class="allacs" variant="ghost" @click="emit('scope', g.k)"
          >本期 {{ g.total }} 条验收<ChevronRight
        /></Button>
      </div>
      <template v-if="!folds.includes(g.k)">
        <div
          v-for="{ t, depth, subs } in g.rows"
          :key="t.id"
          class="branch"
          :style="{ '--depth': depth }"
          :class="{ marked: marker === t.id, ancestor: !matched.has(t.id) }"
          :data-node="t.id"
        >
          <div class="treeline">
            <div class="node">
              <span v-for="i in depth + 1" :key="i" class="edge" aria-hidden="true" />
              <Button
                v-if="subs.length"
                variant="ghost"
                class="twig"
                :aria-label="'展开或收起 #' + t.id"
                :aria-expanded="!folds.includes(String(t.id))"
                @click="toggle(String(t.id))"
                ><component :is="folds.includes(String(t.id)) ? ChevronRight : ChevronDown"
              /></Button>
              <span v-else class="twig spacer" />
              <Button variant="ghost" class="nodebtn" @click="openTask(t)">
                <component :is="tone(t) === 'treeblocked' ? TriangleAlert : icon[t.stage]" :class="tone(t)" />
                <span class="nodenum">#{{ t.id }}</span
                ><span :class="{ parenttitle: subs.length }">{{ t.title }}</span
                ><span
                  v-if="
                    (!t.parent && !t.bot) || resultHint(t) || (!['goal', 'fr'].includes(grouping) && t.parent)
                  "
                  class="originlabel"
                  :class="{ plan: !t.bot, amber: t.bot && resultHint(t) }"
                  >{{
                    !['goal', 'fr'].includes(grouping) && t.parent
                      ? '上级 #' + t.parent
                      : resultHint(t) || source(t)
                  }}</span
                >
                <small class="mini-progress"
                  ><b>{{ lead(t) }}</b> · {{ progress(t)
                  }}<span v-if="direct(t).length" class="mini-total">
                    · {{ direct(t).filter(finish).length }}/{{ direct(t).length }} 子任务</span
                  ></small
                >
              </Button>
              <Button
                v-if="direct(t).length"
                class="childcount"
                variant="ghost"
                :title="'直接子任务完成 ' + direct(t).filter(finish).length + ' / ' + direct(t).length"
                @click="subs.length ? toggle(String(t.id)) : openTask(t)"
                ><span class="meter22" aria-hidden="true"
                  ><i
                    :style="{
                      width: (100 * direct(t).filter(finish).length) / direct(t).length + '%',
                    }" /></span
                >{{ direct(t).filter(finish).length }}/{{ direct(t).length }} 子任务</Button
              >
            </div>
            <div class="skillcol" :title="progress(t)">
              <span
                :class="{
                  attention: (t.id === 53 && status(t) === '首测失败') || !!t.blocked || phase(t) === 3,
                }"
                >{{ progress(t) }}</span
              >
            </div>
            <div class="accol">
              <span class="dimref" v-if="!t.ids.length">{{
                !t.primary
                  ? '工程维护'
                  : t.bot?.scope === '旧版'
                    ? '旧版参考'
                    : t.bot?.scope === '本版明确'
                      ? '仅需求'
                      : '未明确范围'
              }}</span>
              <Button
                v-else
                variant="ghost"
                class="treeac"
                :title="t.ids.join('、')"
                @click="t.ids.length === 1 ? emit('ac', t.ids[0]) : emit('open', t)"
                >{{ t.ids.length === 1 ? t.ids[0] : t.ids.length + ' 条验收' }}</Button
              >
            </div>
            <div class="ownercol">
              <Button
                v-if="t.bot && t.owner !== '未配置' && t.owner !== '林舟'"
                variant="ghost"
                class="b20-assignee"
                :aria-label="'打开 #' + t.id + ' ' + t.owner + ' 的话题'"
                :title="'查看 ' + t.owner + ' 的话题'"
                @click="emit('bot', t.id)"
                ><img :src="owners[t.owner] || owners['审查 Bot']" alt="" /><span
                  >{{ lead(t) }}<small> · {{ t.owner }}</small></span
                ></Button
              ><template v-else>
                <img
                  v-if="t.owner !== '未配置'"
                  :src="owners[t.owner] || owners['审查 Bot']"
                  alt=""
                /><UserRoundPlus v-else class="vacant22" /><span
                  >{{ lead(t) }}<small v-if="t.bot"> · {{ t.owner }}</small></span
                >
              </template>
            </div>
            <div class="statecol" :title="status(t)">
              <span
                :class="[
                  'flag f' + phase(t),
                  { issue22: tone(t) === 'treeblocked', unassigned22: t.owner === '未配置' },
                ]"
                >{{
                  status(t) === '待配置 Bot'
                    ? '待配置'
                    : phase(t) === 4 || tone(t) === 'treeblocked'
                      ? status(t)
                      : phases[phase(t)]
                }}</span
              >
            </div>
            <div class="addcol">
              <Button
                v-if="t.bot && (product || t.work || (t.id >= 50 && t.id <= 53) || t.id === 32)"
                variant="ghost"
                @click="openTask(t)"
                :aria-label="'处理 #' + t.id"
                ><ChevronRight
              /></Button>
              <Button
                v-else-if="t.bot"
                variant="ghost"
                :aria-label="'查看 #' + t.id + ' 原会话'"
                title="查看原会话"
                @click="emit('origin', t)"
                ><MessagesSquare
              /></Button>
              <Button
                v-else
                variant="ghost"
                :aria-label="'为 #' + t.id + ' 添加子任务'"
                title="添加子任务"
                @click="emit('add', t)"
                ><Plus
              /></Button>
            </div>
          </div>
          <div v-if="t.todo" class="treeaction" :class="{ handled: t.handled }">
            <span v-for="i in depth + 2" :key="i" class="edge" aria-hidden="true" />
            <CornerDownRight /><MessageCircleQuestion v-if="t.bot" /><Checkbox
              v-else
              :aria-label="'切换待办 #' + t.id"
              :model-value="!!t.handled"
              @update:model-value="emit('handle', t)"
            />
            <Button variant="ghost" @click="openTask(t)">{{ t.todo }}</Button><small>{{
              t.handled ? '已处理' : t.bot ? '去处理' : '个人提醒'
            }}</small>
          </div>
        </div>
      </template>
    </section>
    <div v-if="!filtering && grouping === 'fr'" class="unowned">
      <span>未设为主需求</span
      ><Button v-for="k in emptyFR" :key="k" variant="ghost" @click="emit('scope', k)"
        >{{ k }} · {{ fr[k] }}</Button
      >
    </div>
  </div>
</template>

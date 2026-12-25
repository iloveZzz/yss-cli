<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Check, ChevronRight, FolderGit2 } from '@lucide/vue'
import { byId, fr, stages, type Task } from './model'
import { origins, planForm, type PlanForm } from './planning'
import Choice from './Choice.vue'
import ClauseScope from './ClauseScope.vue'
const props = defineProps<{ inline?: boolean; ids: string[]; parent?: Task; tasks: Task[]; projects: string[] }>()
const form = defineModel<PlanForm>({ required: true })
const emit = defineEmits<{ adjust: []; close: []; open: [id: number]; save: [primary: string] }>()
const options = computed(() => origins(form.value.ids))
const primary = computed(
  () =>
    props.parent?.primary ||
    (options.value.length === 1
      ? options.value[0]
      : options.value.includes(form.value.primary)
        ? form.value.primary
        : ''),
)
const matches = computed(() =>
  props.tasks.filter(
    (t) =>
      !t.bot &&
      t.id !== props.parent?.id &&
      t.ids.some((id) => form.value.ids.includes(id)) &&
      (!props.parent || t.parent === props.parent.id),
  ),
)
const duplicate = computed(() =>
  matches.value.find((t) => t.stage !== 3 && t.title === form.value.title.trim()),
)
const covered = computed(() =>
  matches.value.find(
    (t) =>
      t.stage !== 3 &&
      t.primary === primary.value &&
      form.value.projects.every((name) => (t.projects || ['pd-spec']).includes(name)) &&
      form.value.ids.every((id) => t.ids.includes(id)),
  ),
)
const confirmed = ref(false)
const allMatches = ref(false)
const edit = ref(false)
const projectsOpen = ref(false)
watch(form, () => (confirmed.value = false), { deep: true })
const issue = computed(() =>
  !form.value.ids.length
    ? '至少保留一条验收。'
    : !primary.value
      ? '请选择主需求。'
      : !form.value.title.trim()
        ? '请填写计划名称。'
        : !form.value.next.trim()
          ? '请补充计划说明。'
          : !form.value.projects.length
            ? '至少选择一个执行工程。'
            : '',
)
function toggle(field: 'ids' | 'projects', value: string) {
  const original =
    field === 'ids' && !props.parent && form.value.ids.length
      ? planForm(form.value.ids, form.value.projects)
      : undefined
  const list = form.value[field]
  form.value[field] = list.includes(value) ? list.filter((id) => id !== value) : [...list, value]
  if (field === 'ids') {
    form.value.primary = ''
    if (original && form.value.ids.length) {
      const next = planForm(form.value.ids, form.value.projects)
      if (original.title === form.value.title) form.value.title = next.title
      if (original.next === form.value.next) form.value.next = next.next
    }
  }
}
function save() {
  if (issue.value) return
  if ((duplicate.value || covered.value) && !confirmed.value) {
    confirmed.value = true
    return
  }
  emit('save', primary.value)
}
</script>
<template>
  <div v-if="inline" class="field18">
    <Label for="inline-title">子任务名称</Label>
    <Input id="inline-title" v-model="form.title" maxlength="120" placeholder="输入子任务名称" />
    <small>继承 {{ form.ids.length }} 条验收 · {{ form.projects.length }} 个工程</small>
    <small v-if="duplicate || covered">在办计划 #{{ (duplicate || covered)?.id }} 同名或已覆盖范围。</small>
    <div class="acb-line">
      <Button variant="ghost" @click="emit('adjust')">调整范围和说明</Button>
      <Button variant="ghost" @click="emit('close')">取消</Button>
      <Button :disabled="!!issue" @click="save">{{ confirmed ? '仍要独立创建' : duplicate || covered ? '核对已有计划' : '创建子任务' }}</Button>
    </div>
  </div>
  <template v-else>
  <div class="acb-scroll intake compose-body plan23">
    <div v-if="parent" class="plan-parent">
      <b>上级计划 #{{ parent.id }} · {{ parent.title }}</b>
      <small>继承上级主需求，仅可缩小验收和工程范围。</small>
    </div>
    <ClauseScope :ids="form.ids" :primary="primary" :editing="!!parent || form.editingRange">
      <template #actions>
        <Button
          v-if="!parent && ids.length > 1"
          class="edit23"
          variant="ghost"
          :aria-expanded="form.editingRange"
          @click="form.editingRange = !form.editingRange"
        >
          {{ form.editingRange ? '查看引用' : '调整本次范围' }}
        </Button>
      </template>
      <template #edit>
        <small v-if="!parent">仅调整本计划，未纳入的条款保留在看板。</small>
        <Label v-for="id in ids" :key="id" class="tick23 acb-line">
          <Checkbox :model-value="form.ids.includes(id)" @update:model-value="toggle('ids', id)" />{{ id }} ·
          {{ byId(id).title }}
        </Label>
      </template>
      <template #default v-if="!parent && options.length > 1">
        <Label>主需求</Label>
        <Choice
          v-model="form.primary"
          label="主需求"
          :options="Object.fromEntries(options.map((id) => [id, id + ' · ' + fr[id]]))"
        />
        <small>需指定一项，保留各条验收的原始映射。</small>
      </template>
    </ClauseScope>
    <div class="field18">
      <Label for="plan-name">{{ parent ? '子任务名称' : '计划名称' }}<small>可修改</small></Label>
      <Input id="plan-name" v-model="form.title" maxlength="120" />
    </div>
    <Button variant="ghost" :aria-expanded="edit" @click="edit = !edit">{{ edit ? '收起说明' : '查看或修改说明' }}</Button>
    <div v-if="edit || !form.next.trim()" class="field18">
      <Label for="plan-next">{{ parent ? '子任务说明' : '计划说明' }}</Label>
      <Textarea id="plan-next" v-model="form.next" rows="2" maxlength="1200" />
    </div>
    <Button v-if="!projectsOpen && form.projects.length" variant="ghost" @click="projectsOpen = true">执行工程 · {{ form.projects.join('、') }}　调整</Button>
    <div v-else class="field18">
      <Label
        >执行工程<small v-if="projects.length > 1">可多选 · 已选 {{ form.projects.length }} 项</small></Label
      >
      <div v-if="projects.length === 1" class="primary18"><FolderGit2 />{{ projects[0] }}</div>
      <div v-else class="checks23">
        <Label v-for="name in projects" :key="name" class="tick23"
          ><Checkbox
            :model-value="form.projects.includes(name)"
            @update:model-value="toggle('projects', name)"
          />{{ name }}</Label
        >
      </div>
    </div>
    <div v-if="matches.length" class="field18">
      <Label
        >{{ parent ? '范围相交的同级子任务' : '范围相交的个人计划' }} · {{ matches.length
        }}<small>可打开核对，独立创建不合并</small></Label
      >
      <Button v-if="matches.length > 2" variant="ghost" @click="allMatches = !allMatches">{{ allMatches ? '收起' : '查看全部' }}</Button>
      <Button v-for="t in allMatches ? matches : matches.slice(0,2)"  :key="t.id" variant="outline" class="match18" @click="emit('open', t.id)"
        ><span>#{{ t.id }} {{ t.title }}</span
        ><small>{{ stages[t.stage] }}</small
        ><ChevronRight
      /></Button>
    </div>
  </div>
  <footer class="compose-foot intake-footer">
    <div class="footnote18" aria-live="polite" :class="{ warn18: issue || confirmed }">
      {{
        issue ||
        (confirmed
          ? (duplicate
              ? '与在办计划 #' + duplicate.id + ' 同名'
              : '计划 #' + covered?.id + ' 已覆盖所选条款') + '，请核对后决定是否独立创建。'
          : parent
            ? '创建后返回上级计划，下级状态单独维护。'
            : '仅自己可见，创建后可在“我的工作”查看。')
      }}
    </div>
    <div class="footactions18">
      <Button variant="ghost" @click="emit('close')">返回</Button
      ><Button
        v-if="confirmed && (duplicate || covered)"
        variant="outline"
        @click="emit('open', (duplicate || covered)!.id)"
        >查看已有计划</Button
      ><span class="grow" /><Button :disabled="!!issue" @click="save"
        ><Check />{{
          confirmed
            ? '仍要独立创建'
            : duplicate || covered
              ? '核对已有计划'
              : parent
                ? '创建子任务'
                : '创建个人计划'
        }}</Button
      >
    </div>
  </footer>
  </template>
</template>

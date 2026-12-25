<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ArrowRight, CheckCircle2, Copy } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Textarea } from '@/components/ui/textarea'
import SingleSelect from '@/components/SingleSelect.vue'
import type { BoardAction, BoardSnapshot, Work } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { choices, person, removed } from '../schemas/board'

const props = defineProps<{
  board: BoardSnapshot
  reader?: Reader
  selected: string[]
  parent?: Work
  mode: string
  team: string
  busy: boolean
  channel: string
  drafts: Map<string, { title: string; product: string }>
}>()
const emit = defineEmits<{ create: [action: BoardAction, key: string]; open: [id: string]; cancel: [] }>()
const confirm = ref(false)
const personal = props.mode === '建个人计划' || !!props.parent?.personal
const brief = ref(props.mode === '准备 Bot 草稿')
const purpose = ref('只读复验')
const presets: Record<string, string[]> = {
  只读复验: ['复验所选条款，对照原有结果记录差异。', '逐条记录前提、预期、实际结果及可回查的证据。'],
  核对材料: ['核对原文与实际交付材料。', '列出依据、差异与待补材料。'],
  对比差异: ['对比同一场景的版本差异。', '按组合说明影响与未覆盖范围。'],
}
const source = props.reader
const initial = [...(props.parent?.scope?.clauses ?? props.selected)].sort()
const draftKey = computed(() =>
  JSON.stringify([source?.specId, source?.version, initial, props.parent?.id, brief.value ? '草稿' : props.mode, purpose.value]),
)
function ensure() {
  const [title, product] = initial.length && !personal ? presets[purpose.value] : ['', '']
  if (!props.drafts.has(draftKey.value)) props.drafts.set(draftKey.value, { title, product })
}
watch(draftKey, ensure, { immediate: true, flush: 'sync' })
const draft = computed(() => props.drafts.get(draftKey.value)!)
const fields = reactive({
  owner: props.board.actor,
  channel: personal ? '' : (props.parent?.channel ?? props.channel),
  projects: props.parent
    ? [...props.parent.projects]
    : props.board.projects.length === 1
      ? [props.board.projects[0].id]
      : ([] as string[]),
  primary: props.parent?.scope?.primary ?? '',
  responsibility: props.parent ? '子任务' : '交付',
  needsAcceptance: false,
})
const useDefault = ref(true)
const candidate = computed(() => {
  const c = props.board.channels.find((c) => c.id === fields.channel)
  return c?.members.find(
    (m) =>
      m.id === c.defaultBot &&
      m.available &&
      (props.team || fields.projects.includes(m.project)) &&
      (fields.responsibility !== '独立审查' || m.skills.includes('code-review')),
  )
})
const included = ref([...initial])
const text = computed(() => draft.value.title + ' ' + draft.value.product)
const mentions = computed(() => [...new Set(text.value.toUpperCase().match(/(?:AC|FR)(?:-[A-Z0-9]+)+/g) ?? [])])
const ids = computed(() => (initial.length ? included.value : mentions.value.filter((i) => i.startsWith('AC-'))))
const acs = computed(() => source?.acs.filter((c) => ids.value.includes(c.id)) ?? [])
const refs = computed(() => [...new Set(acs.value.flatMap((c) => c.frRefs ?? []))])
const common = computed(() => refs.value.filter((i) => acs.value.every((c) => c.frRefs?.includes(i))))
const primaryOptions = computed(
  () =>
    source?.frs
      .filter((f) => !ids.value.length || (common.value.length ? common.value : refs.value).includes(f.id))
      .map((f) => ({
        value: f.id,
        label: f.id + ' ' + f.title,
        description: acs.value.filter((c) => c.frRefs?.includes(f.id)).length + ' 条关联',
      })) ?? [],
)
const explicit = computed(() => mentions.value.filter((i) => i.startsWith('FR-')))
const primary = computed(
  () => fields.primary || (explicit.value.length === 1 ? explicit.value[0] : common.value.length === 1 ? common.value[0] : ''),
)
const bound = computed(() => !!(ids.value.length || primary.value))
const issue = computed(() => {
  if (props.parent?.scope && props.parent.scope.version !== source?.version) return '请先切换到上级实际采用的版本'
  if (!draft.value.title.trim() || !draft.value.product.trim()) return '请填写交付目标和预期成果'
  if (ids.value.length !== acs.value.length || acs.value.some((c) => removed(c) || !c.frRefs?.length)) return '条款无法核实或已移出'
  if (mentions.value.some((i) => !ids.value.includes(i) && i !== primary.value && !refs.value.includes(i)))
    return '输入和选择范围不一致'
  if (bound.value && !primaryOptions.value.some((f) => f.value === primary.value)) return '请选择主需求'
  if (/旧版|上版|历史版本/.test(text.value) && !source?.notices.some((n) => n === '已核实历史版本'))
    return '旧版有歧义，需先核实原版本和全部条款'
  if (!brief.value && !fields.projects.length) return '请指定执行工程'
  if (props.team && !personal && !brief.value && !fields.channel) return '请选择已开启同步的频道'
  return ''
})
const preview = computed(() =>
  [
    draft.value.title,
    draft.value.product,
    ...(bound.value
      ? [
          source?.sourcePath,
          source?.version,
          primary.value,
          ...acs.value.map((c) => [c.id, c.title, '第 ' + c.line + ' 行', c.frRefs?.join('、')].join(' · ')),
        ]
      : []),
    '仅限本次交付范围，执行与写入须另行核对授权。',
  ].join('\n'),
)
const overlap = computed(() =>
  props.board.tasks.filter(
    (t) =>
      !props.parent &&
      t.personal === personal &&
      (t.title === draft.value.title ||
        (t.scope?.version === source?.version &&
          t.scope?.spec === source?.specId &&
          ids.value.some((id) => t.scope?.clauses.includes(id)))),
  ),
)
const independent = ref(false)
const copyText = ref<HTMLTextAreaElement>()
const copied = ref('')
async function copy() {
  try {
    await navigator.clipboard.writeText(preview.value)
    copied.value = '已复制'
  } catch {
    copyText.value?.select()
    copied.value = '请复制已选内容'
  }
}
function transfer() {
  const current = { ...draft.value }
  brief.value = false
  Object.assign(props.drafts.get(draftKey.value)!, current)
}
const key = crypto.randomUUID()
function submit() {
  if (issue.value) return
  if (!confirm.value) {
    confirm.value = true
    return
  }
  emit(
    'create',
    {
      kind: 'create',
      ...fields,
      initialBot: useDefault.value ? candidate.value?.id : undefined,
      title: draft.value.title,
      product: draft.value.product,
      personal,
      parent: props.parent?.id ?? '',
      primary: primary.value,
      spec: bound.value ? source!.specId : '',
      version: bound.value ? source!.version! : '',
      clauses: ids.value,
    },
    key,
  )
}
</script>
<template>
  <div class="acb-scroll">
    <div v-if="!brief" class="acb-line">
      <strong class="accent">① 填写任务</strong><ArrowRight /><b :class="{ accent: confirm }">② 确认登记</b>
    </div>
    <template v-if="!confirm">
      <SingleSelect v-if="brief" v-model="purpose" aria-label="草稿用途" :options="choices(Object.keys(presets))" />
      <label>交付目标<Textarea v-model="draft.title" maxlength="1200" placeholder="填写交付目标或输入完整的 FR、AC 编号" /></label>
      <label>预期成果<Textarea v-model="draft.product" placeholder="交付什么，交接给谁" /></label>
      <div v-if="source" class="acb-box">
        <b>{{ source.title }} · {{ source.version?.slice(0, 12) }}</b>
        <label
          v-for="c in source.acs.filter((c) => (initial.length ? initial.includes(c.id) : ids.includes(c.id)))"
          :key="c.id"
          class="acb-line"
        >
          <Checkbox
            v-if="parent"
            :model-value="included.includes(c.id)"
            @update:model-value="(v) => (included = v ? [...included, c.id] : included.filter((i) => i !== c.id))"
          />
          <span
            >{{ c.id }}　{{ c.title }}<small>{{ c.frRefs?.join(' · ') }}</small></span
          ><small>第 {{ c.line }} 行</small>
        </label>
        <small v-if="!bound">未选条款可按工程维护交接</small>
        <label
          >主需求<SingleSelect
            :model-value="primary"
            :options="[{ value: '', label: '不绑定规格' }, ...primaryOptions]"
            @update:model-value="fields.primary = $event"
        /></label>
        <span v-if="common.length === 1" class="accent"><CheckCircle2 /> 唯一共同需求 · {{ common[0] }}</span>
      </div>
      <template v-if="!brief">
        <label v-if="!personal && !parent"
          >交办频道<SingleSelect
            v-model="fields.channel"
            :options="[
              { value: '', label: '仅在本机登记' },
              ...board.channels.filter((c) => !team || (c.sync && c.team === team)).map((c) => ({ value: c.id, label: c.name })),
            ]"
        /></label>
        <div class="acb-line">
          <label v-if="!personal"
            >负责人<SingleSelect
              v-model="fields.owner"
              :options="board.members.filter((m) => m.roles.includes('manage')).map((m) => ({ value: m.id, label: person(m.id) }))"
          /></label>
          <label
            >职责<SingleSelect
              v-model="fields.responsibility"
              :options="choices(['交付', '子任务', '实现', '独立审查', '联调验证', '工程维护'])"
          /></label>
        </div>
        <fieldset>
          <legend>执行工程</legend>
          <label v-for="p in board.projects.filter((p) => !parent || parent.projects.includes(p.id))" :key="p.id" class="acb-line"
            ><Checkbox
              :model-value="fields.projects.includes(p.id)"
              @update:model-value="
                (v) => (fields.projects = v ? [...fields.projects, p.id] : fields.projects.filter((i) => i !== p.id))
              "
            />{{ p.name }}</label
          >
          <small v-if="!board.projects.length">请在工作台登记可用工程</small>
        </fieldset>
        <label v-if="team && ids.length" class="acb-line"><Checkbox v-model="fields.needsAcceptance" />交付终点包含业务签收</label>
      </template>
      <textarea v-else ref="copyText" readonly rows="8" :value="preview" aria-label="引用预览" />
    </template>
    <template v-else>
      <h3>{{ draft.title }}</h3>
      <p>{{ draft.product }}</p>
      <div class="acb-box">
        <b>{{ fields.responsibility }} · {{ person(fields.owner) }}</b>
        {{ board.channels.find((c) => c.id === fields.channel)?.name || '本机工作' }} ·
        {{ personal ? '个人提醒' : candidate && useDefault ? '待派发' : '待配置执行者' }}
        <label v-if="candidate" class="acb-line"
          ><Checkbox v-model="useDefault" />关联默认助手 {{ candidate.name }} · {{ candidate.duty }}</label
        >
        <p v-for="p in fields.projects" :key="p">{{ board.projects.find((s) => s.id === p)?.name }}</p>
      </div>
      <p class="preserve">{{ preview }}</p>
      <div v-if="overlap.length" class="acb-box">
        <b>已有相关工作</b>
        <button v-for="t in overlap" :key="t.id" class="accent" @click="emit('open', t.id)">查看 #{{ t.number }} {{ t.title }}</button>
        <label class="acb-line"><Checkbox v-model="independent" />独立登记，不沿用已有成果和签收</label>
      </div>
    </template>
    <p role="status">{{ issue || copied }}</p>
  </div>
  <footer>
    <small>{{ brief ? '仅准备草稿' : team && !personal ? '团队共享摘要' : '仅本机可见' }} · 登记不会启动 Bot</small>
    <div class="acb-line">
      <Button variant="ghost" @click="confirm ? (confirm = false) : emit('cancel')">{{ confirm ? '返回修改' : '取消' }}</Button>
      <span class="grow" /><template v-if="brief"
        ><Button variant="outline" :disabled="!!issue" @click="copy"><Copy />复制</Button
        ><Button :disabled="!!issue" @click="transfer">转为交办</Button></template
      >
      <Button v-else :disabled="busy || !!issue || (confirm && !!overlap.length && !independent)" @click="submit"
        >{{ confirm ? '确认登记' : '核对交办' }}<ArrowRight
      /></Button>
    </div>
  </footer>
</template>

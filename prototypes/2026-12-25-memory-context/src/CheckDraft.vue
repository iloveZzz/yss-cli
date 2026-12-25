<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Check, FileQuestion, Pin, ScanSearch } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { preview } from './guidance'
import { type Row } from './demo'

const props = defineProps<{
  scope: Row[]
  draft: string
  mode: string
  read: boolean
  skip: number[]
  focus?: number
}>()
const emit = defineEmits<{ view: [row: Row]; ignore: [row: Row] }>()
const sample = ref(props.draft)
const report = shallowRef<ReturnType<typeof preview>>()
const expanded = ref(false)
const otherMode = computed(() => (props.mode === '自动' ? '精简' : '自动'))
const comparison = ref('')
function compare() {
  const other = preview(props.scope, sample.value, otherMode.value, props.read, props.skip)
  const changes =
    (props.mode === '自动' ? report.value : other)?.messages
      .filter((x) => x.group === '匹配')
      .map((x) => x.row.title) ?? []
  comparison.value = changes.length
    ? '换成' +
      otherMode.value +
      '会' +
      (props.mode === '自动' ? '少选' : '多选') +
      changes.length +
      ' 条专题记忆（' +
      changes.join('、') +
      '）。'
    : '两种模式在这句话下选出的记忆相同。'
}
function example(q: string) {
  sample.value = q
  run()
}
const included = computed(() => report.value?.messages.filter((x) => x.group !== '未选') ?? [])
const omitted = computed(() => report.value?.messages.filter((x) => x.group === '未选') ?? [])
const list = computed(() =>
  [
    ...included.value,
    ...(expanded.value ? omitted.value : omitted.value.filter((x) => x.row.id === props.focus)),
  ].sort((a, b) => Number(b.row.id === props.focus) - Number(a.row.id === props.focus)),
)
function run() {
  if (!sample.value.trim()) return
  report.value = preview(props.scope, sample.value, props.mode, props.read, props.skip)
  comparison.value = ''
  expanded.value = false
}
watch(sample, () => (report.value = undefined), { flush: 'sync' })
if (sample.value.trim()) run()
</script>
<template>
  <div class="trial">
    <div class="row">
      <Label for="example">试用语句</Label><span class="grow" /><small
        >{{ mode }}模式 · 不改草稿，不发送</small
      >
    </div>
    <Textarea v-model="sample" id="example" placeholder="输入一句话，查看本地规则能选出哪些记忆" />
    <div class="row examples">
      <Button
        v-for="q in ['查看通讯录', '只看分配规则', '不含联系人']"
        :key="q"
        variant="secondary"
        @click="example(q)"
        >{{ q }}</Button
      >
      <span class="grow" /><Button class="primary" :disabled="!sample.trim()" @click="run"
        ><ScanSearch />检查匹配</Button
      >
    </div>
    <small v-if="!read">个人记忆读取已关闭，仅检查本工程的共享资料。</small>
    <template v-if="report">
      <div role="status" class="check-note">
        <strong>常驻 {{ included.length - report.count }} 条 · 专题匹配 {{ report.count }} 条</strong>
        <small
          >专题容量 {{ report.count }} / 8 条 · {{ report.bytes.toLocaleString('zh-CN') }} / 12,288
          字节。未调用模型，实际选入以发送记录为准。</small
        >
      </div>
      <div v-if="!skip.length" class="compare">
        <Button variant="link" @click="compare" v-if="!comparison">比较{{ otherMode }}模式 · 不切换</Button>
        <p v-else role="status">
          {{ comparison }}常驻项不变。精简还会限制历史和简报。当前仍为{{ mode }}模式。
        </p>
      </div>
      <small v-if="!included.length">没有符合条件的记忆，仍可按当前约束处理任务。</small>
      <div
        v-for="{ row, group, why } in list"
        :key="row.id"
        class="pick"
        :class="{ focus: row.id === focus }"
      >
        <component
          :is="group === '常驻' ? Pin : group === '匹配' ? Check : FileQuestion"
          :class="group === '未选' ? 'muted' : 'good'"
        />
        <div class="grow">
          <strong>{{ row.title }}</strong
          ><small>{{ group }} · {{ why }}</small>
        </div>
        <Button variant="ghost" @click="emit('view', row)">查看</Button>
        <Button
          v-if="group !== '未选' && row.kind === '个人记忆'"
          variant="outline"
          @click="emit('ignore', row)"
          >下一轮忽略</Button
        >
      </div>
      <Button v-if="omitted.some((x) => x.row.id !== focus)" variant="link" @click="expanded = !expanded">{{
        expanded ? '收起未选原因' : '查看全部未选原因（' + omitted.length + '）'
      }}</Button> </template
    ><small v-else>点击「检查匹配」重新计算。输入时不会后台检查。</small>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, nextTick } from 'vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  FileSearch,
  ShieldCheck,
  GitCompareArrows,
  Copy,
  ArrowRight,
  ChevronRight,
  FileText,
  LockKeyhole,
  Check,
} from '@lucide/vue'
import ClauseScope from './ClauseScope.vue'
import { templates, draftText, type Draft } from './compose'
import { type Task, status } from './model'
const props = defineProps<{ ids: string[]; tasks: Task[] }>()
const draft = defineModel<Draft>({ required: true })
const emit = defineEmits<{ convert: []; close: []; open: [id: number] }>()
const item = computed(() => draft.value.variants[draft.value.purpose])
const text = computed(() => draftText(draft.value, props.ids))
const ready = computed(() => item.value.goal.trim() && item.value.output.trim())
const matches = computed(() =>
  props.tasks.filter((t) => !t.parent && t.ids.some((id) => props.ids.includes(id))),
)
const preview = ref(false),
  node = ref<HTMLElement>(),
  copied = ref(''),
  fallback = ref(false)
async function copy() {
  const body = text.value
  try {
    await navigator.clipboard.writeText(body)
    copied.value = body
    fallback.value = false
  } catch {
    copied.value = ''
    preview.value = true
    fallback.value = true
    await nextTick()
    if (!node.value) return
    node.value.scrollIntoView({ block: 'nearest' })
    const range = document.createRange()
    range.selectNodeContents(node.value)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
}
</script>
<template>
  <div class="compose-body">
    <div class="compose-hint"><LockKeyhole />草稿仅留在本页。复制不会发送、建任务或启动 Bot。</div>
    <div class="field18">
      <Label>草稿用途</Label>
      <div class="purpose18">
        <Button
          v-for="(opt, key) in templates"
          :key="key"
          variant="ghost"
          :aria-pressed="draft.purpose === key"
          @click="draft.purpose = key"
          ><component :is="{ check: FileSearch, verify: ShieldCheck, compare: GitCompareArrows }[key]" />{{
            opt.label
          }}</Button
        >
      </div>
    </div>
    <div class="field18">
      <Label for="brief"
        >给 Bot 的说明<small>{{ item.goal.length }} / 1200</small></Label
      >
      <Textarea
        id="brief"
        v-model="item.goal"
        rows="3"
        maxlength="1200"
        placeholder="要核对什么？请说明场景与边界。"
      />
    </div>
    <div class="field18">
      <Label for="brief-output">预期成果</Label>
      <Textarea
        id="brief-output"
        v-model="item.output"
        rows="2"
        maxlength="500"
        placeholder="例如，按验收条款列出证据和缺口"
      />
    </div>
    <div class="field18">
      <Label>引用范围<small>自动附上来源和关联需求</small></Label>
      <ClauseScope :ids="ids" />
    </div>
    <Button
      class="link18 preview-toggle"
      :aria-label="preview ? '收起全文' : '预览完整草稿'"
      variant="ghost"
      :aria-expanded="preview"
      @click="preview = !preview"
      ><FileText />{{ preview ? '收起全文' : '预览完整草稿' }}<span class="grow" /><small
        >{{ text.length }} 字</small
      ><ChevronRight
    /></Button>
    <pre ref="node" v-if="preview" class="full18">{{ text }}</pre>
    <div class="field18" v-if="matches.length">
      <Label>范围有交集的团队任务</Label>
      <Button variant="outline" v-for="t in matches" :key="t.id" class="match18" @click="emit('open', t.id)"
        ><span>#{{ t.id }} {{ t.title }}</span
        ><small>{{ status(t) }}</small
        ><ChevronRight
      /></Button>
    </div>
  </div>
  <div class="compose-foot">
    <div class="footnote18" aria-live="polite">
      {{
        !ready
          ? '请补齐说明和预期成果。'
          : fallback
            ? '无法自动复制，请手动复制已展开的全文。'
            : copied === text
              ? '已复制全文，未发送。'
              : '交办前需确认工程、主需求和执行范围。'
      }}
    </div>
    <div class="footactions18">
      <Button variant="ghost" @click="emit('close')">暂存关闭</Button><span class="grow" />
      <Button variant="outline" :disabled="!ready" @click="copy"
        ><component :is="copied === text ? Check : Copy" />复制草稿</Button
      >
      <Button :disabled="!ready" @click="emit('convert')">转为交办<ArrowRight /></Button>
    </div>
  </div>
</template>

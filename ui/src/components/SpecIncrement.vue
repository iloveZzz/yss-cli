<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogFooter, DialogHeader } from '@/components/ui/dialog'
import SingleSelect, { type SingleSelectOption } from '@/components/SingleSelect.vue'
import { discussionPath, type Discussion } from '@/hooks/useSpecDiscussion'
import { errorMessage, apiRequest } from '@/services/workbench'

type Choices = { rules: SingleSelectOption[], checks: (SingleSelectOption & {rules: string[]})[], snippet: string }
type Preview = { scope: string, authorization: string, changes: {id: string, before: string, after: string}[], preserved: string[] }
const props = defineProps<{
  id: string
  draft: Discussion
  range: {start: number, end: number}
}>()
const emit = defineEmits<{ adopted: [Discussion] }>()
const open = ref(false)
const busy = ref(false)
const problem = ref('')
const fr = ref('')
const ac = ref('')
const choices = shallowRef<Choices>()
const preview = shallowRef<Preview>()
const checks = computed(() => choices.value?.checks.filter(c => !c.rules.length || c.rules.includes(fr.value)) ?? [])
const version = computed(() => [props.id, props.draft.owner, props.draft.revision, props.range.start, props.range.end].join('/'))
watch(version, () => { open.value = false })
watch(fr, () => { ac.value = '' })
async function review(mode: 'choose' | 'preview' | 'adopt') {
  if (busy.value) return
  if (mode === 'choose') {
    fr.value = ac.value = ''
    choices.value = preview.value = undefined
    open.value = true
  }
  const key = version.value
  const {owner, revision} = props.draft
  const body = { owner, revision, ...props.range,
    ...(mode === 'choose' ? {} : { fr: fr.value, ac: ac.value }),
    ...(mode === 'adopt' ? {authorization: preview.value?.authorization} : {}) }
  problem.value = ''
  busy.value = true
  try {
    const result = await apiRequest<Choices | Preview | {draft: Discussion}>(discussionPath(props.id) + '/adoption',
      { body, trackIntent: false })
    if (version.value !== key) return
    if ('rules' in result) choices.value = result
    else if ('changes' in result) preview.value = result
    else {
      open.value = false
      emit('adopted', result.draft)
    }
  } catch (cause) {
    if (version.value === key) problem.value = errorMessage(cause)
  } finally { busy.value = false }
}
</script>
<template>
  <Button :disabled="busy || range.start === range.end" @click="review('choose')">只纳入选中内容</Button>
  <Dialog :open="open" @update:open="value => { if (!busy) open = value }">
    <DialogContent class="max-h-[85vh] overflow-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{{ preview ? '核对本次变化' : '选择要补充的规则与验收' }}</DialogTitle>
        <DialogDescription>只纳入选中的一句话，其他讨论保留在个人草稿。本次不启动研发或变更团队轮次。</DialogDescription>
      </DialogHeader>
      <div v-if="preview" class="grid min-w-0 gap-3 text-sm">
        <p>采用范围　{{ preview.scope }}</p>
        <article v-for="row in preview.changes" :key="row.id" class="space-y-1 [overflow-wrap:anywhere]">
          <p class="text-muted-foreground">{{ row.id }} · 原文</p><p class="whitespace-pre-wrap">{{ row.before }}</p>
          <p class="text-muted-foreground">纳入后</p><p class="whitespace-pre-wrap rounded bg-muted p-2">{{ row.after }}</p>
        </article>
        <p v-if="preview.preserved.length" class="[overflow-wrap:anywhere]">沿用原材料　{{ preview.preserved.join('、') }}</p>
        <p>若需变更原型、扩大权限、删除数据或削减必验项，请取消并先核对影响，按实际结果同步材料。</p>
      </div>
      <div v-else-if="choices" class="grid min-w-0 gap-3 text-sm">
        <p class="rounded bg-muted p-3 [overflow-wrap:anywhere]">{{ choices.snippet }}</p>
        <Label for="increment-fr">规则</Label>
        <SingleSelect id="increment-fr" v-model="fr" :options="choices.rules" placeholder="选择已有规则" />
        <Label for="increment-ac">验收</Label>
        <SingleSelect id="increment-ac" v-model="ac" :options="checks" :disabled="!fr" placeholder="选择对应的验收项" />
      </div>
      <p v-if="problem" role="alert" class="text-sm text-destructive">{{ problem }}</p>
      <p v-if="busy" role="status">正在核对材料…</p>
      <DialogFooter>
        <Button variant="outline" :disabled="busy" @click="open=false">取消</Button>
        <Button v-if="preview" :disabled="busy" @click="review('adopt')">采用这项补充</Button>
        <Button v-else-if="choices" :disabled="busy || !ac || !fr" @click="review('preview')">查看差异</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>

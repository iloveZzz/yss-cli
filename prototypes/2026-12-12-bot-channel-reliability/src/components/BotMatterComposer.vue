<script setup lang="ts">
import { computed, nextTick, shallowRef, watch } from 'vue'
import { AtSign, Layers, Plus, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
// Adapted from ui/src/views/Bots/components/BotMatterComposer.vue at 72eca0e.
// Local fixtures only. Keep the production draft / select / confirm interaction.
type Assistant = {
  id: string
  archived?: boolean
  settings: { name: string; avatar: string }
}
type BotDraft = { text: string; newMatter: boolean }
type ChannelMatter = {
  hostId: string
  id: string
  goal: string
  status: string
}
const matterStatusLabel = (m: ChannelMatter) => m.status
const nameOf = (id: string, members: Assistant[]) =>
  members.find((m) => m.id === id)?.settings.name || id
const props = defineProps<{
  draft: BotDraft
  members: Assistant[]
  recipientIds: string[]
  hostId?: string
  defaultId: string
  sourceId: string
  target?: ChannelMatter
  invalid: string[]
  candidates: ChannelMatter[]
  conflict?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{
  select: [ids: string[]]
  resolve: [id: string, create: boolean, text: string, ids: string[]]
}>()
const mention = defineModel<boolean>('mention', { required: true })
const selection = defineModel<string[] | undefined>('selection')
const mode = shallowRef<'recipients' | 'new' | 'target'>()
const draftText = shallowRef('')
const error = shallowRef('')
const ids = shallowRef<string[]>([])
const host = computed(() =>
  props.hostId ? nameOf(props.hostId, props.members) : '主持不可用',
)
const candidates = computed(() =>
  props.candidates.filter(
    (row) => !selection.value?.length || selection.value.includes(row.id),
  ),
)
const available = computed(() => props.members.filter((row) => !row.archived))
const missing = computed(() =>
  ids.value.filter((id) => !available.value.some((row) => row.id === id)),
)
const name = (id: string) => nameOf(id, props.members)
function open(next: 'recipients' | 'new' | 'target') {
  draftText.value = props.draft.text
  ids.value = [...props.recipientIds]
  mode.value = next
  error.value = ''
}
watch(
  mention,
  (value) => {
    if (value) open('recipients')
  },
  { immediate: true },
)
watch(
  selection,
  (value) => {
    if (value) open('target')
  },
  { immediate: true },
)
function close() {
  mode.value = undefined
  selection.value = undefined
  mention.value = false
}
function toggle(id: string) {
  ids.value = ids.value.includes(id)
    ? ids.value.filter((row) => row !== id)
    : [...ids.value, id]
}
function apply(id = '') {
  if (props.disabled) return
  if (missing.value.length) {
    error.value = '请移除已失效的成员并核对名单。'
    return
  }
  if (mode.value === 'new' && !draftText.value.trim()) {
    error.value = '请填写新事项的目标。'
    document.getElementById('matter-new-draft')?.focus()
    return
  }
  if (mode.value === 'recipients') emit('select', ids.value)
  else emit('resolve', id, mode.value === 'new', draftText.value, ids.value)
  close()
}
function focusInput(event: Event) {
  event.preventDefault()
  void nextTick(() => document.getElementById('bot-draft')?.focus())
}
</script>

<template>
  <div class="matter-composer flex flex-wrap items-center gap-1.5 text-xs">
    <Button
      type="button"
      size="sm"
      variant="ghost"
      class="min-w-0 max-w-full text-primary"
      :disabled="disabled"
      @click="open('target')"
    >
      <Layers /><span class="truncate">{{
        draft.newMatter
          ? '新事项'
          : target
            ? '协作 · ' + target.goal
            : '频道消息'
      }}</span>
    </Button>
    <span v-if="conflict" class="text-amber-800"
      >引用与当前事项不同，发送前请核对归属。</span
    >
    <span v-if="invalid.length" class="text-destructive"
      >所选成员已失效，请重新点名。原稿已保留。</span
    >
    <span v-else-if="recipientIds.length === 1" role="status"
      >直达 {{ name(recipientIds[0]!) }}</span
    >
    <span v-else-if="recipientIds.length" role="status"
      >{{ host }} 主持分工 · {{ recipientIds.map(name).join('、') }}</span
    >
    <span v-else role="status"
      >{{ host }} {{ target || draft.newMatter ? '主持' : '接收' }}</span
    >
    <div class="ms-auto flex items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label="点名成员"
        :disabled="disabled"
        @click="open('recipients')"
        ><AtSign />点名成员</Button
      >
      <Button
        type="button"
        size="sm"
        variant="ghost"
        :disabled="disabled"
        @click="open('new')"
        ><Plus />另建事项</Button
      >
    </div>
    <Dialog
      :open="!!mode"
      @update:open="
        (value) => {
          if (!value) close()
        }
      "
    >
      <DialogContent
        class="max-h-[calc(100dvh-24px)] overflow-y-auto"
        @close-auto-focus="focusInput"
      >
        <DialogHeader>
          <DialogTitle>{{
            mode === 'target'
              ? '选择消息归属'
              : mode === 'recipients'
                ? '点名成员'
                : '另建事项'
          }}</DialogTitle>
          <DialogDescription v-if="mode === 'target'"
            ><template v-if="selection"
              >格式错误可能是另一缺陷，同一路径不能证明归属。请选择同一缺陷继续办理，或另建事项。 </template
            >消息尚未发送。选择后回到输入区核对，保留原文、附件与点名。跨事项回复将移除原引用。</DialogDescription
          >
          <DialogDescription v-else-if="mode === 'recipients'"
            >单选直接发送给该成员。多选由主持统一分工。正文中的 @名字
            仅作文本。</DialogDescription
          >
          <DialogDescription v-else
            >沿用当前草稿和点名，移除原事项引用。请核对目标和收件人，回到输入区发送后再建立新事项。</DialogDescription
          >
        </DialogHeader>
        <div
          v-if="mode === 'target'"
          class="grid max-h-[55dvh] gap-2 overflow-y-auto"
        >
          <Button
            v-if="!sourceId && !selection && (draft.newMatter || target)"
            type="button"
            variant="outline"
            size="lg"
            @click="apply()"
            >取消指定，回到频道消息</Button
          >
          <p v-if="!candidates.length" class="text-xs text-muted-foreground">
            暂无可继续的在办事项。
          </p>
          <Button
            v-for="item in candidates"
            :key="item.id"
            variant="outline"
            type="button"
            size="lg"
            class="h-auto justify-start whitespace-normal py-2 text-start"
            @click="apply(item.id)"
          >
            {{ selection ? '同一缺陷，继续办理 · ' : '' }}{{ item.goal }} ·
            {{ name(item.hostId) }}主持 · {{ matterStatusLabel(item) }}
          </Button>
          <Button type="button" variant="outline" size="lg" @click="open('new')"
            ><Plus />另建事项</Button
          >
        </div>
        <div v-else class="grid max-h-[55dvh] gap-2 overflow-y-auto">
          <label
            v-if="mode === 'new'"
            for="matter-new-draft"
            class="grid gap-2 text-sm"
            >事项目标
            <Textarea
              id="matter-new-draft"
              v-model="draftText"
              :aria-invalid="!!error && !draftText.trim()"
              maxlength="32000"
            />
          </label>
          <p class="text-xs text-muted-foreground">
            {{
              ids.length === 1
                ? '直达 ' + name(ids[0]!)
                : (mode === 'new' ? name(defaultId) : host) +
                  (ids.length ? ' 主持分工' : ' 接收')
            }}
          </p>
          <Button
            v-for="id in missing"
            :key="id"
            variant="outline"
            type="button"
            size="lg"
            class="text-destructive"
            @click="toggle(id)"
            >{{ name(id) }} · 已失效，移除<X
          /></Button>
          <label
            v-for="member in available"
            :key="member.id"
            class="flex cursor-pointer items-center gap-3 rounded-lg p-2 text-[13px] hover:bg-muted"
          >
            <Checkbox
              :model-value="ids.includes(member.id)"
              @update:model-value="toggle(member.id)"
            />
            <img :src="member.settings.avatar" width="26" alt="" />
            {{ name(member.id) }}
          </label>
        </div>
        <p v-if="error" class="text-xs text-destructive" role="alert">
          {{ error }}
        </p>
        <DialogFooter>
          <Button
            v-if="mode === 'recipients'"
            variant="ghost"
            type="button"
            size="lg"
            class="me-auto"
            @click="ids = []"
            >取消点名</Button
          >
          <Button type="button" variant="outline" size="lg" @click="close"
            >取消</Button
          >
          <Button
            v-if="mode !== 'target'"
            type="button"
            size="lg"
            :disabled="disabled"
            @click="apply()"
            >{{ mode === 'new' ? '带入输入区' : '确认选择' }}</Button
          >
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
.matter-composer {
  line-height: 1.5;
  overflow-wrap: anywhere;
  padding-bottom: 4px;
}
.matter-composer :deep(button) {
  border-radius: 8px;
}
</style>

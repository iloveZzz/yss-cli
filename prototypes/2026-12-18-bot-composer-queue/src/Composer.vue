<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import {
  ListChecks,
  ChevronDown,
  ShieldCheck,
  Plus,
  Keyboard,
  Square,
  ArrowUp,
  Check,
  Settings2,
  Zap,
  Clock3,
  SquareArrowOutUpRight,
  X,
  Sparkles,
  CornerDownLeft,
  Quote,
  AlertCircle,
} from '@lucide/vue'
import { Button as B } from '@/components/ui/button'
import { InputGroup, InputGroupTextarea, InputGroupAddon } from '@/components/ui/input-group'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu as Menu,
  DropdownMenuTrigger as Trigger,
  DropdownMenuContent as Popup,
  DropdownMenuItem as Option,
  DropdownMenuSeparator as Line,
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  room,
  who,
  busy,
  mode,
  action,
  canSteer,
  control,
  prefs,
  sendKey,
  eligible,
  writing,
  ready,
  submit,
  finish,
  allowAuto,
  people,
  details,
  focusDraft,
  type Mode,
} from './model'
import BotMatterComposer from '@/views/Bots/components/BotMatterComposer.vue'
import type { BotDraft } from '@/services/workbench-bots'
import type { ProfessionalIntent } from '@yss/protocol/contracts/bot-professional-routing'
import { members } from './catalog'
defineEmits<{ settings: [] }>()
const r = room.value
const d = computed(() => r.draft)
const mention = ref(false)
const deliveryOpen = ref(false)
const selection = ref<string[]>()
const previewRoute = (ids: string[]) =>
  ({
    mode: ids.length > 1 ? 'coordinate' : 'direct',
    idle: !ids.length,
    reason: '',
  }) as ProfessionalIntent
const recipients = computed(() => (d.value.target < 0 ? [] : [String(d.value.target + 1)]))
const matterDraft = computed(() => ({ text: d.value.text, newMatter: d.value.newMatter }) as BotDraft)
function assign(ids: string[]) {
  if (ids.length > 1) {
    r.error = '此演示仅支持一位接收人，请重新点名。草稿已保留。'
    return
  }
  r.error = ''
  d.value.target = ids.length ? Number(ids[0]) - 1 : -1
  returnFocus()
}
function resolveMatter(_id: string, create: boolean, text: string, ids: string[]) {
  d.value.text = text
  d.value.newMatter = create
  if (create) d.value.quote = ''
  assign(ids)
}
defineExpose({
  newMatter: () =>
    document.querySelector<HTMLButtonElement>('.matter-composer [aria-label="另建事项"]')?.click(),
})
const pick = ref<HTMLInputElement>()
const sendingImage = ref(false)
const menu = ref(false)
const choice = ref(0)
const dismissed = ref(false)
const names = people.map((p) => p.name)
const list = computed(() => {
  if (dismissed.value) return []
  const term = d.value.text.match(/(?:^|\s)([@$])([^\s]*)$/)
  if (!term) return []
  const opts = term[1] === '$' ? ['$代码审查', '$需求调研'] : r.channel ? names.map((n) => '@' + n) : []
  return opts.filter((x) => x.toLowerCase().includes(term[2].toLowerCase()))
})
const reason = computed(() => {
  if (!busy.value && !r.pending) return ''
  if (control.value) return '立即处理停写，保留队列。'
  if (r.pending) return r.channel && busy.value ? '原请求待核对，仍可另发独立问题。' : '请先核对原请求。'
  if (r.state === 'waiting') return '本轮审批请在原卡办理。新消息只排队。'
  if (mode.value === 'interrupt') return '确认中止当前任务后再发送。'
  if (r.host === 'DeepSeek Harness') return '当前助手不支持本轮追加，消息将排队。'
  if (writing(d.value)) return '生成任务单独排队，继续时重新核对写入权限。'
  if (d.value.newMatter || d.value.delivery) return '新事项与交付要求随新消息排队。'
  if (!eligible(d.value)) return '换人、图片、引用和技能随新消息排队。'
  if (mode.value === 'steer') return '仅追加给 ' + who.value.name + '，不改变权限。'
  return ''
})
const canSubmit = computed(
  () => ready.value && !sendingImage.value && (!r.pending || (r.channel && busy.value) || control.value),
)
watch(
  () => d.value.text,
  () => {
    r.error = ''
    choice.value = 0
    dismissed.value = false
  },
)
watch(allowAuto, (ok) => {
  if (!ok) r.once = false
})
const returnFocus = () => setTimeout(focusDraft, 0)
function setMode(m: Mode) {
  r.mode = m
  r.error = ''
  dismissed.value = true
  returnFocus()
}
function selectCandidate(s: string) {
  d.value.text = d.value.text.replace(/[@$][^\s]*$/, '')
  if (s.startsWith('@')) d.value.target = names.indexOf(s.slice(1))
  else d.value.skill = s
  focusDraft()
}
function keys(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  if (list.value.length) {
    if (e.key === 'Escape') {
      e.preventDefault()
      dismissed.value = true
      return
    }
    if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault()
      choice.value = (choice.value + (e.key === 'ArrowUp' ? -1 : 1) + list.value.length) % list.value.length
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (!e.repeat) selectCandidate(list.value[choice.value])
      return
    }
  }
  if (e.key !== 'Enter' || e.shiftKey || e.altKey) return
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? e.metaKey : e.ctrlKey
  if (prefs.modifier && !modifier) return
  e.preventDefault()
  if (!e.repeat && canSubmit.value && prefs.modifier === modifier) submit()
}
function attach(file?: File) {
  if (!file) return
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > 950000) {
    r.error = '演示仅接收小于 950 KB 的 PNG、JPEG、WebP 或 GIF，原草稿已保留。'
    return
  }
  const draft = d.value
  sendingImage.value = true
  const reader = new FileReader()
  reader.onload = () => {
    if (draft === d.value) {
      draft.pic = String(reader.result)
      r.error = ''
    }
  }
  reader.onerror = () => {
    r.error = '图片读取失败，原稿已保留。'
  }
  reader.onloadend = () => {
    sendingImage.value = false
  }
  reader.readAsDataURL(file)
}
function paste(e: ClipboardEvent) {
  if (e.clipboardData?.files.length) {
    e.preventDefault()
    attach(e.clipboardData.files[0])
  }
}
</script>
<template>
  <p v-if="r.error" class="caution error" role="alert"><AlertCircle />{{ r.error }}</p>
  <div v-if="deliveryOpen" class="bot-delivery-panel rail">
    <Label for="requirements">交付要求</Label>
    <Input
      id="requirements"
      class="min-w-0 flex-1 rounded border px-2 py-1"
      v-model="d.delivery"
      placeholder="例如，列出验证步骤"
    />
    <B
      variant="ghost"
      @click="
        () => {
          deliveryOpen = false
          focusDraft()
        }
      "
      >完成</B
    >
  </div>
  <BotMatterComposer
    v-if="r.channel"
    v-model:mention="mention"
    v-model:selection="selection"
    :draft="matterDraft"
    :members="members"
    :recipient-ids="recipients"
    :intent="previewRoute(recipients)"
    :preview-route="previewRoute"
    :invalid="[]"
    :candidates="[]"
    source-id=""
    host-id="4"
    answer-id="1"
    default-id="1"
    @select="assign"
    @resolve="resolveMatter"
  />
  <InputGroup class="bot-input" @drop.prevent="attach($event.dataTransfer?.files[0])" @dragover.prevent>
    <div class="attachments" v-if="d.quote || d.pic || d.skill">
      <B v-if="d.quote" variant="ghost" title="移除引用" @click="d.quote = ''"
        ><Quote /><span class="snippet">{{ d.quote }}</span
        ><X
      /></B>
      <B v-if="d.skill" variant="ghost" title="移除技能" @click="d.skill = ''">{{ d.skill }}<X /></B>
      <B v-if="d.pic" variant="ghost" aria-label="移除图片" @click="d.pic = ''"
        ><img class="thumb" :src="d.pic" alt="图片" /><X
      /></B>
    </div>
    <div v-if="list.length" class="candidates popup" role="listbox" aria-label="输入候选">
      <B
        v-for="(name, i) in list"
        :key="name"
        variant="ghost"
        role="option"
        :aria-selected="i === choice"
        @mousedown.prevent
        @click="selectCandidate(name)"
        >{{ name }}<CornerDownLeft v-if="i === choice" class="end"
      /></B>
    </div>
    <div class="bot-composer-input">
      <InputGroupTextarea
        id="bot-draft"
        aria-label="任务消息"
        :model-value="d.text"
        @update:model-value="(v: string | number) => (d.text = String(v))"
        :placeholder="
          r.state === 'waiting'
            ? '准备下一轮任务，当前答复请在上方提交…'
            : r.channel
              ? '向助手发送任务，可粘贴或拖入图片…'
              : '发送任务，@ 引用历史或忽略记忆，$ 选择技能…'
        "
        rows="2"
        @keydown="keys"
        @paste="paste"
        @blur="dismissed = true"
        @focus="dismissed = false"
      />
    </div>
    <InputGroupAddon align="block-end" class="bot-composer-tools tools">
      <div class="bot-composer-options">
        <input
          type="file"
          hidden
          ref="pick"
          accept="image/png,image/webp,image/jpeg,image/gif"
          @change="
            () => {
              attach(pick?.files?.[0])
              if (pick) pick.value = ''
            }
          "
        />
        <B
          class="bot-tool-btn bot-image-add-btn"
          size="sm"
          variant="ghost"
          title="添加图片"
          aria-label="添加图片"
          @click="pick?.click()"
          ><Plus :size="15"
        /></B>
        <B
          class="bot-tool-btn"
          size="sm"
          variant="ghost"
          title="交付要求"
          aria-label="交付要求"
          :data-active="deliveryOpen || undefined"
          @click="deliveryOpen = !deliveryOpen"
          ><ListChecks :size="13" /><span v-if="d.delivery">1</span></B
        >
        <B
          class="bot-tool-btn"
          size="sm"
          variant="ghost"
          title="提炼记忆/事实"
          aria-label="提炼记忆/事实"
          :disabled="busy"
          @click="
            () => {
              d.text = '/learn ' + d.text
              focusDraft()
            }
          "
          ><Sparkles :size="13"
        /></B>
        <Popover v-if="!r.channel">
          <PopoverTrigger as-child
            ><B variant="ghost" size="sm" class="bot-tool-btn" title="输入快捷键" aria-label="输入快捷键"
              ><Keyboard /></B
          ></PopoverTrigger>
          <PopoverContent class="shortcuts popup" align="start" side="top"
            ><b>输入快捷键</b>
            <p>
              发送 <kbd>{{ sendKey }}</kbd>
            </p>
            <p>换行 <kbd>Shift + Enter</kbd></p>
            <p v-if="r.channel">点名 <kbd>@</kbd></p>
            <p>选择技能 <kbd>$</kbd></p></PopoverContent
          >
        </Popover>
        <B
          variant="ghost"
          type="button"
          class="bot-scope-pill"
          aria-haspopup="dialog"
          title="运行设置"
          @click="details = true"
        >
          <ShieldCheck :size="14" /><span class="min-w-0 text-start"
            >cacc · {{ r.locked ? '已停写' : r.state === 'waiting' ? '待审批' : '权限待核对' }}</span
          ><ChevronDown :size="12" />
        </B>
      </div>
      <div class="bot-composer-actions">
        <div v-if="busy" class="split">
          <B variant="ghost" class="send" :disabled="!canSubmit" @click="submit"
            ><Zap v-if="mode === 'steer' && !control" /><Clock3 v-else-if="mode === 'queue' && !control" />{{
              action
            }}</B
          >
          <Menu v-model:open="menu"
            ><Trigger as-child
              ><B variant="ghost" class="chevron" aria-label="选择本次发送方式" title="本次发送方式"
                ><ChevronDown /></B
            ></Trigger>
            <Popup class="popup modes" align="end" side="top">
              <Option :disabled="control" @select="setMode('queue')"
                ><Clock3 />排队发送 <Check v-if="mode === 'queue' && !control" class="end"
              /></Option>
              <Option :disabled="control || !canSteer || !eligible(d)" @select="setMode('steer')"
                ><Zap />立即追加 <Check v-if="mode === 'steer'" class="end"
              /></Option>
              <div v-if="!canSteer || !eligible(d)" class="why">{{ reason }}</div>
              <Line /><Option
                :disabled="!!r.pending || control"
                class="danger-text"
                @select="setMode('interrupt')"
                ><SquareArrowOutUpRight />中止当前任务并发送<Check v-if="mode === 'interrupt'" class="end"
              /></Option>
              <Line /><Option @select="$emit('settings')"><Settings2 />输入与发送设置</Option>
            </Popup>
          </Menu>
        </div>
        <B
          v-if="busy"
          size="icon"
          class="bot-send-btn bot-stop-btn stop"
          variant="outline"
          title="停止当前任务"
          aria-label="停止当前任务"
          @click="finish('stop')"
          ><Square :size="14"
        /></B>
        <B v-else size="icon" class="bot-send-btn go" aria-label="发送" :disabled="!canSubmit" @click="submit"
          ><ArrowUp
        /></B>
      </div>
    </InputGroupAddon>
  </InputGroup>
  <div class="bot-composer-runtime foot">
    <span class="bot-runtime-status">
      <span class="bot-runtime-dot" :data-state="r.pending ? 'checking' : 'ready'" />
      <span class="bot-runtime-label"
        >{{ r.host }} · {{ r.host === 'Pi' ? '直跑' : 'ACP' }} <span class="bot-runtime-sep">·</span>
        <B variant="ghost" class="bot-runtime-model-btn" @click="details = true">
          {{ busy ? '运行中' : '空闲' }}<ChevronDown :size="12" />
        </B>
      </span>
    </span>
    <span v-if="reason" class="explain">{{ reason }}</span>
    <Label v-else-if="allowAuto" class="autocheck">
      <Checkbox
        :model-value="r.once"
        @update:model-value="(v) => (r.once = v === true)"
      />本轮成功后，仅此条自动只读继续一次
    </Label>
    <B
      variant="ghost"
      class="keyhint"
      aria-label="打开输入与发送设置"
      title="输入与发送设置"
      @click="$emit('settings')"
    >
      {{ sendKey }} 发送
    </B>
  </div>
</template>

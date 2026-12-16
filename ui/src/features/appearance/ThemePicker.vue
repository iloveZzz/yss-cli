<script setup lang="ts">
import { computed, ref, nextTick, onBeforeUnmount, watch } from 'vue'
import { Check, ChevronDown, Search, X } from '@lucide/vue'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { themes } from './palettes'
import Swatch from './ThemeSwatch.vue'
const props = defineProps<{ saved: number; dark: boolean; locked: boolean }>()
const emit = defineEmits<{ preview: [n: number | null]; choose: [n: number] }>()
const open = ref(false),
  term = ref(''),
  cursor = ref(-1)
const list = computed(() =>
  themes
    .map((t, i) => ({ ...t, i }))
    .filter((t) => (t.name + ' ' + t.id).toLowerCase().includes(term.value.trim().toLowerCase())),
)
let lastPoint = ''
let timer: ReturnType<typeof setTimeout> | undefined
function pause() {
  clearTimeout(timer)
}
function stop() {
  pause()
  emit('preview', null)
}
function change(value: boolean) {
  open.value = value
  stop()
  if (value) {
    lastPoint = ''
    term.value = ''
    cursor.value = props.saved
  }
}
function filter() {
  stop()
  lastPoint = ''
  cursor.value = list.value[0]?.i ?? -1
  nextTick(() => document.getElementById('choices')?.parentElement?.scrollTo(0, 0))
}
function point(i: number, mouse = false) {
  clearTimeout(timer)
  cursor.value = i
  if (mouse)
    timer = setTimeout(() => {
      if (open.value) emit('preview', i)
    }, 180)
  else {
    emit('preview', i)
    nextTick(() => document.getElementById('choice-' + i)?.scrollIntoView({ block: 'center' }))
  }
}
function hover(e: PointerEvent, i: number) {
  if (e.pointerType !== 'mouse') return
  const pos = e.clientX + ',' + e.clientY
  if (pos === lastPoint) return
  // 搜索后首个候选已有键盘焦点，首次悬停仍需触发预览。
  if (!lastPoint || cursor.value !== i) point(i, true)
  lastPoint = pos
}
function pick(i: number) {
  if (i < 0 || props.locked) return
  change(false)
  emit('choose', i)
}
function keys(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  const a = list.value
  if (!a.length) return
  if (e.key === 'Enter') {
    e.preventDefault()
    pick(cursor.value)
  }
  if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault()
    const idx = a.findIndex((t) => t.i === cursor.value)
    point(a[(idx + (e.key === 'ArrowDown' ? 1 : -1) + a.length) % a.length].i)
  }
}
watch(
  () => props.locked,
  (v) => {
    if (v && open.value) change(false)
  },
)
onBeforeUnmount(stop)
function clearSearch() {
  term.value = ''
  filter()
}
</script>
<template>
  <Popover :open="open" @update:open="change">
    <PopoverTrigger as-child>
      <button class="field theme-trigger" :disabled="locked" aria-label="选择主题">
        <Swatch :index="saved" :dark="dark" /><span>{{ themes[saved].name }}</span
        ><ChevronDown />
      </button>
    </PopoverTrigger>
    <PopoverContent
      class="appearance-panel picker"
      align="end"
      :collision-padding="8"
      @escape-key-down="change(false)"
    >
      <div class="searchbox">
        <Search /><input
          aria-label="搜索主题"
          role="combobox"
          aria-controls="choices"
          aria-expanded="true"
          :aria-activedescendant="cursor < 0 ? undefined : 'choice-' + cursor"
          v-model="term"
          placeholder="搜索主题"
          @input="filter"
          @keydown="keys"
        />
        <button v-if="term" aria-label="清空搜索" @mousedown.prevent @click="clearSearch">
          <X />
        </button>
      </div>
      <div id="choices" role="listbox" aria-label="内置主题" class="options" @pointerleave="pause">
        <button
          v-for="t in list"
          :id="'choice-' + t.i"
          :key="t.id"
          tabindex="-1"
          role="option"
          :aria-selected="t.i === saved"
          :class="{ active: cursor === t.i }"
          @pointermove="hover($event, t.i)"
          @mousedown.prevent
          @click="pick(t.i)"
        >
          <Swatch :index="t.i" :dark="dark" /><span>{{ t.name }}</span
          ><Check v-if="saved === t.i" class="checked" />
        </button>
        <p v-if="!list.length" class="empty" role="status">没有匹配的主题</p>
      </div>
    </PopoverContent>
  </Popover>
</template>

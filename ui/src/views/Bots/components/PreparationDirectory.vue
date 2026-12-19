<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Check, ChevronDown, Folder, FolderOpen } from '@lucide/vue'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { vFolderEnd } from './preparation-project'

const props = defineProps<{
  id: string
  paths: string[]
  recommended?: string
  includeCurrent?: boolean
  checking?: boolean
  disabled?: boolean
}>()
const value = defineModel<string>({ required: true })
const emit = defineEmits<{ choose: [path: string] }>()
const open = ref(false)
const active = ref(-1)
const filter = ref('')
// The path check returns alternatives only. Add the checked current directory to the menu.
const options = computed(() => {
  const paths = props.includeCurrent && value.value.trim() ? [value.value.trim(), ...props.paths] : props.paths
  return paths.filter(path => path.toLowerCase().includes(filter.value))
})
const listId = computed(() => props.id + '-suggestions')
const optionId = (i: number) => listId.value + '-' + i
const input = () => document.getElementById(props.id) as HTMLInputElement | null
function show() {
  filter.value = ''
  active.value = -1
  open.value = true
}
function toggle() {
  if (open.value) open.value = false
  else {
    input()?.focus()
    show()
  }
}
function edit(event: Event) {
  filter.value = (event.target as HTMLInputElement).value.trim().toLowerCase()
  active.value = -1
  open.value = true
}
function choose(path: string) {
  open.value = false
  emit('choose', path)
  void nextTick(() => {
    const el = input()
    el?.focus({ preventScroll: true })
    el?.setSelectionRange(path.length, path.length)
  })
}
function keydown(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (!open.value) show()
    const count = options.value.length
    if (!count) return
    const down = event.key === 'ArrowDown'
    active.value = active.value < 0 ? (down ? 0 : count - 1) : (active.value + (down ? 1 : -1) + count) % count
    void nextTick(() => document.getElementById(optionId(active.value))?.scrollIntoView({ block: 'nearest' }))
  } else if (open.value && event.key === 'Enter') {
    event.preventDefault()
    const path = options.value[active.value]
    if (path) choose(path)
    else open.value = false
  } else if (open.value && event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    open.value = false
  }
}
watch(options, () => { active.value = -1 }, { flush: 'sync' })
watch(() => props.disabled, disabled => { if (disabled) open.value = false })
</script>

<template>
  <div class="directory-field">
    <label :for="id">存放目录</label>
    <Popover v-model:open="open">
      <PopoverAnchor class="directory-input">
        <Folder :size="15" aria-hidden="true" />
        <Input :id="id" v-model="value" v-folder-end :title="value" placeholder="输入本机绝对路径"
          autocomplete="off" spellcheck="false" :disabled="disabled" role="combobox" aria-autocomplete="list"
          :aria-expanded="open" :aria-controls="open ? listId : undefined"
          :aria-activedescendant="open && active >= 0 ? optionId(active) : undefined"
          @click="show" @input="edit" @keydown="keydown" @blur="open = false" />
        <button type="button" tabindex="-1" :disabled="disabled" aria-label="目录建议" :aria-expanded="open"
          @mousedown.prevent @click="toggle">
          <ChevronDown :size="14" />
        </button>
      </PopoverAnchor>
      <PopoverContent v-if="open" class="directory-menu" align="end" :collision-padding="10" hide-when-detached
        @open-auto-focus.prevent @close-auto-focus.prevent @mousedown.prevent
        @interact-outside="event => { if (input()?.parentElement?.contains(event.target as Node)) event.preventDefault() }">
        <ul :id="listId" role="listbox" aria-label="可选存放目录" :aria-busy="checking">
          <li v-for="(path, i) in options" :id="optionId(i)" :key="path" role="option" :title="path"
            :aria-selected="value === path" :class="{ active: i === active }" @pointermove="active = i" @click="choose(path)">
            <FolderOpen :size="16" aria-hidden="true" />
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <strong class="truncate">{{ path.split(/[\\/]/).filter(Boolean).at(-1) || path }}</strong>
                <span v-if="path === recommended" class="suggested">推荐</span>
              </div>
              <div class="full-path">{{ path }}</div>
            </div>
            <Check v-if="value === path" :size="15" aria-hidden="true" />
          </li>
        </ul>
        <p v-if="!options.length" role="status">{{ checking ? '正在检查目录…' : '没有匹配目录，可直接输入绝对路径。' }}</p>
      </PopoverContent>
    </Popover>
  </div>
</template>

<style scoped>
.directory-field { display: grid; gap: 4px; font-weight: 500; }
.directory-input { display: flex; align-items: center; position: relative; min-width: 0; color: var(--muted-foreground); }
.directory-input > svg { position: absolute; left: 9px; pointer-events: none; }
.directory-input input { padding-inline: 30px; }
.directory-input button {
  position: absolute; inset: 2px 2px 2px auto; display: grid; place-items: center;
  width: 26px; border-radius: 5px; color: inherit; cursor: pointer;
}
.directory-input button:hover { background: var(--muted); color: var(--foreground); }
.directory-input button[aria-expanded=true] svg { transform: rotate(180deg); }
:global([data-slot=popover-content].directory-menu) {
  width: max(340px, var(--reka-popover-trigger-width));
  max-width: min(100vw - 20px, var(--reka-popover-content-available-width));
  max-height: min(280px, var(--reka-popover-content-available-height)); overflow: auto;
  overscroll-behavior: contain; padding: 4px; border-radius: 10px; font-size: 12px; line-height: 1.45;
}
.directory-menu li {
  display: grid; grid-template-columns: 16px minmax(0, 1fr) 15px; gap: 9px;
  align-items: center; padding: 7px 9px; border-radius: 6px; cursor: pointer;
}
.directory-menu strong { font-weight: 550; }
.directory-menu li.active { background: var(--workbench-choice-hover); }
.directory-menu li[aria-selected=true] { background: color-mix(in srgb, var(--workbench-action) 9%, transparent); }
.directory-menu li.active[aria-selected=true] { background: color-mix(in srgb, var(--workbench-action) 15%, transparent); }
.directory-menu svg, .suggested { color: var(--workbench-action); }
.suggested { flex: none; font-size: 10px; padding: 0 5px; border-radius: 4px; background: color-mix(in srgb, currentColor 9%, transparent); }
.full-path, .directory-menu p { color: var(--workbench-secondary); font-size: 11px; overflow-wrap: anywhere; }
.directory-menu p { padding: 8px; }
</style>

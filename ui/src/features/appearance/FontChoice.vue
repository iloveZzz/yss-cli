<script setup lang="ts">
import { fontName } from '@yss/protocol/appearance'
import { ref, watch } from 'vue'
import { ChevronDown, Check, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { family, fonts } from './palettes'
const props = defineProps<{ item: (typeof fonts)[number]; name: string; locked: boolean }>()
const emit = defineEmits<{ save: [s: string] }>()
const open = ref(false),
  text = ref(''),
  error = ref('')
function focusField() {
  document.getElementById('local-' + props.item.key)?.focus()
}
function setOpen(v: boolean) {
  if (v) {
    text.value = props.name
    error.value = ''
  }
  open.value = v
}
function apply(s: string) {
  if (props.locked) return
  const val = s.trim()
  if (!fontName.safeParse(val).success) {
    error.value = '请输入一个本机字体名称，最多 100 个字符，例如 Menlo'
    focusField()
    return
  }
  setOpen(false)
  emit('save', val)
}
watch(
  () => props.locked,
  (v) => {
    if (v) setOpen(false)
  },
)
function clearFont() {
  text.value = ''
  error.value = ''
  focusField()
}
</script>
<template>
  <Popover :open="open" @update:open="setOpen">
    <PopoverTrigger as-child>
      <button class="field" :aria-label="item.name" :disabled="locked" :title="name || item.options[0]">
        <span :style="{ fontFamily: family(item.key, name) }">{{ name || item.options[0] }}</span
        ><ChevronDown />
      </button>
    </PopoverTrigger>
    <PopoverContent align="end" class="appearance-panel picker font-menu" :collision-padding="8">
      <div class="options">
        <button
          v-for="(p, i) in item.options"
          :key="p"
          :style="{ fontFamily: family(item.key, i ? p : '') }"
          @click="apply(i ? p : '')"
        >
          {{ p }} <Check v-if="name === (i ? p : '')" class="checked" />
        </button>
      </div>
      <form class="local" @submit.prevent="apply(text)">
        <label :for="'local-' + item.key">本机字体名称</label>
        <div class="entry">
          <input
            v-model="text"
            :id="'local-' + item.key"
            placeholder="手动输入字体名称"
            @input="error = ''"
            :aria-invalid="!!error"
            :aria-describedby="'fb-' + item.key"
          /><button
            v-if="text"
            type="button"
            aria-label="清空字体名称"
            @click="clearFont"
          >
            <X />
          </button>
        </div>
        <p class="sample" :style="{ fontFamily: family(item.key, text) }">{{ item.sample }}</p>
        <p :id="'fb-' + item.key" class="note" :class="{ bad: error }" role="status">
          {{ error || '若本机缺少字体或字形，将自动回退。清空后应用可恢复默认。' }}
        </p>
        <div class="end">
          <Button type="button" variant="outline" @click="setOpen(false)">取消</Button
          ><Button variant="default" type="submit">应用</Button>
        </div>
      </form>
    </PopoverContent>
  </Popover>
</template>

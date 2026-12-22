<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { useClipboard } from '@vueuse/core'
import { ArrowUpRight, BookOpenText, ChevronDown, Image, MonitorPlay, Paperclip } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { ReaderAttachment, ReaderResource } from '@/services/spec-reader'

const props = defineProps<{ items: ReaderResource[]; primary?: boolean; attachments?: ReaderAttachment[] }>()
const emit = defineEmits<{ preview: [item: ReaderResource] }>()
const { copy, copied, text } = useClipboard({ legacy: true })
const selected = shallowRef<ReaderResource>()
const lists = computed(() => [
  { label: '交互说明', icon: BookOpenText, rows: props.items.filter(i => i.kind === 'interaction') },
  { label: '查看原型', icon: MonitorPlay, rows: props.items.filter(i => i.kind === 'prototype' && !i.image) },
  { label: '查看参考图', icon: Image, rows: props.items.filter(i => i.image) },
].filter(list => list.rows.length))
function name(row: ReaderResource) {
  return [row.label, row.version, row.clauses?.join('、'), row.image ? '静态参考图' : row.reference ? '仅供参考' : ''].filter(Boolean).join(' · ')
}
function launch() {
  const item = selected.value
  selected.value = undefined
  if (item && props.items.includes(item)) requestAnimationFrame(() => emit('preview', item))
}
</script>
<template>
  <div class="spec-resources">
    <template v-for="{ label, icon, rows } in lists" :key="label">
      <Button v-if="rows.length === 1" size="sm" :variant="primary && label === '查看原型' ? 'default' : 'link'"
        :title="name(rows[0]!)" @click="emit('preview', rows[0]!)">
        <component :is="icon" />{{ label }}<span v-if="rows[0]?.reference && !rows[0]?.image">（参考）</span><ArrowUpRight />
      </Button>
      <DropdownMenu v-else>
        <DropdownMenuTrigger as-child>
          <Button size="sm" :variant="primary && label === '查看原型' ? 'default' : 'link'">
            <component :is="icon" />{{ label }}<ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="max-h-[55dvh] max-w-[min(420px,90vw)] overflow-y-auto"
          @close-auto-focus="launch">
          <DropdownMenuItem v-for="item in rows" :key="item.path" class="flex-col items-start gap-0.5"
            @select="selected = item">
            <span class="wrap-anywhere">{{ name(item) }}</span>
            <span class="wrap-anywhere text-xs text-muted-foreground">{{ item.path }}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </template>
    <DropdownMenu v-if="attachments?.length">
      <DropdownMenuTrigger as-child>
        <Button size="sm" variant="link"><Paperclip />附件 {{ attachments.length }}<ChevronDown /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" class="max-h-[55dvh] max-w-[min(420px,90vw)] overflow-y-auto">
        <p class="px-2 py-1 text-xs text-muted-foreground">仅提供工程内定位，选择可复制路径</p>
        <DropdownMenuItem v-for="item in attachments" :key="item.path" class="flex-col items-start gap-0.5"
          @select.prevent="copy(item.path)">
          <span class="wrap-anywhere">{{ item.type }} · {{ item.label }} {{ item.version }}</span>
          <span class="wrap-anywhere text-xs text-muted-foreground">{{ item.path }}</span>
          <small v-if="copied && text === item.path" role="status">路径已复制</small>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
</template>
<style scoped>
.spec-resources { display:flex; flex-wrap:wrap; gap:5px; min-width:0; align-items:center }
.spec-resources button { color:var(--workbench-action-hover); font-size:12px; padding-inline:9px }
.spec-resources button[data-variant="default"] { color:var(--workbench-on-action); background:var(--workbench-action) }
.spec-resources button :deep(svg) { width:15px; height:15px }
</style>

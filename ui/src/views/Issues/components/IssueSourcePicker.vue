<script setup lang="ts">
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue'
import { BookMarked, Check, ChevronDown, GitFork, Search, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { IssueSource } from '@/services/workbench-issues'
import { platformLabels, sourceHost } from '../schemas/issues'

const props = defineProps<{ source?: IssueSource; options: IssueSource[]; disabled: boolean }>()
const emit = defineEmits<{ select: [id: string] }>()
const search = shallowRef('')
const list = useTemplateRef<HTMLElement>('list')
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
const searchable = computed(() => props.options.length >= 8)
const filteredOptions = computed(() => {
  const q = search.value.trim().toLocaleLowerCase()
  if (!searchable.value || !q) return props.options
  return props.options.filter((option) =>
    `${option.slug} ${option.projectName} ${sourceHost(option)} ${platformLabels[option.platform]}`.toLocaleLowerCase().includes(q),
  )
})

function onOpenChange(open: boolean) {
  if (!open) {
    search.value = ''
    return
  }
  void nextTick(() => {
    list.value?.querySelector<HTMLElement>('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  })
}

function clearSearch() {
  search.value = ''
  searchInput.value?.focus()
}
</script>

<template>
  <header class="source-heading">
    <span class="source-mark"><BookMarked aria-hidden="true" /></span>
    <div class="source-identity">
      <h2>{{ source?.slug || '仓库 Issues' }}</h2>
      <p v-if="source">{{ platformLabels[source.platform] }} <span aria-hidden="true">·</span> {{ sourceHost(source) }} <span aria-hidden="true">·</span> {{ source.projectName }}</p>
    </div>
    <DropdownMenu v-if="options.length" :modal="false" @update:open="onOpenChange">
      <DropdownMenuTrigger as-child>
        <Button type="button" variant="outline" class="source-trigger" :disabled="disabled">
          <GitFork aria-hidden="true" /><span>切换来源</span><ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" :side-offset="4" :collision-padding="8" class="source-menu p-0">
        <div class="source-menu-head">
          <DropdownMenuLabel>已登记工程的仓库</DropdownMenuLabel>
          <span class="muted">{{ options.length }} 个</span>
        </div>
        <div v-if="searchable" class="source-menu-search" @keydown.stop @pointerdown.stop @click.stop>
          <Search :size="13" aria-hidden="true" />
          <input ref="searchInput" v-model="search" type="search" placeholder="搜索仓库或工程" aria-label="搜索来源仓库" autocomplete="off" />
          <button v-if="search" type="button" class="source-menu-clear" aria-label="清除搜索" @click="clearSearch">
            <X :size="12" aria-hidden="true" />
          </button>
        </div>
        <DropdownMenuSeparator class="m-0" />
        <div ref="list" v-scroll-edges class="source-menu-list scroll-fade-y">
          <DropdownMenuItem
            v-for="option in filteredOptions"
            :key="option.id"
            class="source-item"
            :data-selected="option.id === source?.id ? 'true' : undefined"
            @select="emit('select', option.id)"
          >
            <span class="source-option">
              <strong>{{ option.slug }}</strong>
              <small>{{ platformLabels[option.platform] }} · {{ sourceHost(option) }} · {{ option.projectName }}</small>
              <small>{{ option.basis === 'tracker' ? 'Issue 跟踪仓库' : '工程远端仓库' }}</small>
              <span v-if="option.id === source?.id" class="sr-only">当前来源</span>
            </span>
            <Check v-if="option.id === source?.id" class="source-check" aria-hidden="true" />
          </DropdownMenuItem>
          <p v-if="searchable && !filteredOptions.length" class="source-menu-empty muted">没有匹配的来源仓库</p>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  </header>
</template>

<style scoped>
.source-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 20px 20px 12px; }
.source-mark { display: grid; flex: none; place-items: center; width: 40px; height: 40px; border: 1px solid var(--yss-colors-border); border-radius: 10px; background: var(--yss-colors-primary-bg); color: var(--yss-color-primary-control-active); }
.source-mark svg { width: 20px; height: 20px; stroke-width: 1.7; }
.source-identity { flex: 1; min-width: 0; }
.source-identity h2 { color: var(--yss-colors-text-title); font-size: 19px; font-weight: 650; line-height: 1.35; letter-spacing: -.25px; overflow-wrap: anywhere; }
.source-identity p { margin-block-start: 3px; color: var(--brand-color-text-secondary); font-size: 12px; overflow-wrap: anywhere; }
.source-identity p > span { margin-inline: 2px; }
.source-trigger { flex: none; gap: 6px; }
.source-trigger svg:last-child { width: 12px; }
.source-menu { display: flex; flex-direction: column; width: min(296px, var(--reka-dropdown-menu-content-available-width)); max-height: var(--reka-dropdown-menu-content-available-height); overflow: hidden; }
.source-menu-head { display: flex; align-items: center; justify-content: space-between; padding: 6px 10px 4px; font-size: 11px; flex: none; }
.source-menu-head :deep([data-slot='dropdown-menu-label']) { padding: 0; }
.source-menu-search { position: relative; display: flex; align-items: center; padding: 4px 8px 8px; flex: none; }
.source-menu-search svg { position: absolute; left: 15px; color: var(--brand-color-text-secondary); pointer-events: none; }
.source-menu-search input { width: 100%; height: 28px; min-height: 28px; padding: 2px 24px 2px 24px; border: 1px solid var(--yss-colors-border-control); border-radius: 6px; background: var(--brand-color-bg-container); font-size: 12px; }
.source-menu-clear { position: absolute; right: 12px; display: grid; place-items: center; width: 20px; height: 20px; border: 0; border-radius: 4px; background: transparent; color: var(--brand-color-text-secondary); }
.source-menu-list { min-height: 0; flex: 1 1 auto; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: 4px; }
.source-menu-empty { margin: 0; padding: 12px 8px; text-align: center; font-size: 12px; }
.source-item { justify-content: space-between; min-height: 44px; }
.source-option { display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; }
.source-option strong { font-size: 13px; font-weight: 550; }
.source-option small { color: var(--brand-color-text-secondary); font-size: 11px; }
.source-check { flex: none; color: var(--yss-color-primary-control-active); }
@container issue-panel (width < 440px) {
  .source-heading { gap: 7px 9px; padding: 14px 12px 8px; }
  .source-mark { width: 32px; height: 32px; }
  .source-mark svg { width: 16px; height: 16px; }
  .source-identity h2 { font-size: 16px; }
  .source-trigger { padding-inline: 7px; }
  .source-trigger svg { display: none; }
}
</style>

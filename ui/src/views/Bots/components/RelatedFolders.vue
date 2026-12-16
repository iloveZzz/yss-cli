<script setup lang="ts">
import { computed, ref } from 'vue'
import { Folder, Plus, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import type { BotFolderWorkspace, BotProject, BotSibling } from '@/services/workbench-bots'
import { accessLabel, workspaceStatus } from '../schemas/workspace-access'

const props = defineProps<{ workspace: BotFolderWorkspace; project: BotProject; selected: BotSibling[]; disabled?: boolean }>()
const emit = defineEmits<{ change: [value: BotSibling[]] }>()
const open = ref(false)
const current = computed(() => props.workspace.homes.flatMap(home => home.members)
  .flatMap(member => member.choices).find(choice => choice.source === 'project'))
const candidates = computed(() => new Map(props.workspace.candidates.map(item => [item.id, item])))
const selectedIds = computed(() => new Set(props.selected.map(item => item.id)))
function pick({ id, name }: BotSibling, include: boolean) {
  const items = props.selected.filter(item => item.id !== id)
  emit('change', include ? [...items, { id, name }] : items)
}
function savedStatus(id: string) {
  const item = candidates.value.get(id)
  if (!item) return '已失效'
  if (item.linked) return '已由 Home 关联'
  return item.reason || accessLabel(item.permission, item.scope)
}
</script>

<template>
  <div class="related-folders">
    <p class="text-xs text-muted-foreground">本机个人单聊自动识别同一 Home 的工程。</p>
    <div class="folder-row" :title="project.rootPath">
      <Folder :size="14" /><span class="truncate">{{ project.name }}</span>
      <span class="folder-right">本工程 · {{ current ? workspaceStatus(current) : accessLabel(workspace.permission) }}</span>
    </div>
    <template v-for="home in workspace.homes" :key="home.id">
      <p class="folder-heading">{{ workspace.homes.length > 1 ? home.name + ' · ' : '' }}Home 关联工程</p>
      <template v-for="member in home.members" :key="member.key">
        <div v-if="!member.choices.length" class="folder-row"><Folder :size="14" />{{ member.key }}<span class="folder-right">{{ member.reason || '已失效' }}</span></div>
        <template v-for="choice in member.choices" :key="choice.root">
          <div v-if="choice.source !== 'project'" class="folder-row" :title="choice.root">
            <Folder :size="14" /><span class="truncate">{{ choice.root.split(/[\\/]/).pop() }}</span>
            <span class="folder-right">{{ workspaceStatus(choice) }}</span>
          </div>
        </template>
      </template>
    </template>
    <p class="folder-heading">其他同级文件夹</p>
    <div v-for="item in selected" :key="item.id" class="folder-row">
      <Folder :size="14" /><span class="truncate" :title="item.name">{{ item.name }}</span>
      <span class="folder-right">{{ savedStatus(item.id) }}</span>
      <Button type="button" variant="ghost" size="icon" class="size-6" :disabled="disabled"
        :aria-label="'移除 ' + item.name" @click="pick(item, false)"><X :size="14" /></Button>
    </div>
    <Button type="button" variant="ghost" size="sm" class="h-7 px-1" :aria-expanded="open"
      :disabled="disabled" @click="open = !open"><Plus v-if="!open" :size="14" />{{ open ? '收起同级文件夹' : '添加同级文件夹' }}</Button>
    <div v-if="open" class="max-h-48 overflow-y-auto" aria-label="同级文件夹">
      <p v-if="!workspace.candidates.length" class="text-xs text-muted-foreground">没有可添加的同级文件夹</p>
      <label v-for="item in workspace.candidates" :key="item.id" class="folder-row" :title="item.root">
        <Checkbox :model-value="item.linked || selectedIds.has(item.id)"
          :disabled="disabled || item.linked || !!item.reason" @update:model-value="pick(item, $event === true)" />
        <span class="truncate">{{ item.name }}</span>
        <span class="folder-right">{{ item.linked ? '已关联' : savedStatus(item.id) }}</span>
      </label>
    </div>
  </div>
</template>

<style scoped>
.related-folders { min-width: 0; margin: 0 0 4px 23px; font-size: 13px; }
.folder-heading { margin: 9px 0 2px; color: var(--muted-foreground); font-size: 12px; font-weight: 500; }
.folder-row { display: flex; align-items: center; gap: 6px; min-height: 26px; min-width: 0; }
.folder-row > :first-child { flex-shrink: 0; }
.folder-right { margin-left: auto; max-width: 58%; flex-shrink: 0; font-size: 12px; color: var(--muted-foreground); text-align: right; }
</style>

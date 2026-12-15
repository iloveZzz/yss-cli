<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRight, CircleHelp, FolderKanban, Plus, Search, ShieldCheck, SlidersHorizontal, X, Check } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import Icon from './components/WorkbenchRailIcon.vue'
import Pick from './Pick.vue'
import { catalog, groupNames, lead, matches, profiles, projects, type Scenario, type Bot } from './catalog'

const props = defineProps<{ bots:Bot[]; disabled:boolean; missing:boolean; readOnly:boolean }>()
const project = defineModel<string>('project', { required:true })
const emit = defineEmits<{ inspect:[item:Scenario]; create:[item:Scenario]; channel:[id:string] }>()
const search = ref('')
const profile = ref('')
const filterOpen = ref(false)
const visible = computed(() => catalog.filter(item => matches(item, search.value, profile.value)))
const groups = computed(() => Object.entries(groupNames).map(([id, label]) => ({
  id, label, items:visible.value.filter(t => t.kind === 'assistant' && t.category === id),
})).filter(g => g.items.length))
const channelResults = computed(() => search.value.trim() ? visible.value.filter(t => t.kind === 'channel') : [])
function clear() { search.value = profile.value = ''; filterOpen.value = false }
</script>
<template>
  <main class="library page">
    <div class="library-tools row">
      <div class="row intro">
        <span>根据工作场景选择助手</span>
        <Popover>
          <PopoverTrigger as-child><Button variant="ghost" size="icon" aria-label="模板库说明"><CircleHelp /></Button></PopoverTrigger>
          <PopoverContent align="start" class="info-pop">
            <h3>模板库说明</h3>
            <p>10 个助手模板与 3 个协作频道，覆盖 7 类工程 Profile、224 项随包技能。</p>
            <p>一键创建使用当前模型与工程，默认只读。点击卡片可改名、查看技能和选择起步案例。</p>
          </PopoverContent>
        </Popover>
      </div>
      <div class="search">
        <Search />
        <Input aria-label="搜索模板" placeholder="搜索模板、职责或技能" v-model="search" @keydown.esc="search = ''" />
        <Button v-if="search" variant="ghost" size="icon" aria-label="清空搜索" @click="search = ''"><X /></Button>
      </div>
      <div class="project-pick"><FolderKanban /><Pick :disabled="readOnly" label="关联工程" :options="projects" v-model="project" /></div>
      <Popover v-model:open="filterOpen">
        <PopoverTrigger as-child>
          <Button variant="outline" :class="{ filtered: profile }" aria-label="筛选"><SlidersHorizontal />{{ profile || '筛选' }}</Button>
        </PopoverTrigger>
        <PopoverContent align="end" class="filter-pop">
          <div class="row spread"><b>按 Profile 筛选</b><Button variant="ghost" size="sm" @click="clear">重置</Button></div>
          <Button v-for="p in ['', ...profiles]" :key="p" variant="ghost" :aria-pressed="profile === p" @click="profile = p; filterOpen = false">
            {{ p || '全部' }}<Check v-if="profile === p" />
          </Button>
        </PopoverContent>
      </Popover>
    </div>
    <section v-for="group in groups" :key="group.id" class="library-group" :aria-label="group.label">
      <h2>{{ group.label }}</h2>
      <div class="template-grid">
        <article v-for="t in group.items" :key="t.id" class="tpl" :class="{ special:t.id === lead }" :data-template="t.id">
          <Button class="inspect" variant="ghost" :aria-label="'配置' + t.name" @click="emit('inspect', t)">
            <Icon :name="t.icon" />
            <span class="copy">
              <span class="card-title">{{ t.name }}</span>
              <span class="purpose">{{ t.title }}</span>
            </span>
          </Button>
          <div class="tpl-bottom">
            <span v-if="t.id === lead" class="row read-only"><ShieldCheck />只读协调</span>
            <span v-if="bots.some(b => b.name === t.name)" class="warning">已重名，将自动编号</span>
            <span v-if="missing && t.id === 'frontend-engineer'" class="warning">技能不可用</span>
            <Button class="quick" size="sm" variant="ghost" :aria-label="'一键创建' + t.name"
              :disabled="disabled || (missing && t.id === 'frontend-engineer')" @click="emit('create', t)">
              <Plus />一键创建
            </Button>
          </div>
        </article>
      </div>
    </section>
    <section class="library-group" v-if="channelResults.length">
      <h2>协作频道</h2>
      <div class="template-grid">
        <Button v-for="t in channelResults" :key="t.id" class="channel-result" variant="outline" @click="emit('channel', t.id)">
          <Icon :name="t.icon"/><b>{{ t.name }}</b><ChevronRight />
        </Button>
      </div>
    </section>
    <div v-if="!channelResults.length && !groups.length" class="empty">
      <Search /><h2>没有找到匹配的模板</h2><p>试试「前端」「审查」或技能名称。</p>
      <Button variant="outline" @click="clear">重置筛选</Button>
    </div>
  </main>
</template>

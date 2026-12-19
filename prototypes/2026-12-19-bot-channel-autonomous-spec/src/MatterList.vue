<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from '@/registry/new-york-v4/ui/button'
import { Input } from '@/registry/new-york-v4/ui/input'
import {
  Search,
  ChevronRight,
  CircleCheck,
  CirclePause,
  CircleDashed,
  CircleAlert,
  CircleStop,
  X,
  Plus,
} from '@lucide/vue'
import { workspace } from './workspace'
import { closed, needsMe, matchesWork, nextStep, states, canResume } from './catalog'
const { s, room, works, work, dm, close, jump, compose, channelView } = workspace()
const props = defineProps<{ mode: string }>()
const query = ref('')
const local = computed(() => props.mode === 'work')
const inbox = computed(() => props.mode === 'attention')
const source = computed(() =>
  local.value ? works.value : inbox.value ? s.current.filter(needsMe) : s.current,
)
const found = computed(() =>
  source.value.filter(
    (t) =>
      matchesWork(t, query.value) ||
      s.rooms[t.room].title.toLowerCase().includes(query.value.trim().toLowerCase()),
  ),
)
const groups = computed(() =>
  [
    { label: '需要我处理', rows: found.value.filter(needsMe) },
    { label: '在办', rows: found.value.filter((t) => !closed(t) && !needsMe(t)) },
    { label: '历史', rows: found.value.filter(closed) },
  ].filter((g) => g.rows.length),
)
</script>
<template>
  <div class="scroll directory">
    <p class="where">
      {{ local ? room.title : inbox ? '各频道中需要你决定或补充的事项' : '所有频道'
      }}<span>{{ found.length }} 件</span>
    </p>
    <div class="lookup" v-if="source.length">
      <Search /><Input
        type="search"
        v-model="query"
        aria-label="搜索协作事项"
        placeholder="搜索事项、频道或版本"
      />
      <Button v-if="query" size="icon" class="ico" variant="ghost" aria-label="清除搜索" @click="query = ''"
        ><X
      /></Button>
    </div>
    <section v-for="group in groups" :key="group.label">
      <h3>
        {{ group.label }} <span>{{ group.rows.length }}</span>
      </h3>
      <Button
        v-for="a in group.rows"
        :key="a.id"
        class="result-link entry"
        variant="ghost"
        :aria-current="!dm && work?.id === a.id ? 'true' : undefined"
        @click="jump(a)"
      >
        <CircleAlert v-if="needsMe(a)" class="attention" /><CircleCheck
          v-else-if="a.status === 'done'"
          class="complete"
        />
        <CirclePause v-else-if="canResume(a)" /><CircleStop v-else-if="closed(a)" /><CircleDashed
          v-else
          class="active"
        />
        <span class="description"
          ><strong>{{ a.title }} · 第 {{ a.version }} 版</strong>
          <small>{{ local ? '' : s.rooms[a.room].title + ' · ' }}{{ nextStep(a) }}</small></span
        >
        <span class="tag" :class="{ attention: needsMe(a) }">{{ states[a.status] }}</span><ChevronRight />
      </Button>
    </section>
    <div v-if="!found.length" class="nothing" role="status">
      <p>
        {{
          query
            ? '没有匹配的协作事项'
            : inbox
              ? '暂时没有需要你处理的事项'
              : '还没有协作事项，直接在频道说出目标即可。'
        }}
      </p>
      <Button v-if="query" variant="link" @click="query = ''">清除筛选</Button>
    </div>
  </div>
  <footer>
    <Button v-if="local" variant="ghost" @click="channelView(s.room, 0)">返回频道消息</Button>
    <Button v-if="local" @click="compose"><Plus />新交办</Button>
    <Button v-else variant="outline" @click="close">返回</Button>
  </footer>
</template>
<style scoped>
.directory {
  padding: 13px 16px 14px;
}
.where,
h3 {
  display: flex;
  align-items: center;
  color: var(--ap-dim);
  gap: 6px;
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.where {
  justify-content: space-between;
  margin: 0 4px 10px;
}
.where span {
  flex: none;
}
.lookup {
  position: relative;
}
.lookup input[data-slot] {
  width: 100%;
  height: 32px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--ap-sub);
  padding: 4px 31px;
  font-size: 13px;
  color: var(--ap-ink);
  box-shadow: none;
}
.lookup input:focus-visible,
.entry:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 1px;
}
.lookup input::-webkit-search-cancel-button {
  display: none;
}
.lookup > svg,
.lookup button {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  color: var(--ap-dim);
}
.lookup > svg {
  width: 15px;
  height: 15px;
  left: 9px;
}
.lookup button {
  right: 4px;
}
h3 {
  margin: 16px 5px 5px;
  font-weight: 550;
}
h3 span {
  font-variant-numeric: tabular-nums;
  font-weight: 400;
}
.entry[data-slot='button'] {
  color: var(--ap-ink);
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  gap: 10px;
  width: 100%;
  padding: 10px;
  border-radius: 8px;
  line-height: 1.5;
  white-space: normal;
}
.entry[aria-current],
.entry:hover {
  background: var(--ap-sub);
}
.entry svg,
.tag {
  color: var(--ap-dim);
}
.tag {
  font-size: 12px;
  max-width: 7em;
}
.description {
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: left;
}
.description strong,
.description small {
  display: block;
}
.description strong {
  font-size: 14px;
  font-weight: 550;
}
.description small {
  margin-top: 2px;
  font-weight: 400;
}
.entry .attention {
  color: var(--orange);
}
.entry .complete {
  color: var(--ok);
}
.entry .active {
  color: var(--brand);
}
.nothing {
  text-align: center;
  padding: 26px 0;
  color: var(--ap-dim);
  font-size: 13px;
}
@media (max-width: 480px) {
  .entry[data-slot='button'] {
    grid-template-columns: auto minmax(0, 1fr) auto;
    padding: 8px 4px;
    gap: 7px;
  }
  .entry svg:last-child {
    display: none;
  }
  .tag {
    max-width: 6em;
  }
  .description strong {
    font-size: 13px;
  }
}
</style>

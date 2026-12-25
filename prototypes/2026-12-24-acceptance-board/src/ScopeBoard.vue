<script setup lang="ts">
import QuickActions from './QuickActions.vue'
import type { Pilot } from './pilot'
import { computed } from 'vue'
import { CircleDashed, CircleDot, History, Archive, FolderTree, Layers3, ChevronRight } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { summary, scopeStates } from './progress'
import { type AC, type Task } from './model'
const props = defineProps<{
  pilot: Pilot
  readonly: boolean
  items: AC[]
  chosen: string[]
  state: (a: AC) => string
  linked: (id: string) => Task[]
}>()
defineEmits<{ quick: [id: string, mode: string]; open: [a: AC]; toggle: [id: string] }>()
const icons = [CircleDot, CircleDashed, History, Archive]
const columns = computed(() =>
  scopeStates.map((label, i) => ({
    label,
    icon: icons[i],
    cards: props.items.filter((a) => props.state(a) === label),
  })),
)
</script>
<template>
  <div class="board scopeboard" :style="{ '--lanes': columns.filter((c) => c.cards.length).length }">
    <section
      v-for="({ label, icon, cards }, i) in columns"
      v-show="cards.length"
      :key="label"
      :class="'lane lane' + [1, 0, 2, 3][i]"
    >
      <h2>
        <component :is="icon" :class="'s' + [1, 0, 2, 3][i]" />{{ label }} <span>{{ cards.length }}</span>
      </h2>
      <div v-for="a in cards" :key="a.id" class="scopeitem" :class="{ picked: chosen.includes(a.id) }">
        <div class="meta">
          <Checkbox
            v-if="!a.excluded && !readonly"
            :aria-label="'选择 ' + a.id"
            :model-value="chosen.includes(a.id)"
            @update:model-value="$emit('toggle', a.id)"
          /><span>{{ a.id }}</span>
          <div class="grow" />
          <QuickActions v-if="!readonly && !a.excluded" :id="a.id" @choose="$emit('quick', a.id, $event)" />
          <span class="frtotal22"><Layers3 />{{ a.fr.length }} 项需求</span>
        </div>
        <Button variant="ghost" class="acopen" @click="$emit('open', a)">
          <strong>{{ a.title.replace('【已裁剪/延后】', '') }}</strong>
          <span
            v-if="summary(a, linked(a.id), pilot)"
            class="attached"
            :class="{ issue22: /失败|异常|退回/.test(summary(a, linked(a.id), pilot)) }"
            >{{ summary(a, linked(a.id), pilot) }}</span
          >
          <span v-if="linked(a.id).length" class="links17"
            ><FolderTree />{{ linked(a.id).length }} 项团队任务<ChevronRight
          /></span>
        </Button>
      </div>
      <p v-if="!cards.length" class="empty">暂无匹配验收</p>
    </section>
  </div>
</template>

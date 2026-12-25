<script setup lang="ts">
import { computed } from 'vue'
import { Button } from '@/components/ui/button'
import { ChevronRight, UserRoundPlus, FolderTree, ListChecks } from '@lucide/vue'
import { finish, owners, type Task } from './model'
import WorkState from './WorkState.vue'
const props = defineProps<{ items: Task[]; childrenOnly?: boolean; highlight?: number }>()
defineEmits<{ open: [id: number]; locate: [] }>()
const direct = computed(() => props.items.filter((t) => t.parent))
const done = computed(() => direct.value.filter(finish).length)
const nested = (t: Task) => !props.childrenOnly && props.items.some((x) => x.id === t.parent)
</script>
<template>
  <section class="d21-tasks">
    <div class="d21-section">
      <h3><ListChecks />{{ childrenOnly ? '子任务' : '团队交付' }}</h3>
      <span v-if="childrenOnly">{{ done }} / {{ direct.length }} 完成</span>
      <span v-else>{{ items.length - direct.length }} 项目标 · {{ direct.length }} 项子任务</span>
      <Button
        v-if="childrenOnly"
        variant="ghost"
        aria-label="定位层级"
        title="定位层级"
        @click="$emit('locate')"
        ><FolderTree
      /></Button>
    </div>
    <div v-if="childrenOnly" class="d21-meter" aria-hidden="true">
      <i v-for="item in direct" :key="item.id" :class="{ filled: finish(item) }" />
    </div>
    <div class="d21-rows">
      <Button
        v-for="item in items"
        :key="item.id"
        variant="ghost"
        class="d21-task"
        :data-task="item.id"
        :class="{ nested: nested(item), created23: highlight === item.id }"
        @click="$emit('open', item.id)"
      >
        <span class="d21-face" :title="item.owner">
          <UserRoundPlus v-if="item.owner === '未配置'" />
          <img v-else :src="owners[item.owner] || owners['审查 Bot']" :alt="item.owner" />
        </span>
        <span class="d21-rowtitle"
          ><small>#{{ item.id }}</small> {{ item.title }}</span
        >
        <WorkState :task="item" /><ChevronRight />
      </Button>
    </div>
  </section>
</template>

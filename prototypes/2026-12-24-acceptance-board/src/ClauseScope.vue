<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from '@/components/ui/button'
import cloudImage from '../../../ui/src/assets/project-icons/cloud.png?inline'
import { ChevronDown, ChevronUp } from '@lucide/vue'
import { byId, digest } from './model'
import { prior } from './intakeScope'
const props = defineProps<{ ids: string[]; historical?: boolean }>()
const expanded = ref(false)
const rows = computed(() =>
  props.ids.map((id) => (props.historical ? prior.clauses.find((a) => a.id === id)! : byId(id))),
)
</script>
<template>
  <div class="clause-scope" v-if="ids.length">
    <div class="cs-header">
      <img class="project22" :src="cloudImage" alt="" />移动端 MVP
      <small>· {{ historical ? '旧版 ' + prior.revision : '本版 ' + digest }}</small
      ><span class="grow" /><small>{{ ids.length }} 条验收</small>
    </div>
    <div v-for="a in rows.slice(0, expanded ? rows.length : 3)" :key="a.id" class="cs-line">
      <span>{{ a.id }}</span>
      <div>
        <b>{{ a.title }}</b><small>{{ a.fr.join(' · ') }}</small>
      </div>
      <small>第 {{ a.line }} 行</small>
    </div>
    <Button
      v-if="ids.length > 3"
      variant="ghost"
      class="cs-more"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
      >{{ expanded ? '收起' : '查看全部 ' + ids.length + ' 条'
      }}<component :is="expanded ? ChevronUp : ChevronDown"
    /></Button>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { ListChecks, Check, ChevronRight } from '@lucide/vue'
import { byId, digest, fr } from './model'
import { prior } from './intakeScope'
const props = defineProps<{
  ids: string[]
  historical?: boolean
  primary?: string
  review?: boolean
  editing?: boolean
}>()
const open = ref(false)
const rows = computed(() =>
  props.ids.map((id) => (props.historical ? prior.clauses.find((a) => a.id === id)! : byId(id))),
)
const common = computed(
  () => rows.value[0]?.fr.filter((k) => rows.value.every((a) => a.fr.includes(k))) || [],
)
const main = computed(() => props.primary ?? (common.value.length === 1 ? common.value[0] : ''))
</script>
<template>
  <section class="intake-scope">
    <div class="acb-line">
      <Button
        class="intake-toggle"
        variant="ghost"
        :aria-expanded="editing || open || review || false"
        :disabled="editing || review"
        @click="open = !open"
      >
        <ListChecks class="accent" /><strong>本次 {{ ids.length }} 条验收条件</strong
        ><ChevronRight v-if="!review && !editing" :class="{ turned: open }" />
      </Button>
      <slot name="actions" />
    </div>
    <template v-if="open || review || editing">
      <small>移动端 MVP · {{ historical ? '旧版 ' + prior.revision : '本版 ' + digest }}</small>
      <div class="intake-rows">
        <slot v-if="editing" name="edit" />
        <div v-else v-for="a in rows" :key="a.id" class="scope-source">
          {{ a.id }}　{{ a.title }}<small>{{ a.fr.join(' · ') }} · 第 {{ a.line }} 行</small>
        </div>
      </div>
    </template>
    <slot>
      <div v-if="main" class="intake-main" :title="common.length === 1 ? '唯一共同需求' : '已指定主需求'">
        <Check class="accent" />{{ main }} {{ fr[main] }}
      </div>
      <small v-else-if="ids.length">引用各条验收的原始需求，交办时核对归属。</small>
    </slot>
  </section>
</template>

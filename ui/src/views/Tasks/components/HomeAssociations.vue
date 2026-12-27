<script setup lang="ts">
import { computed, reactive } from 'vue'
import { FolderGit2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import SingleSelect from '@/components/SingleSelect.vue'
import type { ProgressHome } from '@yss/protocol/board-progress'
import type { ProgressOperation } from '../schemas/delivery'

const props = defineProps<{ home:ProgressHome; busy:boolean; canRegister:boolean }>()
const emit = defineEmits<{ submit:[value:ProgressOperation]; register:[] }>()
const selected = reactive(new Map<string,string>())
const available = computed(() => props.home.rows.map(row => ({
  entry:row.entry,
  choices:row.choices.map(c=>({value:c.key, label:c.name, description:[c.project ? '已登记' : '确认后登记',c.branch].filter(Boolean).join(' · ')})),
})))
const chosen = computed(() => available.value.flatMap(row => row.choices
  .filter(c=>c.value===selected.get(row.entry)).map(c=>c.value)))
const ambiguous = computed(() => available.value.some(row => row.choices.length>1 && !selected.get(row.entry)))
const registration = computed(() => props.home.rows.some(r=>r.choices.some(c=>!c.project && chosen.value.includes(c.key))))
for (const row of available.value) if (row.choices.length===1) selected.set(row.entry,row.choices[0].value)
</script>
<template>
  <section class="association">
    <div><b><FolderGit2/> 待关联的产品工程</b>
      <small>只更新本次确认的关联。关联不会派发任务或授予写入权限。</small>
    </div>
    <div v-for="row in available" :key="row.entry" class="link-row">
      <b>{{ row.entry }}</b>
      <SingleSelect v-if="row.choices.length" :model-value="selected.get(row.entry) || ''" :aria-label="'选择工作树 '+row.entry"
        :options="[{value:'',label:row.choices.length>1?'选择工作树':'暂不关联'},...row.choices]"
        @update:model-value="selected.set(row.entry,$event)" />
      <button v-else-if="canRegister" class="accent" @click="emit('register')">登记未找到的目录</button>
      <small v-else>未找到可用的本机工作树</small>
      <small v-if="selected.get(row.entry)">{{row.choices.find(c=>c.value===selected.get(row.entry))?.description}}</small>
    </div>
    <div v-if="available.some(row=>row.choices.length)" class="acb-line">
      <small>{{ chosen.length>12 ? '一次最多关联 12 个工程' : ambiguous ? '多份工作树待选' : '已选 ' + chosen.length + ' 个工程' }}</small>
      <span class="grow"/>
      <Button :disabled="busy || !chosen.length || chosen.length>12 || (registration && !canRegister)"
        @click="emit('submit',{action:'associate',associations:{revision:home.revision,choices:chosen}})">
        {{ registration ? '确认登记并关联' : chosen.length ? '确认关联已有工程' : '选择工作树' }}
      </Button>
    </div>
  </section>
</template>
<style scoped>
.association { display:grid; gap:9px; border:1px solid var(--acb-line); padding:12px; border-radius:9px; min-width:0; }
.link-row { display:grid; grid-template-columns:minmax(60px,.5fr) minmax(0,1fr); gap:2px 8px; align-items:center; }
.link-row small:last-child { grid-column:2 }
.association small { display:block; font-size:12px; color:var(--acb-muted); line-height:1.5; }
</style>

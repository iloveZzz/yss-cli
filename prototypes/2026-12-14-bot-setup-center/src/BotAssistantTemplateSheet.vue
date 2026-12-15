<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, ShieldCheck, BookOpen, Layers, CircleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import Icon from './components/WorkbenchRailIcon.vue'
import Disclosure from './Disclosure.vue'
import Pick from './Pick.vue'
import { projects, lead, initialSetup, uniqueName, type Scenario, type Setup, type Bot } from './catalog'

const props = defineProps<{ item:Scenario; bots:Bot[]; runtime:string; project:string; blocked:boolean; missing:boolean; readOnly:boolean; reason:string }>()
const emit = defineEmits<{ close:[]; submit:[action:'apply'|'proposal'|'draft', setup:Setup] }>()
const plan = ref(initialSetup(props.item, props.project, props.runtime, props.bots))
const name = computed(() => uniqueName(plan.value.name.trim(), props.bots.map(b => b.name)))
const invalid = computed(() => !name.value || props.blocked || props.missing)
function send(action:'apply'|'proposal'|'draft') {
  if (!name.value || (invalid.value && action !== 'draft')) return
  emit('submit', action, { ...plan.value, name:name.value })
}
</script>
<template>
  <Sheet :open="true" @update:open="v => !v && emit('close')">
    <SheetContent class="assistant-sheet" @close-auto-focus.prevent>
      <header class="row">
        <Icon :name="item.icon" />
        <div><SheetTitle>{{ item.name }}</SheetTitle><SheetDescription>{{ item.title }}</SheetDescription></div>
      </header>
      <div class="sheet-body">
        <div class="field">
          <Label for="assistant-name">助手名称</Label>
          <Input :disabled="readOnly" id="assistant-name" v-model="plan.name" maxlength="128" :aria-invalid="!name" />
          <small v-if="!name" class="warning">请输入助手名称。</small>
          <small v-else-if="name !== plan.name.trim()" class="warning">同名助手已存在，将创建「{{ name }}」。</small>
        </div>
        <div class="field">
          <Label>关联工程</Label>
          <Pick :disabled="readOnly" v-model="plan.project" label="助手关联工程" :options="projects" />
        </div>
        <div class="row spread"><b>权限范围</b><span class="row read-only"><ShieldCheck />{{ item.id === lead ? '只读协调' : '默认只读' }}</span></div>
        <div class="fold-group">
          <Disclosure v-if="item.recommendedSkills.length" :label="'推荐技能（' + item.recommendedSkills.length + '）'">
            <div v-for="(skill, i) in item.recommendedSkills" :key="skill" class="row skill">
              <Layers />{{ skill }} <span v-if="missing && i === 0" class="warning">不可用</span>
            </div>
          </Disclosure>
          <Disclosure label="角色说明"><p>{{ item.instruction }}</p></Disclosure>
        </div>
        <section v-if="item.examples.length">
          <h3 class="row"><BookOpen />起步案例</h3>
          <small>选中后带入首条草稿，创建时不会自动发送。</small>
          <Button :disabled="readOnly" v-for="ex in item.examples" :key="ex.title" variant="outline" class="sample"
            :aria-pressed="plan.starter === ex.title" @click="plan.starter = plan.starter === ex.title ? undefined : ex.title">
            <span><strong>{{ ex.title }}</strong><small>{{ ex.expectedOutcome }}</small></span><Check v-if="plan.starter === ex.title" />
          </Button>
        </section>
        <p v-else class="hint">{{ item.description }}</p>
      </div>
      <footer>
        <p class="row warning" v-if="missing || reason"><CircleAlert />{{ missing ? '推荐技能不可用，请先恢复技能。' : reason }}</p>
        <div class="row actions">
          <Button variant="ghost" :disabled="!name || readOnly" @click="send('draft')">填入定制</Button>
          <Button variant="outline" :disabled="invalid" @click="send('proposal')">生成提案</Button>
          <Button :disabled="invalid" @click="send('apply')">创建并打开</Button>
        </div>
      </footer>
    </SheetContent>
  </Sheet>
</template>

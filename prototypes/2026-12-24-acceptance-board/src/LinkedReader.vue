<script setup lang="ts">
import { computed, ref, watch, nextTick } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { ArrowLeft, ChevronRight, Columns3, FileText, Search } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { acs, byId, fr, digest, notes, observations, type Task } from './model'
import { phase, phases } from './team'
import extracts from './extracts.json'
const open=defineModel<boolean>({required:true})
const props=defineProps<{tasks:Task[];available:boolean}>()
defineEmits<{clause:[id:string];task:[id:number];board:[id:string]}>()
const tab=ref('需求与验收')
const id=defineModel<string>('clause', {required:true})
const queries = ref({ fr: '', ac: '' })
const narrow = useMediaQuery('(max-width: 780px)')
const directory = ref(false)
const catalog = ref<HTMLElement>()
const page = ref<HTMLElement>()
const excerpts:Record<string,string[]>=extracts
const condition=computed(()=>byId(id.value))
const requirements = Object.entries(fr).map(([id,title]) => ({id,title}))
const isRequirement = computed(() => !!fr[id.value])
const related = computed(() => acs.filter(a => a.fr.includes(id.value)))
const relevant = computed(() => new Set((isRequirement.value ? related.value : [condition.value])
  .filter(a => a && !a.excluded).map(a => a.id)))
const kind = computed(() => isRequirement.value ? 'fr' : 'ac')
function filterRows(type: 'fr' | 'ac') {
  const term = queries.value[type].toLocaleLowerCase().trim()
  return type === 'fr'
    ? requirements.filter(r => [r.id, r.title, ...acs.filter(c => c.fr.includes(r.id)).flatMap(c => [c.id,c.title])].join(' ').toLocaleLowerCase().includes(term))
    : acs.filter(c => [c.id, c.title, ...c.fr, ...c.fr.map(x => fr[x])].join(' ').toLocaleLowerCase().includes(term))
}
const matches = computed(() => filterRows(kind.value))
const query = computed({
  get: () => queries.value[kind.value],
  set(text: string) {
    queries.value[kind.value] = text
    trail.value = []
    const first = matches.value[0]
    if (first) id.value = first.id
    catalog.value?.scrollTo(0,0)
    page.value?.scrollTo(0,0)
  },
})
const linked = computed(() => !props.available ? [] : props.tasks.filter(t =>
  t.ids.some(k => relevant.value.has(k)) && (!t.bot || t.bot.scope==='本版明确')))
function frame() {
  return { id: id.value, queries: { ...queries.value }, tab: tab.value,
    top: page.value?.scrollTop ?? 0, list: catalog.value?.scrollTop ?? 0 }
}
type Frame = ReturnType<typeof frame>
const trail = ref<Array<Frame & { via: string }>>([])
const parent = computed(() => trail.value.at(-1)?.id)
function goTo(target: string, follow = false, read = true) {
  if (follow) trail.value.push({ ...frame(), via: target })
  else trail.value = []
  const type = fr[target] ? 'fr' : 'ac'
  if (!filterRows(type).some(row => row.id === target)) queries.value[type] = ''
  id.value = target
  if (read) {
    directory.value = false
    if (narrow.value || follow) void nextTick(() => page.value?.querySelector('h2')?.focus({ preventScroll:true }))
  }
}
function changeKind(type: 'fr' | 'ac') {
  if (type === kind.value) return
  const target = type === 'fr' ? condition.value.fr[0] : related.value[0]?.id
  const next = queries.value[type] ? filterRows(type)[0]?.id : undefined
  const row = next || target
  if (row) goTo(row, false, false)
}
function move(index: number) {
  const target = matches.value[index]
  if (!target) return
  goTo(target.id, false, false)
  void nextTick(() => catalog.value?.querySelector<HTMLButtonElement>('[data-reader-clause][aria-pressed=true]')?.focus())
}
function restoreFrame(saved: Frame) {
  id.value = saved.id
  queries.value = { ...saved.queries }
  tab.value = saved.tab
  directory.value = false
}
function back() {
  const saved = trail.value.pop()
  if (!saved) return
  restoreFrame(saved)
  void nextTick(() => {
    catalog.value?.scrollTo(0, saved.list)
    page.value?.scrollTo(0, saved.top)
    page.value?.querySelector<HTMLButtonElement>(`[data-related="${saved.via}"]`)?.focus({preventScroll:true})
  })
}
function openDirectory() {
  directory.value=true
  void nextTick(() => {
    const active = catalog.value?.querySelector<HTMLElement>('[data-reader-clause][aria-pressed=true]')
    ;(active ?? catalog.value?.querySelector('input'))?.focus({ preventScroll:true })
  })
}
function resetIndex() {
  trail.value = []
  directory.value = false
  queries.value = { fr: '', ac: '' }
  tab.value = '需求与验收'
}
function position() {
  return { ...frame(), trail: [...trail.value] }
}
let returning: (ReturnType<typeof position> & { trigger: string }) | undefined
function restore(saved: ReturnType<typeof position>, trigger: string) {
  returning = { ...saved, trigger }
  trail.value = [...saved.trail]
  restoreFrame(saved)
  open.value = true
}
function focusReader(event: Event) {
  const saved = returning
  event.preventDefault()
  if (!saved) {
    revealCurrent()
    void nextTick(() => page.value?.querySelector('h2')?.focus({ preventScroll:true }))
    return
  }
  returning = undefined
  void nextTick(() => {
    catalog.value?.scrollTo(0, saved.list)
    page.value?.scrollTo(0, saved.top)
    page.value?.querySelector<HTMLButtonElement>(`[data-link="${saved.trigger}"]`)?.focus({preventScroll:true})
  })
}
defineExpose({ position, restore, resetIndex })
function revealCurrent() {
  void nextTick(() => catalog.value?.querySelector<HTMLElement>('[data-reader-clause][aria-pressed=true]')?.scrollIntoView({ block:'nearest' }))
}
watch([id, catalog, query, open, narrow, directory], revealCurrent, { flush:'post' })
watch(open, visible=>{ if (!visible) directory.value=false })
const evidence=computed(()=>observations[id.value])
</script>

<template>
  <Sheet v-model:open="open">
    <SheetContent class="p4-reader" @open-auto-focus="focusReader">
      <SheetTitle><FileText/> 移动端 MVP</SheetTitle>
      <SheetDescription>本版 {{digest}}　·　按现有规格摘录查工作与原型记录</SheetDescription>
      <div class="p4-tabs">
        <Button v-for="t in ['规格','Playbook','需求与验收']" :key="t" variant="ghost" :aria-pressed="tab===t" @click="tab=t">{{t}}</Button>
      </div>
      <div class="p4-reader-grid">
        <div v-show="!narrow || directory" ref="catalog" class="p4-catalog">
          <div class="p4-clause-picker">
            <div class="acb-modes" role="group" aria-label="条款类型">
              <button type="button" data-slot="clause-type" :aria-pressed="isRequirement" @click="changeKind('fr')">需求 {{requirements.length}}</button>
              <button type="button" data-slot="clause-type" :aria-pressed="!isRequirement" @click="changeKind('ac')">验收 {{acs.length}}</button>
            </div>
            <label><Search/><Input v-model="query" type="search" aria-label="查条款" placeholder="搜需求、验收或编号"/></label>
          </div>
          <Button v-for="(row,i) in matches" :key="row.id" variant="ghost" data-reader-clause :aria-pressed="id===row.id"
            @click="goTo(row.id)" @keydown.up.prevent="move(i-1)" @keydown.down.prevent="move(i+1)">
            <small>{{row.id}}</small>{{row.title}}
          </Button>
          <p v-if="!matches.length" role="status">没有匹配的条款。<Button variant="ghost" @click="query=''">清除搜索</Button></p>
        </div>
        <section v-if="!matches.length" v-show="!narrow || !directory">
          <Button v-if="narrow" variant="outline" @click="openDirectory"><ArrowLeft/>条款目录</Button>
          <p>更换关键词后可查阅匹配条款。</p>
        </section>
        <section v-else v-show="!narrow || !directory" ref="page" :key="id+tab">
          <div class="p4-tabs p4-back" v-if="narrow || parent">
            <Button v-if="narrow" variant="outline" @click="openDirectory"><ArrowLeft/>条款目录</Button>
            <Button v-if="parent" variant="outline" @click="back"><ArrowLeft/>返回 {{parent}}</Button>
          </div>
          <h2 tabindex="-1">{{id}}　{{isRequirement ? fr[id] : condition.title}}</h2>
          <template v-if="isRequirement">
            <template v-if="tab==='需求与验收'">
              <h3>本版工作与依据</h3>
              <p v-if="!available">当前无权查阅工作。</p>
              <template v-else>
                <p>在办 {{ linked.filter(t=>phase(t)!==4).length }} 项 · 已结束 {{ linked.filter(t=>phase(t)===4).length }} 项</p>
                <div class="p4-link-list">
                  <Button v-for="t in linked" :key="t.id" variant="ghost" :data-link="'work-'+t.id" @click="$emit('task',t.id)">
                    <span>#{{t.id}} {{t.title}}</span><small>{{phases[phase(t)]}}</small><ChevronRight/>
                  </Button>
                </div>
                <Button :data-link="id" @click="$emit('board',id)"><Columns3/>按此需求查看任务</Button>
              </template>
            </template>
            <h3>{{tab==='Playbook'?'原型查证':'验收条件'}} · {{related.length}} 条</h3>
            <div class="p4-link-list">
              <Button v-for="c in related" :key="c.id" variant="ghost" :data-related="c.id" @click="goTo(c.id,true)">
                <span>{{ c.id }}　{{ c.title }}</span>
                <small v-if="tab==='Playbook'">{{observations[c.id]?'有原型记录':'暂无原型记录'}}</small>
                <small v-else-if="c.excluded">本期移出</small>
                <small v-else-if="c.fr.length>1">共享</small><ChevronRight/>
              </Button>
            </div>
          </template>
          <template v-else>
          <div class="p4-requirements">
            <div v-for="k of condition.fr" :key="k" class="p4-related">
              <Button variant="ghost" :data-related="k" @click="goTo(k,true)">
                <span>{{k}}　{{fr[k]}}</span><ChevronRight/>
              </Button>
              <Button v-if="available" variant="ghost" :aria-label="'查看 '+k+' 的任务'" :data-link="k" @click="$emit('board',k)">
                <Columns3/>查任务
              </Button>
            </div>
          </div>
          <template v-if="tab==='规格'">
            <h3>主稿摘录 · 第 {{condition.line}} 行</h3>
            <p v-if="notes[id]">{{notes[id]}}</p>
            <template v-if="excerpts[id]">
              <b>操作与前提</b><p>{{excerpts[id][0]}}</p><b>预期结果</b><p>{{excerpts[id][1]}}</p>
            </template>
            <p v-else>本样例只收录此条的标题与关联关系，完整条件须回到主稿查阅。</p>
          </template>
          <template v-else-if="tab==='Playbook'">
            <h3>原型查证</h3>
            <template v-if="evidence">
              <b>{{evidence.summary}} · 交互说明第 {{evidence.line}} 行</b>
              <p>修正前　{{evidence.before}}</p><p>修正后　{{evidence.after}}</p><p>限制　{{evidence.limit}}</p>
            </template>
            <p v-else>此条暂无可查的原型记录。</p>
            <a href="../../2026-12-19-spec-playbook/dist/index.html" target="_blank" rel="noopener">打开完整 Playbook 专项示例 ↗</a>
          </template>
          <template v-else>
            <h3>本版工作与依据</h3>
            <p v-if="condition.excluded">此条件已移出本期。</p>
            <p v-else-if="!available">当前无权查阅工作。</p>
            <template v-else>
              <p>在办 {{linked.filter(t=>phase(t)!==4).length}} 项 · 已结束 {{linked.filter(t=>phase(t)===4).length}} 项</p>
              <p>{{evidence?'有原型观察，适用范围见 Playbook。':'暂无原型观察。'}}实测和验收意见以原任务记录为准。</p>
              <div class="p4-link-list">
                <Button v-for="t of linked" :key="t.id" variant="ghost" :data-link="'work-'+t.id" @click="$emit('task',t.id)">
                  <span>#{{t.id}} {{t.title}}</span><small :class="'s'+phase(t)">{{phases[phase(t)]}}</small><ChevronRight/>
                </Button>
                <p v-if="!linked.length">本版还没有关联工作。</p>
              </div>
              <div class="p4-tabs">
                <Button variant="outline" :data-link="'clause-'+id" @click="$emit('clause',id)">查看验收与安排工作</Button>
                <Button :data-link="id" @click="$emit('board',id)"><Columns3/>按此条查看任务</Button>
              </div>
            </template>
          </template>
          </template>
        </section>
      </div>
    </SheetContent>
  </Sheet>
</template>

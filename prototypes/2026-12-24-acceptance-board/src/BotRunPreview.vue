<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, ClipboardList, Clock3 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/sheet'
import { owners, status } from './model'
import { lead } from './team'
import { chatId, type Run } from './trail'
import type { Pilot } from './pilot'
import RunPlayback from './RunPlayback.vue'
import CollaborationPair from '../../../ui/src/components/workflow/CollaborationPair.vue'

const props = defineProps<{ caller?:string; current?: Run; attempts: Run[]; nearby: Run[]; pilot: Pilot; result: string }>()
defineEmits<{ close: []; select: [ref:string]; work: [id:number]; record: [run:Run]; chat: [run:Run] }>()
const engineer = computed(() => props.pilot.member === 'engineer')
const currentStatus = computed(() => {
  const run = props.current
  if (!run) return ''
  if (run.who !== run.task.owner) return '已交接'
  if (props.attempts.length && props.attempts.at(-1)?.ref !== run.ref) return '历史尝试'
  return status(run.task)
})
const cleared = computed(() => props.current && props.pilot.trail.cleared.includes(chatId(props.current.task.id, props.current.who)))
</script>
<template>
  <Sheet :open="!!current" @update:open="!$event && $emit('close')">
    <SheetContent v-if="current" side="right" class="bot-run-detail p4-run-detail w-full gap-0 sm:max-w-[1120px]">
      <SheetHeader class="run-header">
        <SheetTitle>{{caller?'协作详情':'本轮详情'}}</SheetTitle>
        <SheetDescription>{{ current.who }} · {{ currentStatus }}</SheetDescription>
      </SheetHeader>
      <div class="run-columns">
        <section class="run-context">
          <div class="identity">
            <img :src="owners[current.who] || owners['审查 Bot']" width="36" height="36" alt="" />
            <div><strong>{{ current.who }}</strong><small>{{caller?'多 Bot 协作':current.task.bot?.kind}}</small></div>
          </div>
          <template v-if="caller">
            <h3>协作关系</h3>
            <CollaborationPair :caller="caller" :callee="current.who" />
          </template>
          <dl>
            <dt>工程</dt><dd>{{ current.task.bot?.project || '未关联工程' }}</dd>
            <dt>负责人</dt><dd>{{ lead(current.task) }}</dd>
            <template v-if="engineer && current.skill"><dt>技能</dt><dd>{{ current.skill }}</dd></template>
          </dl>
          <template v-if="attempts.length > 1 && !cleared">
            <h3>本项执行记录</h3>
            <button v-for="run in attempts" :key="run.ref" class="other-run" type="button"
              :aria-pressed="current.ref === run.ref" @click="$emit('select', run.ref)">
              <span>{{ run.ref }}</span>{{ run.title }}
            </button>
          </template>
          <template v-if="nearby.length">
            <h3>同一助手的其他记录</h3>
            <button v-for="other in nearby" :key="other.ref" class="other-run" @click="$emit('select',other.ref)">
              <span>{{ status(other.task) }}</span>{{ engineer ? other.title : other.task.title }}
            </button>
          </template>
        </section>
        <section class="run-main">
          <small class="status">{{currentStatus}}</small>
          <h2>{{ engineer ? current.title : current.task.title }}</h2>
          <RunPlayback :key="current.ref" :p="pilot" :items="[current.task]" :run="current" />
          <p>{{ result }}</p>
          <div class="record-actions">
            <Button v-if="engineer && !cleared" @click="$emit('chat',current)">原会话<ArrowUpRight/></Button>
            <Button variant="outline" @click="$emit('record',current)">工作记录<ArrowUpRight/></Button>
          </div>
          <div class="origin">
            <h3><ClipboardList/>原任务<span v-if="engineer"> · {{current.ref}}</span></h3>
            <strong>#{{current.task.id}} {{current.task.title}}</strong>
            <p>{{ current.task.blocked || current.task.next }}</p>
            <p v-if="current.task.ids.length">{{ current.task.bot?.scope }} · {{current.task.ids.join('、')}}</p>
            <Button variant="outline" @click="$emit('work',current.task.id)">打开原任务<ArrowUpRight/></Button>
          </div>
        </section>
        <section class="run-activity">
          <h3><Clock3/>本轮动态</h3>
          <p v-if="!engineer">仅显示获准共享的进展。</p>
          <p v-else-if="cleared">原会话已清空，保留的追踪见工作记录。</p>
          <ol v-else>
            <li v-for="(line,index) in current.detail.slice().reverse()" :key="index">{{line}}</li>
          </ol>
        </section>
      </div>
    </SheetContent>
  </Sheet>
</template>
<style scoped src="../../../ui/src/components/workflow/run-detail.css"></style>
<style scoped>
.p4-run-detail .identity img { object-fit:contain; }
.p4-run-detail .run-columns button { height:auto;min-height:32px; }
.p4-run-detail .run-columns .other-run { border:none;border-radius:0;border-top:1px solid var(--line);background:none; }
.record-actions { display:flex;flex-wrap:wrap;gap:6px; }
</style>

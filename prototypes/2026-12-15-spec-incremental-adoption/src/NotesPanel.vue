<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { ref, watch } from 'vue'
import { Clock3, FilePenLine, Layers, LockKeyhole, Milestone } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogHeader, DialogFooter } from '@/components/ui/dialog'
import { tagExample, type Model } from './useScenario'
const { model, mode } = defineProps<{ model:Model; mode:'draft'|'history' }>()
const { s, readonly, canEdit, hasDraft, conflicted, storageProblem, navigate, act, scene, notice, locate } = model
const router=useRouter(),route=useRoute()
function showStages(){void router.push({path:'/specs/patient',query:{return:route.query.return,tab:'lifecycle',round:s.value.started?'1':undefined,stage:'规格',focus:'stage-title'}})}
const discard = ref(false)
const entry = ref<InstanceType<typeof Button>>()
const note = ref(s.value.draft)
function addExample() {
  if (!canEdit()) return
  note.value = s.value.draft
  s.value.tagDraft = true
  locate('tag-line')
}
watch(scene,()=>{note.value=s.value.draft})
function update(value:string | number) {
  if(!canEdit()) return
  note.value=String(value)
  if(note.value.trim()) {s.value.draft=note.value; notice.value=''}
}
function restoreFocus(){ if(hasDraft.value) entry.value?.$el?.focus(); else document.getElementById('idea')?.focus() }
function remove() { if (!canEdit()) return; act({type:'discard'}); note.value=''; discard.value=false }
</script>
<template>
  <div v-if="mode==='draft' && !readonly" class="columns">
    <article class="panel">
      <div class="panel-title"><span class="symbol violet"><FilePenLine/></span><h2>个人草稿</h2><span class="push"></span><small>仅当前浏览器</small></div>
      <div class="task">
        <Label for="idea">还在讨论的想法</Label>
        <Textarea id="idea" :readonly="conflicted" :model-value="note" @update:model-value="update" rows="6" placeholder="写下下一次要讨论的变化，请只填写示例内容。"/>
        <div v-if="s.tagDraft" class="entry soft" id="tag-line" tabindex="-1">
          <div class="fill"><h3>待采用的标签示例</h3><p>{{ tagExample }}</p></div>
          <Button v-if="!conflicted" variant="outline" @click="s.tagDraft=false;locate('idea')">移除示例</Button>
        </div>
        <p>{{ conflicted?'此处为旧内容，刷新前只可复制。':storageProblem?'仅在当前页面保留，刷新可能丢失。':note.trim()?'修改在本机自动保留，切换场景后可继续。':s.draft?'空白不覆盖原文。移除请点放弃草稿。' :s.tagDraft?'示例已保留。':'暂无草稿，可直接开始记录。' }}</p>
        <div class="line pad-top">
          <Button v-if="hasDraft && !conflicted" ref="entry" variant="outline" @click="discard=true">放弃草稿</Button>
          <Button @click="navigate('scope')">返回本轮范围</Button>
        </div>
      </div>
    </article>
    <aside class="panel"><div class="panel-title"><span class="symbol"><LockKeyhole/></span><h2>采用范围保持不变</h2></div>
      <div class="task"><h3>{{ s.version?'当前采用 V'+s.version:'尚未采用' }}</h3>
        <p>这里的内容不进入主文或验收清单，也不会产生待办。只有明确要纳入的变化才进入本轮。</p>
        <p>原型不解析自由输入。{{ s.started && !s.closed && !s.tag?'可追加独立示例，试试只采纳示例。':'在“增量变更”场景可演练明确采用。' }}</p>
      </div>
      <div v-if="s.started && !s.closed && !s.tag && !conflicted" class="task">
        <h3>演练一次增量采用</h3><p>{{ tagExample }}</p>
        <Button v-if="!s.tagDraft" class="pad-top" variant="outline" @click="addExample">追加标签示例</Button>
        <Button v-else class="pad-top" :disabled="s.unknown" @click="act({type:'tag'})">本轮只纳入标签示例</Button>
        <p v-if="s.unknown">先到 Bot 工程任务核对标签依赖。</p>
      </div>
    </aside>
    <Dialog v-model:open="discard"><DialogContent @close-auto-focus.prevent="restoreFocus">
      <DialogHeader><DialogTitle>放弃这份草稿？</DialogTitle><DialogDescription>将清除当前场景的草稿，已采用范围和验收结果保持不变。</DialogDescription></DialogHeader>
      <DialogFooter><Button variant="outline" @click="discard=false">取消</Button><Button :disabled="conflicted" @click="remove">确定放弃</Button></DialogFooter>
    </DialogContent></Dialog>
  </div>
  <div v-else-if="mode==='history'" class="columns">
    <article class="panel">
      <div class="panel-title"><span class="symbol"><Clock3/></span><h2 id="history-title" tabindex="-1">采用与验收记录</h2><span class="push"></span><small>最近在前</small></div>
      <div v-for="([version,message],i) in s.log" :key="i" class="entry"><Milestone class="quiet"/><b>{{ version }}</b><span class="fill">{{ message }}</span></div>
    </article>
    <aside class="panel"><div class="panel-title"><span class="symbol violet"><Layers/></span><h2>生命周期</h2></div>
      <div class="task"><p>正式决定和验收结果按采用版本留存。阶段说明和依据在生命周期内查看。</p>
      <Button class="pad-top" variant="outline" @click="showStages">查看八阶段依据</Button></div>
    </aside>
  </div>
</template>

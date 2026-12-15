<script setup lang="ts">
import { ref, nextTick } from 'vue'
import { ArrowRight, CircleCheck, CircleDashed, CircleX, Flag, ListChecks, MousePointerClick } from '@lucide/vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogHeader, DialogDescription, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import type { Model } from './useScenario'
const { model } = defineProps<{ model: Model }>()
const { s, objective, experiences, effectiveReviews, count, total, signed, machine, readonly, conflicted, returned, act, navigate, locate } = model
const opened = ref(false)
const idx = ref(0)
const reason = ref('')
const invalid = ref(false)
const head = ref<HTMLElement>()
function focusHeading(){ nextTick(()=>head.value?.focus()) }
function reject(){
  if(conflicted.value) return
  if(!reason.value.trim()) { invalid.value=true; document.getElementById('reason')?.focus(); return }
  act({type:'return',index:idx.value,text:reason.value})
  opened.value=false
}
</script>
<template>
  <div class="columns">
    <div v-if="!s.started" class="panel entry preview"><ListChecks/><div class="fill">
      <h3>{{ s.version ? '已采用的验收范围' : '首次采用前预览' }}</h3>
      <p>本轮尚未开始，以下 8 项实测与 2 项体验仅供核对。列表与编辑原型已看过，导出不在此次范围。</p>
    </div><Button variant="outline" @click="navigate('scope','page-heading')">查看范围</Button></div>
    <div class="stack">
      <article class="panel">
        <div class="panel-title"><span class="symbol violet"><MousePointerClick/></span><h2 id="checks-title" ref="head" tabindex="-1">体验签收</h2><Badge class="purple">{{ s.started ? signed+" / 2" : "2 项" }}</Badge></div>
        <div v-for="(name,i) of experiences" :key="name" :id="'review-'+i" tabindex="-1" class="task">
          <div class="line"><small>AC-{{ i+11 }}</small><h3 class="fill">{{ name }}</h3>
            <Badge :class="effectiveReviews[i]==='已签收'?'green':effectiveReviews[i]==='已退回'?'red':'amber'">{{ s.started ? effectiveReviews[i] : "约定签收" }}</Badge></div>
          <p>{{ i ? '选择标签筛选，进入患者详情，返回后核对所选条件和原页。' : s.tag?'在长表单中更换标签，核对滚动位置和所选值。再清空标签，焦点应留在标签框。未填直接提交，提示必填且不保存。':'在长表单中更换标签，核对滚动位置和所选值。' }}</p>
          <p v-if="s.started" class="muted">第 1 轮 · AC-{{i+11}} · 约定验收人 {{i?'产品负责人':'业务负责人'}}</p>
          <p v-if="s.reasons[i]" class="reason">退回记录 · {{ s.reasons[i] }}</p>
          <p v-if="i===0 && s.unknown">标签依赖待核对。<Button variant="link" @click="navigate('delivery','tag-dependencies')">核对依赖</Button></p>
          <p v-if="i===0 && s.missing.includes(7) && effectiveReviews[i]==='已退回'">先补齐 AC-08，再按原退回步骤复验。</p>
          <div v-if="!(i===0 && s.unknown) && s.started && model.maySign(i) && !conflicted && !s.closed && $route.query.round==='1'" class="line pad-top">
            <template v-if="['待签收','待复签'].includes(effectiveReviews[i])">
              <Button @click="act({type:'sign',index:i}); focusHeading()">签收 AC-{{ i+11 }}</Button>
              <Button variant="outline" @click="idx=i;reason='';invalid=false;opened=true">退回 AC-{{ i+11 }}</Button>
            </template>
            <Button v-if="!readonly && effectiveReviews[i]==='已退回'" variant="outline" :disabled="i===0 && s.missing.includes(7)" @click="act({type:'fix',index:i});focusHeading()">模拟修复并按原步骤复验</Button>
          </div>
        </div>
      </article>
      <article class="panel">
        <div class="panel-title"><span class="symbol"><ListChecks/></span><h2 id="objective-title" tabindex="-1">客观实测</h2><Badge class="blue">{{ s.started ? machine+" / "+objective.length : objective.length+" 项" }}</Badge>
          <span class="push"></span>
          <Button v-if="!readonly && !conflicted && s.closed && !s.lost" variant="outline" @click="act({type:'invalid'});locate('objective-title')">模拟 AC-01 证据失效</Button>
          <Button v-if="!readonly && !conflicted && s.missing.length" :disabled="s.unknown && s.missing.every(i=>i===7)" @click="act({type:s.closed?'restore':'prove'});locate('objective-title')">{{ s.closed?'模拟补核原候选凭证':'模拟补齐当前实测' }}</Button>
        </div>
        <div v-for="(item,i) of objective" :key="item" :id="'AC-'+String(i+1).padStart(2,'0')" tabindex="-1" class="check-row">
          <CircleDashed v-if="!s.started || s.missing.includes(i) || (i===7 && s.unknown)" class="waiting"/><CircleCheck v-else class="okay"/>
          <small>AC-{{ String(i+1).padStart(2,'0') }}</small><span class="fill">{{ item }}</span>
          <small>{{ !s.started?'待开轮':i===7 && s.unknown?'待核对':s.missing.includes(i)?s.lost?'待复核':'待实测':'已通过' }}</small>
        </div>
      </article>
    </div>
    <aside v-if="s.started" class="panel sticky">
      <div class="panel-title"><span class="symbol mint"><Flag/></span><h2 id="goal-title" tabindex="-1">交付终点</h2><span class="push"></span><b>{{ count }} / {{ total }}</b></div>
      <div class="task">
        <h3>{{ s.closed?'已完成 · 保留结案记录':'本轮达标后自动结案' }}</h3>
        <p>{{ s.target?'已核实约定的测试环境。':'等待指定测试环境的验证结果。' }}</p>
        <p v-if="s.lost" class="reason">AC-01 凭证失效，不能计入当前通过数。可在实测区补核。</p>
        <p v-if="s.risk">导出权限待决定。当前环境证据只适用于现行范围，决定前不会结案。</p>
        <Button v-if="s.risk" variant="link" @click="navigate('content','export-choice')">查看待决定事项</Button>
        <p v-if="s.unknown">标签依赖待核对。</p>
        <p v-if="returned"><CircleX class="inline-icon"/>有退回项，修复后仍须复签。</p>
        <p v-if="s.missing.length && !s.closed">仍有 {{ s.missing.length }} 项实测待补齐。</p>
        <p v-if="signed<2">尚有 {{ 2-signed }} 项体验未计入通过。</p>
        <Button v-if="!readonly && !conflicted && !s.target" class="pad-top" :disabled="s.unknown || !!s.missing.length || returned" @click="act({type:'target'});locate('goal-title')">模拟环境验证通过</Button>
        <Button variant="outline" class="pad-top" @click="navigate('scope')">返回本轮范围<ArrowRight/></Button>
      </div>
    </aside>
    <Dialog v-model:open="opened"><DialogContent @close-auto-focus.prevent="focusHeading">
      <DialogHeader><DialogTitle>退回 AC-{{ idx+11 }}</DialogTitle><DialogDescription>{{ experiences[idx] }}。退回后需按原操作补验，由验收人复签。</DialogDescription></DialogHeader>
      <Label for="reason">实际未达到的结果</Label><Textarea id="reason" v-model="reason" :aria-invalid="invalid" :aria-describedby="invalid?'error':undefined" @input="invalid=false"/>
      <p v-if="conflicted" role="alert">另一窗口已修改本场景，请先复制退回原因，再关闭并刷新。</p>
      <p v-if="invalid" id="error" role="alert" class="reason">请填写可复验的具体原因。</p>
      <DialogFooter><Button variant="outline" @click="opened=false">取消</Button><Button :disabled="conflicted" @click="reject">确认退回</Button></DialogFooter>
    </DialogContent></Dialog>
  </div>
</template>

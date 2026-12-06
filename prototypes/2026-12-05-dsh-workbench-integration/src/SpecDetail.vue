<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowUpRight, FileText } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import FeltIcon from '../../2026-12-02-spec-issue-lifecycle/src/FeltIcon.vue'
import { sample, type DemoState } from './demo'
const props = defineProps<{ state: DemoState }>()
const emit = defineEmits<{ session: [] }>()
const tabs = ['规格','待确认事项','生命周期','关联资源','研发关联','变更历史','设置'] as const
const tab = ref<string>('规格')
const progress = computed(() => ({
  none: '尚未开始本轮办理', draft:'已准备原生会话草稿', pending:'提交结果待核对', complete:'本轮回执已核对',
})[props.state.phase])
const receiptText = computed(() => props.state.mode === 'edit' ? '已核对 1 处文件写入' : '只读核对完成，0 处文件写入')
</script>
<template>
  <section class="panel summary">
    <strong>{{ progress }}</strong><p>{{ sample.name }} · {{ sample.version }}</p>
    <dl class="summary-facts"><div><dt>阻塞</dt><dd>{{ !state.checked ? '检出不一致' : state.phase === 'pending' ? '原轮结果未知' : '暂无已核实阻塞' }}</dd></div>
      <div><dt>下一步</dt><dd>{{ state.phase === 'complete' ? '复读本轮工程结果' : state.phase === 'pending' ? '核对原轮回执' : '核对工程范围与本轮授权' }}</dd></div>
      <div><dt>目标工程</dt><dd>{{ sample.project }}</dd></div></dl>
  </section>
  <Tabs v-model="tab" activation-mode="manual" class="detail-tabs">
    <TabsList aria-label="Spec 详情"><TabsTrigger v-for="item in tabs" :key="item" :value="item">{{ item }}</TabsTrigger></TabsList>
    <TabsContent value="规格">
      <div class="section-head"><h2><FeltIcon kind="spec" :size="32" />规格正文</h2><span class="subtle">{{ sample.spec }} · {{ sample.version }}</span></div>
      <article class="panel document"><h2>导出范围</h2><p>交付负责人可以将列表中已勾选的记录导出为一份清单。下载的内容沿用当前顺序，供发布前核对。</p>
        <h3>本轮验收</h3><ul><li><code>AC-01</code> 只导出已勾选的记录。</li><li><code>AC-02</code> 清单保留选中记录的排列顺序。</li></ul></article>
    </TabsContent>
    <TabsContent value="待确认事项"><section class="panel document"><h2>待确认事项</h2><p>本示例采用版本 {{ sample.version }}，当前没有待答复的问题。</p></section></TabsContent>
    <TabsContent value="生命周期"><section class="panel document"><h2>本轮目标</h2><p>依据采用的 Spec 核对交付清单导出说明。</p><p>{{ progress }}</p></section></TabsContent>
    <TabsContent value="关联资源"><section class="panel document"><h2><FileText />关联资源</h2><p>本轮核对的说明文件</p><code>{{ sample.target }}</code></section></TabsContent>
    <TabsContent value="研发关联"><section class="panel document"><h2>研发关联</h2><p>{{ sample.folder }} · {{ sample.branch }}</p><p>示例工程尚未关联远程工单或合并请求。</p></section></TabsContent>
    <TabsContent value="变更历史"><section class="panel document"><h2>变更历史</h2><p>本次采用版本 {{ sample.version }}。</p><p v-if="state.phase === 'complete'">{{ sample.receipt }} · {{ receiptText }}</p></section></TabsContent>
    <TabsContent value="设置"><section class="panel document"><h2>当前绑定</h2><p>{{ sample.home }} / {{ sample.project }}</p><code>{{ sample.folder }}</code></section></TabsContent>
  </Tabs>
  <section v-if="state.phase === 'pending' || state.phase === 'complete'" class="panel result-box" aria-live="polite">
    <div><h2>本轮结果</h2><p>{{ state.phase === 'pending' ? '提交结果待核对' : receiptText }}</p><code v-if="state.phase === 'complete'">{{ sample.receipt }} · {{ sample.spec }} / {{ sample.version }}</code></div>
    <Button variant="outline" @click="emit('session')">查看原轮记录<ArrowUpRight /></Button>
  </section>
</template>

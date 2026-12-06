<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, FileClock, History } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { sample, type DemoState, type Screen } from './demo'

const props = defineProps<{ state: DemoState }>()
const emit = defineEmits<{ navigate: [page: Screen] }>()
const attention = ref('需要复查')
const attentionGroups = ['待你决定','待补充','需要复查','待回写','可确认']
const progress = ref('进行中')
const progressGroups = ['待确认与核实','需要解除阻塞','进行中','来源异常']
const progressGroup = computed(() => props.state.phase === 'pending' ? '需要解除阻塞' : '进行中')
const nextAction = computed(() => ({
  none: '从采用的 Spec 核对导出说明', draft: '继续编辑未发送草稿',
  pending: '核对原轮回执', complete: '复读本轮工程结果',
})[props.state.phase])
</script>
<template>
  <div class="home-grid">
    <div class="home-sections">
      <section>
        <div class="section-head"><h2>需要你处理</h2><Button variant="link" @click="emit('navigate','specs')">查看规格列表 <ArrowRight /></Button></div>
        <Tabs v-model="attention" activation-mode="manual" class="panel grouped">
          <TabsList aria-label="内容待办"><TabsTrigger v-for="group in attentionGroups" :key="group" :value="group">{{ group }}<span class="count">{{ group === '需要复查' ? 1 : 0 }}</span></TabsTrigger></TabsList>
          <TabsContent v-for="group in attentionGroups" :key="group" :value="group">
            <Table v-if="group === '需要复查'" scrollable scroll-label="待复查事项">
              <TableHeader><TableRow><TableHead>Spec / 工程</TableHead><TableHead>待处理事项</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
              <TableBody><TableRow><TableCell><strong>{{ sample.name }}</strong><small>{{ sample.project }}</small></TableCell><TableCell>核对原作业的中断结果</TableCell><TableCell><Button variant="link" @click="emit('navigate','recovery')">核对恢复 <ArrowRight /></Button></TableCell></TableRow></TableBody>
            </Table><p v-else class="empty">当前没有{{ group }}的事项</p>
          </TabsContent>
        </Tabs>
      </section>
      <section>
        <div class="section-head"><h2>执行与待处理</h2></div>
        <div class="panel"><Table scrollable scroll-label="执行与待处理">
          <TableHeader><TableRow><TableHead>执行</TableHead><TableHead>状态</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
          <TableBody>
            <TableRow v-if="state.phase !== 'none'"><TableCell><strong>核对交付清单</strong><small>DSH · {{ sample.project }}</small></TableCell><TableCell>{{ nextAction }}</TableCell><TableCell><Button variant="link" @click="emit('navigate','session')">返回原会话 <ArrowRight /></Button></TableCell></TableRow>
            <TableRow><TableCell><strong>原工作台作业 J-031</strong><small>{{ sample.home }} · 数据恢复</small></TableCell><TableCell><span class="status-chip warn">需要恢复</span></TableCell><TableCell><Button variant="link" @click="emit('navigate','recovery')">查看恢复入口 <ArrowRight /></Button></TableCell></TableRow>
          </TableBody>
        </Table></div>
      </section>
      <section>
        <div class="section-head"><h2>Spec 推进</h2><Button variant="link" @click="emit('navigate','specs')">全部 Spec <ArrowRight /></Button></div>
        <Tabs v-model="progress" activation-mode="manual" class="panel grouped">
          <TabsList aria-label="Spec 推进范围"><TabsTrigger v-for="group in progressGroups" :key="group" :value="group">{{ group }}<span class="count">{{ group === progressGroup ? 1 : 0 }}</span></TabsTrigger></TabsList>
          <TabsContent v-for="group in progressGroups" :key="group" :value="group">
            <Table v-if="group === progressGroup" scrollable scroll-label="Spec 推进列表"><TableHeader><TableRow><TableHead>Spec / 工程</TableHead><TableHead>采用版本</TableHead><TableHead>下一步</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
              <TableBody><TableRow><TableCell><strong>{{ sample.name }}</strong><small>{{ sample.project }}</small></TableCell><TableCell>{{ sample.version }}</TableCell><TableCell>{{ nextAction }}</TableCell><TableCell><Button variant="link" @click="emit('navigate','spec')">打开 Spec <ArrowRight /></Button></TableCell></TableRow></TableBody>
            </Table><p v-else class="empty">当前没有{{ group }}的 Spec</p>
          </TabsContent>
        </Tabs>
      </section>
    </div>
    <aside class="recent" aria-label="最近记录">
      <section class="panel"><h2><FileClock />最近更新的规格</h2><Button variant="link" @click="emit('navigate','spec')">{{ sample.name }}</Button><small>{{ sample.project }} · {{ sample.version }}</small></section>
      <section class="panel"><h2><History />最近操作</h2><strong>{{ state.phase === 'none' ? '读取规格正文' : nextAction }}</strong><small>{{ sample.spec }} · {{ sample.home }}</small></section>
    </aside>
  </div>
</template>

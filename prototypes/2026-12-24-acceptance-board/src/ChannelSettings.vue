<script setup lang="ts">
import { owners } from './model'
import { Layers3, Users, Settings2, UserRoundPlus, ChevronRight, ShieldCheck } from '@lucide/vue'
import { ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import Choice from './Choice.vue'
import type { Pilot } from './pilot'
const props = defineProps<{ p: Pilot; projects: { name: string; id: string; icon: string }[] }>()
const emit = defineEmits<{ save: [share: boolean, enabled: boolean, ops: string]; close: [] }>()
const ops = ref(props.p.defaultOps)
const share = ref(props.p.shared),
  enabled = ref(props.p.enabled)
</script>
<template>
  <section class="d21 config22">
    <div class="d21-title"><h2>SCRM 研发群</h2></div>
    <h3>
      <Layers3 />频道工程 <small>{{ projects.length }}</small>
    </h3>
    <div class="project-list22">
      <span v-for="item in projects" :key="item.id"
        ><img :src="item.icon" alt="" /><span
          >{{ item.name }}<small>{{ item.id }}</small></span
        ></span
      >
    </div>
    <h3><Users />默认执行者</h3>
    <div class="roles22">
      <template
        v-for="(bot, role) in { 移动端实现: '移动端 Bot', 独立审查: p.defaultReviewer, 组合验证: '测试 Bot' }"
        :key="role"
      >
        <small>{{ role }}</small><span v-if="bot"
          ><img :src="owners[bot] || owners['审查 Bot']" alt="" />{{ bot }}</span
        ><span v-else class="vacant-role"><UserRoundPlus />待配置 · 见 #52</span></template
      >
      <small>工程维护</small
      ><span
        ><img :src="owners[ops]" alt="" /><Choice
          label="默认维护助手"
          v-model="ops"
          :options="{ '工程 Bot': '工程 Bot', '运维 Bot': '运维 Bot', '前端 Bot': '前端 Bot' }"
        />
      </span>
    </div>
    <small>仅影响新交办的维护工作，已有任务和权限不变。</small>
    <h3><Settings2 />团队看板</h3>
    <div class="setupbox">
      <Label><Checkbox v-model="share" aria-label="自动同步任务" />自动同步符合条件的任务</Label>
      <small>共享摘要、层级、状态和引用。个人计划、私聊和完整原会话保持私有。</small>
      <small v-if="!share" class="treeblocked">关闭后产品侧无法查看或答复，研发端保留原任务。</small>
      <Label><Checkbox v-model="enabled" aria-label="允许频道委派" />允许本频道向已授权成员派发</Label>
      <small>关闭后暂停 #32 新接续、#52 派发和联调。保存不会启动 Bot。</small>
    </div>
    <details class="d21-more">
      <summary><ShieldCheck />查看与答复<ChevronRight /></summary>
      <div class="factlist">
        <small>林舟 · 研发</small><span>查看原会话，配置和派发</span><small>苏晴 · 产品</small
        ><span>查看摘要、答复、确认业务分支</span><small>顾言 · 测试</small
        ><span>查看摘要、答复指定请求</span>
      </div>
    </details>
    <div class="linebuttons">
      <Button variant="outline" @click="emit('close')">取消</Button
      ><Button @click="emit('save', share, enabled, ops)">保存频道设置</Button>
    </div>
  </section>
</template>

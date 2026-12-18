<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import {
  Workflow,
  ChevronDown,
  CheckCircle2,
  Search,
  FileText,
  CircleAlert,
  Quote,
  LoaderCircle,
  Fingerprint,
  Clock3,
} from '@lucide/vue'
import { Button as B } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import BotAvatar from '@/views/Bots/components/BotAvatar.vue'
import { roster } from './catalog'
import { who, room, busy, notify, focusDraft, people } from './model'
const feed = ref<HTMLElement>()
const original = room.value.original ?? room.value.who
const pendingText = room.value.pending?.text
const inputs = [
  '订单列表翻到第 200 页时明显变慢，帮我找出瓶颈，先给出依据。',
  '切换订单状态后，列表还在第 200 页。帮我查一下筛选与分页的联动。',
  '为订单列表的深分页场景准备回归用例，覆盖空页与排序。',
  '梳理一下订单查询的时间范围和状态筛选规则。',
]
const conclusions = [
  '第 200 页的慢查询耗时主要集中在分页取数。',
  '筛选条件更新了，分页组件仍保留上一次的页码。',
  '需要对照首尾页，检查同一批数据能否完整翻阅。',
  '当前查询同时使用下单时间和订单状态过滤。',
]
const reasons = [
  '每页展示 50 条记录。数据库需要先跳过前 9,950 条，再返回本页的 50 条。筛选条件相同时，计数查询的耗时变化很小。',
  '我在订单列表复现了这个过程。筛选后只有 16 条记录，请求仍然带着 page=200，所以页面显示为空。',
  '我会固定同一批订单，按创建时间和订单号排序，记录分页边界两侧的订单，核对重复和漏项。',
  '我会对照需求中的自然日定义，检查起止边界、同一时刻的订单和已取消订单的展示范围。',
]
const next = ['核对排序字段与现有索引', '追踪页码重置时机', '核对边界样本', '核对时间边界']
const tools = ['OrderQueryMapper.xml', 'OrderList.vue', 'pagination.spec.ts', '订单查询说明.md']
const open = ref(false)
function scroll() {
  nextTick(() => {
    if (feed.value) feed.value.scrollTop = feed.value.scrollHeight
  })
}
watch(
  () => [room.value.log.length, room.value.state],
  () => {
    const el = feed.value
    if (!el || el.scrollHeight - el.scrollTop - el.clientHeight < 40) scroll()
  },
  { immediate: true },
)
watch(
  () => [room.value.entries.length, room.value.expanded],
  () => {
    const el = feed.value
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 40) scroll()
  },
)
function answer(ok: boolean) {
  room.value.state = 'running'
  room.value.locked = !ok
  notify(ok ? '原卡已批准' : '原卡已拒绝', ok ? '仅允许原任务执行这一次写入。' : '本轮继续只读分析。')
}
function check() {
  const r = room.value
  if (!r.pending) return
  notify('已核对 · 本轮已接收', r.pending.text, 'out')
  r.pending = null
}
</script>
<template>
  <div class="bot-conversation-shell">
    <div
      v-scroll-edges
      class="bot-conversation scroll-fade-y feed"
      ref="feed"
      :aria-label="room.channel ? '频道消息' : '助手消息'"
    >
      <div class="bot-messages">
        <article class="bot-round">
          <div class="bot-user">
            <div class="min-w-0">
              <p>{{ inputs[original] }}</p>
            </div>
          </div>
          <section class="bot-round-assistant">
            <header class="bot-round-heading">
              <div class="bot-round-meta">
                <span class="bot-avatar-live"
                  ><BotAvatar :avatar="roster[original].avatar" :size="24"
                /></span>
                <strong>{{ people[original].name }}</strong>
                <span class="muted">{{ people[original].host }} · 只读</span>
                <span class="muted" data-bot-round-result>已完成</span>
              </div>
            </header>
            <div class="source-markdown typeset sample-reply">
              <p>{{ conclusions[original] }}</p>
              <p>{{ reasons[original] }}</p>
              <p v-if="!original">
                同一组筛选条件下，第 1 页耗时 <strong>42 ms</strong>，第 200 页耗时
                <strong>1,240 ms</strong>。建议先检查 <code>created_at</code> 和
                <code>order_id</code> 的联合索引。
              </p>
            </div>
            <div class="bot-round-footer">
              <Collapsible v-model:open="open">
                <div class="bot-round-actions">
                  <CollapsibleTrigger as-child
                    ><B size="sm" variant="ghost" class="bot-round-action-btn"
                      ><Workflow />查看追踪</B
                    ></CollapsibleTrigger
                  >
                  <B
                    size="sm"
                    variant="ghost"
                    class="bot-round-action-btn"
                    aria-label="引用"
                    @click="
                      () => {
                        room.draft.quote = conclusions[original]
                        focusDraft()
                      }
                    "
                    ><Quote />引用结论</B
                  >
                  <CollapsibleTrigger as-child
                    ><B size="sm" variant="ghost" class="bot-round-action-btn"
                      ><ChevronDown :class="{ flip: open }" />展开依据与差异</B
                    ></CollapsibleTrigger
                  >
                </div>
                <CollapsibleContent class="steps"
                  ><p><FileText />已读取 {{ tools[original] }}</p>
                  <p><Search />已检索订单列表分页记录</p></CollapsibleContent
                >
              </Collapsible>
            </div>
          </section>
        </article>
        <article v-if="!room.started" class="bot-round">
          <div class="bot-user">
            <div class="min-w-0">
              <p>继续{{ next[original] }}，先给出检查结果。</p>
            </div>
          </div>
          <section class="bot-round-assistant">
            <header class="bot-round-heading">
              <div class="bot-round-meta">
                <span class="bot-avatar-live"
                  ><BotAvatar :avatar="roster[original].avatar" :size="24"
                /></span>
                <strong>{{ people[original].name }}</strong>
                <span class="muted">{{ people[original].host }}</span>
                <span class="muted" data-bot-round-result>{{
                  room.pending ? '待核对' : room.state === 'waiting' ? '待审批' : busy ? '运行中' : '已结束'
                }}</span>
              </div>
            </header>
          </section>
        </article>
        <template v-for="(row, i) in room.log" :key="i">
          <div v-if="row.kind === 'out'" class="bot-user">
            <div class="min-w-0">
              <small class="muted">{{ row.label }}</small>
              <p class="bubble"><img v-if="row.pic" :src="row.pic" alt="已发图片" />{{ row.text }}</p>
            </div>
          </div>
          <div v-else class="notice" :class="{ caution: row.kind === 'bad' }">
            <CircleAlert v-if="row.kind === 'bad'" /><CheckCircle2 v-else />
            <div>
              <b>{{ row.label }}</b> {{ row.text }}
            </div>
          </div>
        </template>
        <div v-if="room.pending" class="attention">
          <b><Clock3 />送达待核对</b>
          <p>{{ pendingText }}</p>
          <p>原请求可能已送达。核对前不会重发或转入队列。</p>
          <B variant="outline" @click="check">核对原请求</B>
        </div>
        <div v-else-if="room.state === 'waiting'" class="attention">
          <b><Fingerprint />需要你批准</b>
          <p>
            {{ who.name }} 申请写入 <code>{{ room.approvalFile }}</code>，仅此一次。
          </p>
          <div class="rail">
            <B class="primary" @click="answer(true)">允许本次</B
            ><B variant="outline" @click="answer(false)">拒绝写入</B>
          </div>
        </div>
        <div v-else-if="busy" class="processing">
          <LoaderCircle />{{ room.started ? who.name + ' 正在处理新消息' : '正在' + next[original]
          }}<span class="motion">…</span>
        </div>
      </div>
    </div>
  </div>
</template>

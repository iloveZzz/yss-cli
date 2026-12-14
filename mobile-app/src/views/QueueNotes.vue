<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { str, type Row } from '@/stores/mobile-data'
import Control from '@/ui/Control.vue'
const hub = useMobileHubStore(),
  c = hub.cockpit
const editing = ref<Row>(),
  text = ref(''),
  notice = ref('')
const locked = computed(
  () => !hub.available(c.hostId) || hub.inFlight.has('queue:' + c.hostId + ':' + c.conversationId),
)
const recipient = ref('')
const groups = computed(() => [
  ...new Set(c.queuedNotes.filter((n) => n.status === 'readyToSend').map((n) => str(n.assistantId))),
])
const ready = computed(() =>
  c.queuedNotes.filter(
    (n) => n.status === 'readyToSend' && str(n.assistantId) === (recipient.value || groups.value[0]),
  ),
)
const selected = ref(false)
watch(
  () => ready.value.map((n) => str(n.id) + ':' + n.revision).join(),
  () => {
    selected.value = false
  },
)
function edit(n: Row) {
  editing.value = { ...n }
  text.value = str(n.content)
  notice.value = ''
}
async function change(action: 'edit' | 'withdraw' | 'send', notes: Row[]) {
  if (locked.value) return
  notice.value = await hub.changeQueue(action, notes, text.value)
  if (!notice.value) {
    editing.value = undefined
    selected.value = false
  }
}
</script>
<template>
  <section class="stack" v-if="c.queuedNotes.length || notice">
    <strong>待发送 · 每位助手最多 5 条</strong>
    <label v-if="groups.length > 1"
      >接收助手<select v-model="recipient">
        <option value="">选择接收助手</option>
        <option v-for="g in groups" :key="g" :value="g">{{ g.slice(-8) }}</option>
      </select></label
    >
    <div v-for="n in c.queuedNotes" :key="str(n.id)" class="queued">
      <small v-if="n.assistantId">接收助手 · {{ str(n.assistantId).slice(-8) }}</small>
      <template v-if="editing?.id === n.id">
        <label class="field">修改排队内容<textarea rows="3" v-model="text" /></label>
        <div class="row">
          <Control variant="ghost" @click="editing = undefined">取消</Control>
          <Control
            :disabled="locked || !text.trim() || text.trim().length > 2000"
            @click="change('edit', [editing!])"
            >保存修改</Control
          >
        </div>
      </template>
      <template v-else>
        <p>{{ n.content }}</p>
        <div class="row">
          <small class="grow">{{
            n.status === 'readyToSend' ? '等待确认' : n.status === 'queued' ? '下轮排队' : '未消费，已保留'
          }}</small>
          <Control
            v-if="n.status === 'queued' || n.status === 'readyToSend'"
            variant="ghost"
            :disabled="locked || !!editing"
            @click="edit(n)"
            >编辑</Control
          >
          <Control variant="ghost" :disabled="locked || !!editing" @click="change('withdraw', [n])"
            >撤回</Control
          >
        </div>
      </template>
    </div>
    <template v-if="!c.activeJobId && ready.length">
      <small
        v-if="!c.conversation?.runtime && (!ready[0]?.expectedRuntime || (groups.length > 1 && !recipient))"
        >频道需在工作台核对接手成员及模型。</small
      >
      <template v-else>
        <label class="check"
          ><input type="checkbox" v-model="selected" />已核对全部 {{ ready.length }} 条待确认内容</label
        >
        <Control :disabled="!selected || locked || !!editing" @click="change('send', ready)"
          >仅发送以上待确认内容 · 只读</Control
        >
      </template>
    </template>
    <p v-if="notice" role="alert">{{ notice }}</p>
  </section>
</template>
<style scoped>
.queued {
  border-radius: 16px;
  background: var(--subtle);
  padding: 10px 14px;
}
.queued p {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>

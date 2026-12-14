<script setup lang="ts">
import { computed, ref } from 'vue'
import { Bookmark, Quote } from '@lucide/vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { str, type Row } from '@/stores/mobile-data'
import Control from '@/ui/Control.vue'
const props = defineProps<{ job: string; version: string; options: Row[] }>()
const hub = useMobileHubStore(),
  id = hub.cockpit.hostId
const choice = ref(''),
  note = ref(''),
  working = ref(false)
const option = computed(() => props.options.find((o) => o.position === choice.value))
async function act(mode: 'local' | 'sync' | 'quote') {
  if (!option.value || working.value) return
  working.value = true
  const target = hub.selection(props.job, props.version, choice.value)
  try {
    if (mode === 'quote') await hub.quoteEvidence(target)
    else {
      await hub.keepEvidence(target, str(option.value.text), note.value, mode === 'sync')
      choice.value = ''
      note.value = ''
    }
  } finally {
    working.value = false
  }
}
</script>
<template>
  <details class="evidence-actions">
    <summary>选择证据 · 引用或回电脑核对</summary>
    <div class="stack">
      <select v-model="choice" aria-label="成果证据" :disabled="working">
        <option value="">选择本版证据</option>
        <option v-for="o in options" :key="str(o.position)" :value="o.position">
          {{ o.label }} · {{ str(o.text).slice(0, 38) }}
        </option>
      </select>
      <template v-if="option">
        <small
          >{{ hub.hostDisplayLabel(id) }} · {{ hub.cockpit.conversation?.title }} · 原轮 {{ job.slice(-8) }} ·
          {{ version }}</small
        >
        <p>{{ option.text }}</p>
        <Control
          variant="outline"
          :disabled="working || !hub.available(id) || !!hub.cockpit.conversation?.archived"
          @click="act('quote')"
          ><Quote />引用到原话题草稿</Control
        >
        <label
          >个人备注<textarea
            v-model="note"
            :disabled="working"
            rows="3"
            maxlength="1200"
            placeholder="回电脑要核对什么？"
          />
        </label>
        <small>仅此手机和原 Mac 可见。不会发给助手。</small>
        <Control v-if="hub.available(id)" :disabled="working" @click="act('sync')"
          ><Bookmark />确认同步到原 Mac</Control
        >
        <Control variant="outline" :disabled="working" @click="act('local')">仅存本机</Control>
      </template>
    </div>
  </details>
</template>
<style scoped>
.evidence-actions {
  min-width: 0;
  overflow-wrap: anywhere;
}
select,
textarea {
  display: block;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  padding: 9px;
  border: 1px solid var(--hair);
  border-radius: 10px;
  font-size: 1rem;
}
summary {
  color: var(--accent);
  padding: 10px 0;
}
</style>

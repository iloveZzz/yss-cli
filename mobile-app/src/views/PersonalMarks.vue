<script setup lang="ts">
import { useMobileHubStore } from '@/stores/mobile-hub'
import { str, receiptTime } from '@/stores/mobile-data'
import Control from '@/ui/Control.vue'
import { computed } from 'vue'
const hub = useMobileHubStore()
const groups = computed(() =>
  hub.filteredHosts
    .map((h) => {
      const id = h.profile.hostId,
        local = hub.localMarks(id)
      return { id, local, marks: h.marks?.filter((m) => !local.some((l) => l.id === m.id)) || [] }
    })
    .filter((g) => g.marks.length || g.local.length),
)
</script>
<template>
  <section v-if="groups.length" class="stack">
    <h3>待回电脑 <small>个人续办</small></h3>
    <div v-for="g in groups" :key="g.id" class="box stack">
      <strong>{{ hub.hostDisplayLabel(g.id) }}</strong>
      <details v-for="m in g.local" :key="str(m.id)">
        <summary>本机稿 · {{ m.title }} · {{ str(m.jobId).slice(-8) }}</summary>
        <p>原版 {{ m.version }} · {{ m.preview }}</p>
        <p>{{ m.note }}</p>
        <div class="row">
          <Control
            :disabled="!hub.available(g.id) || hub.inFlight.has('mark:' + m.id)"
            @click="hub.syncMark(g.id, m)"
            >确认同步</Control
          >
          <Control
            variant="ghost"
            :disabled="hub.inFlight.has('mark:' + m.id)"
            @click="hub.editMark(g.id, m, true)"
            >删除本机稿</Control
          >
        </div>
      </details>
      <details v-for="m in g.marks" :key="str(m.id)">
        <summary>
          {{ m.checkedAt ? '个人已核对' : m.openedAt ? 'Mac 已打开' : '待核对' }} · 原轮
          {{ str(m.jobId).slice(-8) }}
        </summary>
        <p>原版 {{ m.version }} · {{ m.note || '无备注' }}</p>
        <small>{{ receiptTime(m.checkedAt || m.openedAt || m.createdAt) }} · 业务处理请查看原轮</small>
        <Control
          variant="outline"
          :disabled="!hub.available(g.id)"
          @click="hub.openFollow(g.id, { ...m, status: 'completed' })"
          >查看原轮</Control
        >
      </details>
    </div>
  </section>
</template>
<style scoped>
details {
  overflow-wrap: anywhere;
}
summary {
  padding: 6px 0;
}
p {
  white-space: pre-wrap;
  padding-block: 6px;
}
</style>

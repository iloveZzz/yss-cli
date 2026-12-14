<script setup lang="ts">
import { computed, ref } from 'vue'
import { useMobileHubStore } from '@/stores/mobile-hub'
import { str, row, rows, type Row } from '@/stores/mobile-data'
import Control from '@/ui/Control.vue'
const props = defineProps<{ features: Row }>()
const hub = useMobileHubStore(),
  c = hub.cockpit
const model = ref(''),
  permission = ref(''),
  busy = ref(false)
const choices = computed(() => rows(props.features.models))
const current = computed(() => str(c.conversation?.permission))
const changed = computed(() => !!(permission.value || model.value))
async function save() {
  if (busy.value || !changed.value) return
  busy.value = true
  try {
    const m = choices.value.find((x) => x.provider + '/' + String(x.id) === model.value)
    if (model.value && !m) return
    if (await hub.updateSettings(permission.value || current.value, m)) {
      model.value = ''
      permission.value = ''
    }
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <details
    v-if="c.conversation && !c.activeJobId && !c.conversation.archived && features.id"
    class="box settings"
  >
    <summary>
      会话设置
      <span class="grow model-name">{{ features.host }} / {{ row(features.model).id || '默认模型' }}</span>
    </summary>
    <div class="stack">
      <label v-if="features.canSwitch" class="field"
        >运行模型<select v-model="model">
          <option value="">保持当前模型</option>
          <option
            v-for="m in choices"
            :key="str(m.id) + str(m.provider)"
            :value="str(m.provider) + '/' + str(m.id)"
          >
            {{ m.displayName || m.id }} · {{ m.provider }}
          </option>
        </select>
      </label>
      <p v-else>{{ features.switchReason }}</p>
      <label class="field"
        >权限<select v-model="permission">
          <option value="">保持当前权限</option>
          <option v-if="current === 'fullAccess' && features.permission !== 'readOnly'" value="requestEdit">
            降为先询问
          </option>
          <option v-if="current !== 'readOnly'" value="readOnly">降为只读</option>
        </select></label
      >
      <small>保存将清除原会话单次写入许可，不启动新任务。</small>
      <Control variant="outline" :disabled="!changed || busy" @click="save">保存设置</Control>
    </div>
  </details>
</template>

<style scoped>
.model-name {
  color: var(--muted);
  font-size: 0.875rem;
  font-weight: 450;
  text-align: right;
}
.settings:not([open]) .model-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.settings[open] > summary {
  flex-wrap: wrap;
  row-gap: 2px;
}
.settings[open] .model-name {
  order: 1;
  flex-basis: 100%;
  text-align: left;
}
</style>

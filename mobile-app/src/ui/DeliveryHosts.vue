<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight, FolderGit2 } from '@lucide/vue'
import Device from './Device.vue'
import Tile from './Tile.vue'
export interface ChoiceHost {
  id: string
  name: string
  fingerprint: string
  server: boolean
  alternate?: boolean
  reason: string
}
const props = defineProps<{ hosts: ChoiceHost[]; guide?: boolean }>()
defineEmits<{ choose: [id: string] }>()
const sets = computed(() => [props.hosts.filter((h) => !h.reason), props.hosts.filter((h) => !!h.reason)])
</script>
<template>
  <section v-if="guide" class="box stack engineering new-guide">
    <h3>暂无交付记录</h3>
    <ol class="delivery-path" aria-label="发起交付的步骤">
      <li><Tile kind="spec" />选规格</li>
      <li><ArrowRight /><Tile kind="acceptance" />选验收项</li>
      <li><ArrowRight /><Tile kind="delivery" />核对交付</li>
    </ol>
  </section>
  <template v-for="(list, i) in sets" :key="i">
    <section v-if="list.length" class="host-choice">
      <div class="section row">
        <h3>{{ i ? '暂不可用' : '可用主机' }}</h3>
        <small v-if="!i">每次交付需单独核验</small>
      </div>
      <div class="group-list">
        <div v-for="h in list" :key="h.id" class="choice">
          <div class="row">
            <Device :server="h.server" :alternate="h.alternate" />
            <div class="grow">
              <strong
                >{{ h.name }} <span>{{ h.fingerprint }}</span></strong
              >
              <small v-if="h.reason">{{ h.reason }}</small>
              <small v-else
                ><span class="connected"><i class="dot" /> 在线</span> · macOS ARM64 · 已获 L3</small
              >
            </div>
          </div>
          <button
            v-if="!h.reason"
            type="button"
            data-slot="button"
            :aria-label="'在 ' + h.name + ' ' + h.fingerprint + ' 新建交付'"
            @click="$emit('choose', h.id)"
          >
            <FolderGit2 />在 {{ h.fingerprint }} 新建交付
          </button>
        </div>
      </div>
    </section>
  </template>
</template>
<style scoped>
.new-guide.engineering {
  padding: 18px 18px 14px;
  gap: 12px;
}
.new-guide h3,
.host-choice .section h3 {
  font-size: 17px;
}
.new-guide .delivery-path {
  padding: 0 0 4px;
}
.new-guide li {
  gap: 6px;
}
.new-guide .tile {
  width: 48px;
  height: 48px;
}
.choice {
  padding: 12px 16px;
}
.choice + .choice {
  border-top: 1px solid var(--hair);
}
.choice .row {
  gap: 13px;
}
.choice strong {
  font-size: 16px;
}
.choice strong span {
  color: var(--muted);
  font-size: 14px;
}
.choice small {
  margin-top: 4px;
}
.choice .device-art {
  width: 52px;
  flex: none;
  height: auto;
}
.choice .indigo {
  filter: hue-rotate(54deg);
}
.choice button {
  width: 100%;
  margin-top: 12px;
}
.connected {
  color: var(--success);
}
</style>

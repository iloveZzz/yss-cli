<script setup lang="ts">
import { computed } from 'vue'
import { Button as B } from '@/components/ui/button'
import {
  DropdownMenu as Menu,
  DropdownMenuTrigger as Trigger,
  DropdownMenuContent as Popup,
  DropdownMenuItem as Option,
} from '@/components/ui/dropdown-menu'
import {
  Ellipsis,
  Monitor,
  SlidersHorizontal,
  ContactRound,
  Layers,
  Send,
  RotateCcw,
  Square,
  LoaderCircle,
} from '@lucide/vue'
import { workspace } from './workspace'
import { people, states, needsMe } from './catalog'
import Face from './Face.vue'
const { s, work, jump, open, reply, sending, stopReply, retryReply, directScope, transferPending } =
  workspace()
const person = computed(() => people[s.person])
const primary = computed(() => {
  if (s.suspended)
    return { state: '服务中断', tone: 'bad', label: '检查服务', icon: Monitor, act: () => open('service') }
  if (sending.value) return { state: '回复中', tone: 'link', label: '停止回复', icon: Square, act: stopReply }
  if (reply.value)
    return { state: '已停止', tone: 'dim', label: '重新回答', icon: RotateCcw, act: retryReply }
  if (transferPending.value)
    return { state: '待转交', tone: 'wait', label: '预览转交', icon: Send, act: () => open('handoff') }
  const linked = work.value
  if (linked)
    return {
      state: '频道 · ' + states[linked.status],
      tone:
        linked.status === 'done'
          ? 'good'
          : needsMe(linked)
            ? 'wait'
            : linked.status === 'run'
              ? 'link'
              : 'dim',
      label: '查看进度',
      icon: Layers,
      act: () => jump(linked),
    }
  return {
    state: '已就绪',
    tone: 'good',
    label: '运行设置',
    icon: SlidersHorizontal,
    act: () => open('runtime'),
  }
})
</script>
<template>
  <header class="matter-channel-bar direct-bar" aria-label="单聊操作栏">
    <B
      class="direct-name"
      variant="ghost"
      size="sm"
      :title="person.name"
      :aria-label="person.name + '的信息'"
      @click="open('assistant')"
    >
      <Face :person="s.person" :size="22" />
      <span class="truncate font-semibold">{{ person.name }}</span>
    </B>
    <span class="direct-scope" :title="directScope">{{ directScope }}</span>
    <span class="flex-1" />
    <span role="status" class="direct-status" :data-tone="primary.tone">
      <LoaderCircle v-if="sending && !s.suspended" :size="13" class="spin" aria-hidden="true" />
      <i v-else aria-hidden="true" />{{ primary.state }}
    </span>
    <B class="direct-action" variant="ghost" size="sm" @click="primary.act()">
      <component :is="primary.icon" />{{ primary.label }}
    </B>
    <Menu>
      <Trigger as-child
        ><B size="sm" variant="ghost" id="direct-more" aria-label="更多单聊操作" title="更多单聊操作"
          ><Ellipsis /></B
      ></Trigger>
      <Popup align="end">
        <Option @select="open('assistant')"><ContactRound />助手信息</Option>
        <Option v-if="s.suspended || reply || transferPending || work" @select="open('runtime')"
          ><SlidersHorizontal />运行设置</Option
        >
        <Option v-if="!s.suspended" @select="open('service')"><Monitor />本机执行状态</Option>
        <Option v-if="s.suspended && work" @select="jump(work)"><Layers />查看原事项</Option>
      </Popup>
    </Menu>
  </header>
</template>
<style scoped>
.direct-bar .direct-name {
  flex: 0 1 auto;
  min-width: 0;
  justify-content: flex-start;
}
.direct-name :deep(.bot-avatar) {
  flex: none;
}
.direct-scope {
  font-size: 12px;
  color: var(--ap-dim);
}
.direct-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  margin-inline: 6px 9px;
  color: var(--ap-dim);
}
.direct-status i {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}
.direct-status[data-tone='good'] {
  color: var(--ap-good);
}
.direct-status[data-tone='link'] {
  color: var(--ap-link);
}
.direct-status[data-tone='wait'] {
  color: var(--ap-wait);
}
.direct-status[data-tone='bad'] {
  color: var(--ap-bad);
}
@media (prefers-reduced-motion: no-preference) {
  .spin {
    animation: turning 1.3s linear infinite;
  }
}
@keyframes turning {
  to {
    transform: rotate(1turn);
  }
}
@container channel-bar (max-width: 560px) {
  .direct-scope {
    display: none;
  }
  .direct-bar > button {
    padding-inline: 6px;
  }
  .direct-status {
    margin-inline: 3px;
    gap: 4px;
  }
}
@container channel-bar (max-width: 360px) {
  .direct-action :deep(svg) {
    display: none;
  }
  .direct-bar > button {
    padding-inline: 3px;
  }
}
</style>

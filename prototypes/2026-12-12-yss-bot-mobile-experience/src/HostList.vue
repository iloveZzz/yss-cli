<script setup lang="ts">
import {
  ChevronDown,
  WifiOff,
  ShieldCheck,
  Shield,
  Fingerprint,
  Link2,
  LockKeyhole,
  Power,
  Unplug,
  CircleAlert,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import { nextTick } from 'vue'
import { cancelGlide, glide } from '@mobile/motion'
import Device from '@mobile/Device.vue'
import type { Host } from './model'
defineProps<{ hosts: Host[]; canPair: boolean }>()
defineEmits<{ toggle: [host: Host]; remove: [id: string]; pair: []; lock: [] }>()
function reveal(id: string, open: boolean) {
  nextTick(() => {
    const device = document.getElementById('device-' + id)
    const view = device?.closest<HTMLElement>('.content')
    const detail = device?.querySelector<HTMLElement>('.details')
    if (!device || !view || !detail) return
    cancelGlide(view)
    if (!open) return
    const top = device.getBoundingClientRect().top - view.getBoundingClientRect().top
    const space = view.clientHeight - parseFloat(getComputedStyle(view).scrollPaddingBottom)
    const over = top + device.firstElementChild!.clientHeight + detail.scrollHeight - space
    const distance = Math.min(top - 8, Math.max(0, over))
    if (distance) glide(view, view.scrollTop + distance, 290)
  })
}
</script>
<template>
  <section class="hosts-section">
    <div class="section row">
      <h3>
        已配对 <span>{{ hosts.length }}</span>
      </h3>
      <small>{{ hosts.filter((a) => a.online && !a.stalled).length }} 台在线</small>
    </div>
    <div class="stack devices">
      <Collapsible
        v-for="a in hosts"
        :key="a.id"
        v-slot="{ open }"
        :id="'device-' + a.id"
        class="box device"
        @update:open="reveal(a.id, $event)"
      >
        <CollapsibleTrigger as-child>
          <Button
            variant="ghost"
            class="device-trigger"
            :aria-label="a.name + ' · ' + a.id + ' 连接与安全详情'"
            :aria-describedby="'connection-' + a.id + ' access-' + a.id"
          >
            <Device :server="a.id === '7B12'" :alternate="a.id === '3C8E'" />
            <span class="grow">
              <strong>{{ a.name }}</strong>
              <span class="device-meta" :id="'access-' + a.id"
                >{{ a.id }}<i />{{ a.trusted ? '已获 L3' : '普通权限' }}</span
              >
            </span>
            <span class="device-status" :id="'connection-' + a.id">
              <span :class="!a.online ? 'quiet' : a.stalled ? 'attention' : 'connected'">
                <WifiOff v-if="!a.online" /><CircleAlert v-else-if="a.stalled" /><i v-else class="dot" />
                {{ !a.online ? '离线' : a.stalled ? '停滞' : '在线' }}
              </span>
              <small>{{ a.online ? '刚刚同步' : '上次 08:54' }}</small>
            </span>
            <ChevronDown />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent force-mount :inert="!open" :aria-hidden="!open">
          <div class="fold" :data-state="open ? 'open' : 'closed'">
            <div class="fold-clip">
              <div class="details">
                <h4>连接与安全详情</h4>
                <div class="row">
                  <Fingerprint />短指纹 <b>{{ a.id }}</b>
                </div>
                <div class="row">
                  <Link2 />连接方式 <b>{{ a.online ? '加密中继' : '未连接' }}</b>
                </div>
                <div class="row">
                  <component :is="a.trusted ? ShieldCheck : Shield" />本设备
                  <b>{{ a.trusted ? '已获 L3 授信' : '普通权限' }}</b>
                </div>
                <small>提醒仅含主机、分类和数量。请在主机上核对完整指纹、授信和审计记录。</small>
                <div class="row actions">
                  <Button variant="outline" @click="$emit('toggle', a)"
                    ><Power />{{ a.online ? '模拟离线' : '模拟唤醒' }}</Button
                  >
                  <Button variant="ghost" class="risk" @click="$emit('remove', a.id)"
                    ><Unplug />解绑此主机</Button
                  >
                </div>
              </div>
            </div>
          </div></CollapsibleContent
        >
      </Collapsible>
    </div>
  </section>
  <Button v-if="canPair" @click="$emit('pair')">配对主机</Button>
  <section class="safety">
    <h3>应用安全</h3>
    <Button variant="ghost" class="box item" @click="$emit('lock')"><LockKeyhole />锁定应用</Button>
    <small class="footer-note">隐藏内容并关闭所有临时授权。</small>
  </section>
</template>

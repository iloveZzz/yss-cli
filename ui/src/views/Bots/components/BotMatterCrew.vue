<script setup lang="ts">
import { Button } from '@/components/ui/button'
import type { ChannelFlow } from '../schemas/channel-flow'
import BotAvatar from './BotAvatar.vue'
import BotActivityRing from './BotActivityRing.vue'

defineProps<{ flow: ChannelFlow; located?: string }>()
const emit = defineEmits<{ locate: [key: string, launcher: EventTarget | null] }>()
</script>

<template>
  <section class="matter-crew" aria-label="本事项成员">
    <div><strong>本事项成员</strong><span class="ms-2 text-xs text-muted-foreground">点击定位分工</span></div>
    <div class="crew-list">
      <Button v-for="node in flow.nodes" :key="node.index" type="button" variant="ghost"
        :aria-pressed="located === node.locator" :title="node.name + ' · ' + node.label"
        :aria-label="'定位分工 · ' + node.caption + ' · ' + node.label" @click="emit('locate', node.locator, $event.currentTarget)">
        <BotActivityRing :identity="node.step.assistantId" :running="!!node.token" :pending="node.state === 'ask'">
          <BotAvatar :avatar="node.avatar" :identity="node.step.assistantId" :size="28" />
        </BotActivityRing>
        <span class="min-w-0 truncate">{{ node.caption }}<small class="block truncate" :data-state="node.state">{{ node.label }}</small></span>
      </Button>
    </div>
  </section>
</template>

<style scoped>
.matter-crew { container-type: inline-size; margin: 16px 0 6px; border-top: 1px solid var(--border, var(--ap-line,#dce4f0)); padding: 12px 0 0; font-size: 13px; }
.crew-list { display: grid; grid-template-columns: repeat(4,minmax(0,1fr)); gap: 6px; margin-top: 7px; }
.crew-list button { height: 54px; padding: 4px 7px; justify-content: flex-start; gap: 8px; text-align: left; font-size: 12px; }
.crew-list button[aria-pressed=true] { background: var(--pi-chrome-selected); box-shadow: inset 0 0 0 1px #91b7ef; }
.crew-list small { color: var(--muted-foreground); font-size: 11px; }
.crew-list [data-state=ask] { color: light-dark(#97520b,#fac375); }
.crew-list [data-state=active] { color: var(--desk-action,#365fd5); }
.crew-list [data-state=done] { color: light-dark(#0b765a,#76dcc0); }
@container (width < 548px) { .crew-list { grid-template-columns: repeat(2,minmax(0,1fr)); } }
</style>

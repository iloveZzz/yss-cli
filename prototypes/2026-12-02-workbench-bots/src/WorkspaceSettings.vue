<script setup lang="ts">
import { History, Plus, SquarePen } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import BotFeltAvatar from './BotFeltAvatar.vue'
import BotFields from './BotFields.vue'
import ChannelAvatar from './ChannelAvatar.vue'
import ChannelFields from './ChannelFields.vue'
import { objectLabel, type Bot, type BotConfig, type Channel, type ChannelConfig } from './model'

defineProps<{
  bot?: Bot
  channel?: Channel
  bots: Bot[]
  members: Bot[]
  botDraft?: BotConfig
  channelDraft?: ChannelConfig
  error: string
  saved: boolean
  canStartNew: boolean
  viewedHistory: string
}>()
const emit = defineEmits<{
  updateBot: [config: BotConfig]
  updateChannel: [config: ChannelConfig]
  save: []
  newDialogue: []
  history: [id: string]
}>()
</script>

<template>
  <form class="workspace-settings" novalidate @submit.prevent="emit('save')">
    <div v-if="channel" class="settings-identity">
      <ChannelAvatar :members="members" :size="49" />
      <div><strong>{{ channel.name }}</strong><span>{{ members.length }} 位成员</span></div>
    </div>
    <div v-else-if="bot" class="settings-identity">
      <BotFeltAvatar :profile="bot.profile" :size="44" />
      <div><strong>{{ objectLabel(bot, bots) }}</strong><span>{{ bot.title || '助手' }}</span></div>
    </div>
    <ChannelFields v-if="channelDraft" :model-value="channelDraft" :bots="bots" :error="error"
      @update:model-value="emit('updateChannel', $event)" />
    <BotFields v-else-if="botDraft" :model-value="botDraft" :error="error" @update:model-value="emit('updateBot', $event)" />
    <div class="workspace-settings-save">
      <span v-if="saved" class="field-note" role="status">设置已保存</span>
      <Button size="sm" type="submit">保存设置</Button>
    </div>
    <div v-if="channel" class="channel-history">
      <h3><History :size="15" />频道对话</h3>
      <Button type="button" variant="outline" class="new-dialogue-action" :disabled="!canStartNew"
        :aria-describedby="canStartNew ? undefined : 'dialogue-blocked'" @click="emit('newDialogue')"><Plus />开始新对话</Button>
      <p v-if="!canStartNew" id="dialogue-blocked" class="field-note">等待本轮结果明确后可开始新对话。</p>
      <div class="channel-history-list">
        <h4>历史对话</h4>
        <p v-if="channel.conversations.length === 1" class="field-note">暂无历史对话</p>
        <Button v-for="item in channel.conversations.slice(1)" :key="item.id" type="button" variant="ghost"
          class="history-entry" :aria-current="item.id === viewedHistory ? 'true' : undefined" @click="emit('history', item.id)">
          <SquarePen /><span>{{ item.title }}<small>{{ item.rounds.length }} 轮</small></span>
        </Button>
      </div>
    </div>
  </form>
</template>

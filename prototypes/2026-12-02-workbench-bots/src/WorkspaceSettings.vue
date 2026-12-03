<script setup lang="ts">
import { History, Plus, SquarePen } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import AssistantSettings from './AssistantSettings.vue'
import BotFeltAvatar from './BotFeltAvatar.vue'
import BotFields from './BotFields.vue'
import ChannelAvatar from './ChannelAvatar.vue'
import ChannelFields from './ChannelFields.vue'
import { type AssistantChange, type AssistantDraft, type AssistantSection, type AssistantSettings as Settings, type MemoryEntry } from './assistantSettings'
import { objectLabel, type Bot, type BotConfig, type Channel, type ChannelConfig, type Engine, type Project } from './model'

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
  assistantSettings?: Settings
  currentProject?: Project
  currentEngine?: Engine
  unavailableIds?: string[]
  projects: Project[]
  saveAssistant: (change: AssistantChange) => string
}>()
const section = defineModel<AssistantSection | ''>('section', { required: true })
const assistantDraft = defineModel<AssistantDraft>('assistantDraft', { required: true })
const emit = defineEmits<{
  updateBot: [config: BotConfig]
  updateChannel: [config: ChannelConfig]
  save: []
  newDialogue: []
  history: [id: string]
  memorySource: [entry: MemoryEntry]
}>()
</script>

<template>
  <div class="workspace-settings">
    <div v-if="channel" class="settings-identity">
      <ChannelAvatar :members="members" :size="49" />
      <div><strong>{{ channel.name }}</strong><span>{{ members.length }} 位成员</span></div>
    </div>
    <div v-else-if="bot" class="settings-identity">
      <BotFeltAvatar :profile="bot.profile" :size="44" />
      <div><strong>{{ objectLabel(bot, bots) }}</strong><span>{{ bot.title || '助手' }}</span></div>
    </div>
    <form v-if="channelDraft" class="workspace-settings-form channel-settings-form" novalidate @submit.prevent="emit('save')">
      <ChannelFields :model-value="channelDraft" :bots="bots" :error="error" :unavailable-ids="unavailableIds"
        @update:model-value="emit('updateChannel', $event)" />
      <div class="workspace-settings-save">
        <span v-if="saved" class="field-note" role="status">设置已保存</span>
        <Button size="sm" type="submit">保存设置</Button>
      </div>
    </form>
    <AssistantSettings v-else-if="bot && botDraft && assistantSettings" v-model:section="section" v-model:draft="assistantDraft"
      :bot="bot" :settings="assistantSettings" :projects="projects" :current-project="currentProject" :current-engine="currentEngine" :save="saveAssistant"
      @source="emit('memorySource', $event)">
      <form class="workspace-settings-form assistant-basic" novalidate @submit.prevent="emit('save')">
        <BotFields :model-value="botDraft" :error="error" omit-instruction @update:model-value="emit('updateBot', $event)" />
        <div class="workspace-settings-save">
          <span v-if="saved" class="field-note" role="status">设置已保存</span>
          <Button size="sm" type="submit">保存基础设置</Button>
        </div>
      </form>
    </AssistantSettings>
    <p v-else-if="bot?.archived || channel?.archived" class="field-note">已归档，可从会话页恢复。</p>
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
  </div>
</template>

<script setup lang="ts">
import { computed, provide } from 'vue'
import BotAvatarPicker from '@/views/Bots/components/BotAvatarPicker.vue'
import BotChannelAvatar from '@/views/Bots/components/BotChannelAvatar.vue'
import { assistants, owners, members } from './catalog'
import { feltFor, peerFaces } from './felt'
import { online } from './offline'
const props = defineProps<{ agent: number }>()
const assistant = computed(() => assistants[props.agent])
const used = computed(() => assistants.flatMap((a) => (a.settings.avatar ? [a.settings.avatar] : [])))
provide(peerFaces, (key) =>
  assistants
    .filter((a) => a !== assistant.value && feltFor(a.settings.avatar)?.key === key)
    .map((a) => a.settings.name),
)
</script>
<template>
  <div class="assistant-profile">
    <BotAvatarPicker
      v-if="assistant?.settings.avatar"
      v-model="assistant.settings.avatar"
      :occupied="used"
      :disabled="!online"
    />
    <BotChannelAvatar v-else :members="members" :size="38" />
    <div>
      <h3>{{ owners[agent].settings.name }}</h3>
      <p class="muted">{{ owners[agent].settings.title }}</p>
    </div>
  </div>
</template>

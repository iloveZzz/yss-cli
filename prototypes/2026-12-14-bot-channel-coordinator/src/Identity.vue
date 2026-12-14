<script setup lang="ts">
import { avatars } from './scenarios'
defineProps<{ person: string }>()
const images = import.meta.glob('./avatars/*.webp', { import: 'default', eager: true }) as Record<string, string>
</script>
<template>
  <img class="face" alt="" :src="images['./avatars/' + avatars[person] + '.webp']" />
</template>

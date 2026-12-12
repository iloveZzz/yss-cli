<script setup lang="ts">
defineProps<{ compact?: boolean }>()
</script>

<template>
  <span class="bot-workspace-icon" :class="{ 'is-compact': compact }" aria-hidden="true"></span>
</template>

<style scoped>
.bot-workspace-icon {
  display: inline-grid;
  place-items: center;
  flex: none;
  inline-size: 1em;
  block-size: 1em;
  font-size: 35px;
  border-radius: 30%;
  background: linear-gradient(145deg, #fff, #e9f3ff 70%, #d6e8ff);
  box-shadow: inset 0 1px 1px white, inset 0 -2px 4px #7e9dc222, 0 2px 7px #2037631c;
}
.bot-workspace-icon::before {
  content: '';
  width: 80%;
  height: 80%;
  background: url('@/assets/bot/blue.webp') center / contain no-repeat;
  filter: drop-shadow(0 2px 1px #06368723);
}
</style>

<script setup lang="ts">
defineProps<{ icon: number }>()
</script>
<template>
  <span aria-hidden="true" class="art" :style="{'--col': icon % 4, '--row': Math.floor(icon / 4), '--tile': ['#aed9ff','#8ce4d7','#b8cafa','#ffd389','#bcc0ff','#ffa9af','#d5acf9'][icon]}"><i /></span>
</template>

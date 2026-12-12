<script setup lang="ts">
defineProps<{ variant?: 'ghost' | 'outline' | 'destructive' | 'default' }>()
</script>
<template>
  <button type="button" data-slot="button" :data-variant="variant"><slot /></button>
</template>

<script setup lang="ts">
import face from './art/felt/blue.webp'
</script>
<template>
  <span class="logo" aria-hidden="true"><img :src="face" alt="" draggable="false" /></span>
</template>
<style scoped>
.logo {
  display: inline-grid;
  place-items: center;
  flex: none;
  background: linear-gradient(145deg, #fff 2%, #e9f3ff 70%, #d6e8ff);
  box-shadow:
    inset 0 1px 1px #fff,
    inset 0 -2px 4px #7e9dc222,
    0 4px 12px #2037631c;
}
.logo img {
  display: block;
  width: 78%;
  filter: drop-shadow(0 2px 1px #06368718) drop-shadow(0 3px 3px #0636872e);
}
</style>

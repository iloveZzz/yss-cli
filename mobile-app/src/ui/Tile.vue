<script setup lang="ts">
// 同一套工作台毛毡图标。单文件原型离线使用精灵图中的三个图形。
defineProps<{ kind: 'spec' | 'acceptance' | 'delivery' }>()
</script>
<template>
  <span class="tile" :data-kind="kind" aria-hidden="true"></span>
</template>
<style scoped>
.tile {
  display: block;
  background: url('./art/felt/workbench.webp') 33.3333% 0 / 400% 400% no-repeat;
  filter: drop-shadow(0 2px 1px #2e314521);
}
.tile[data-kind='acceptance'] {
  background-position: 66.6667% 0;
}
.tile[data-kind='delivery'] {
  background-position: 100% 66.6667%;
}
</style>

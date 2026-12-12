<script setup lang="ts">
import MergeRequests from '@/views/MergeRequests/index.vue'
import Issues from '@/views/Issues/index.vue'
import { view } from './state'
</script>

<template>
  <div class="repo-native">
    <MergeRequests v-if="view.page === 'merge-requests'" />
    <Issues v-else />
  </div>
</template>

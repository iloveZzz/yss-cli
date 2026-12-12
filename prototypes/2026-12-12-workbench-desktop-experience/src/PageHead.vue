<script setup lang="ts">
import { ArrowLeft } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { view, go, current, activeProject } from './state'
defineProps<{ title?: string; sub?: string; back?: boolean }>()
</script>
<template>
  <header class="heading">
    <div class="titlebox">
      <Button
        v-if="back"
        class="square"
        variant="outline"
        :aria-label="'返回' + current[1]"
        @click="go(view.page, -1, '', ['projects', 'wiki'].includes(view.page) ? -1 : view.scope)"
        ><ArrowLeft
      /></Button>
      <div>
        <h1>{{ title || current[1] }}</h1>
        <p v-if="sub || activeProject" class="meta">{{ sub || activeProject.name }}</p>
      </div>
    </div>
    <div class="tools">
      <Button
        v-if="activeProject && !back && (view.page === 'workbench' || view.page === 'specs')"
        variant="link"
        @click="go(view.page, -1, '', -1)"
        >切回总览</Button
      ><slot />
    </div>
  </header>
</template>

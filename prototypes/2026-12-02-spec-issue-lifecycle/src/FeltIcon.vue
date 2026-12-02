<script setup lang="ts">
import arch from '../../../ui/src/assets/project-icons/arch.png?inline'
import bean from '../../../ui/src/assets/project-icons/bean.png?inline'
import diamond from '../../../ui/src/assets/project-icons/diamond.png?inline'
import envelope from '../../../ui/src/assets/project-icons/envelope.png?inline'
import folder from '../../../ui/src/assets/project-icons/folder.png?inline'

const artwork = {
  workspace: bean,
  spec: folder,
  merge: arch,
  verification: diamond,
  issue: envelope,
}

defineProps<{ kind: keyof typeof artwork; size: number }>()
</script>

<template>
  <img class="pi-felt-avatar" :src="artwork[kind]" :width="size" :height="size" alt="" draggable="false" />
</template>

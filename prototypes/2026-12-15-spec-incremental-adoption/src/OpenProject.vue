<script setup lang="ts">
import { FolderOpen } from '@lucide/vue'
import { Button } from '@/components/ui/button'
</script>
<template><Button variant="ghost" as-child class="open-project"><RouterLink to="/projects/patient"><FolderOpen/>打开</RouterLink></Button></template>

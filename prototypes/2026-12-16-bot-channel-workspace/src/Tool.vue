<script setup lang="ts">
import {Button} from './components/ui/button'
defineProps<{label:string}>()
</script>
<template><Button type="button" variant="ghost" size="icon" class="tool" :title="label" :aria-label="label"><slot/></Button></template>

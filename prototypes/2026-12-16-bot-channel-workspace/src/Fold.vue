<script setup lang="ts">
import {Collapsible,CollapsibleTrigger,CollapsibleContent} from './components/ui/collapsible'
import {ChevronRight} from '@lucide/vue'
defineProps<{title:string;value?:string}>()
</script>
<template><Collapsible class="fold"><CollapsibleTrigger class="row"><slot name="icon"/>{{title}}<small class="push">{{value}}</small><ChevronRight/></CollapsibleTrigger><CollapsibleContent class="foldBody"><slot/></CollapsibleContent></Collapsible></template>

<script setup lang="ts">
import { ChevronDown } from '@lucide/vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Button } from '@/components/ui/button'
defineProps<{ label: string }>()
</script>
<template>
  <Collapsible class="disclosure">
    <CollapsibleTrigger as-child>
      <Button variant="ghost"><span>{{ label }}</span><ChevronDown /></Button>
    </CollapsibleTrigger>
    <CollapsibleContent><slot /></CollapsibleContent>
  </Collapsible>
</template>

<script setup lang="ts">
import { ArrowUpRight, Quote } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { type Round } from './model'

defineProps<{ round: Round; canPrepare: boolean }>()
const emit = defineEmits<{ reference: []; followUp: []; reviewed: [] }>()
</script>

<template>
  <section v-if="round.delivery?.length" class="round-delivery" aria-label="交付核对">
    <h4>交付核对</h4>
    <ul>
      <li v-for="(item, index) in round.delivery" :key="index">
        <div><strong>{{ item.title }}</strong><small v-if="item.evidence">{{ item.evidence }}</small></div>
        <span :data-delivery-state="item.state">{{ item.state }}</span>
      </li>
    </ul>
  </section>
  <div v-if="canPrepare || (round.status === 'interrupted' && !round.reviewed)" class="round-next-actions">
    <Button v-if="canPrepare" variant="ghost" size="sm" type="button" @click="emit('reference')"><Quote />引用结论</Button>
    <Button v-if="canPrepare && (round.status !== 'done' || round.delivery?.some(item => item.state !== '已交付'))"
      variant="outline" size="sm" type="button" @click="emit('followUp')">
      <ArrowUpRight />{{ round.status === 'failed' ? '再次尝试' : '继续处理' }}
    </Button>
    <Button v-if="round.status === 'interrupted' && !round.reviewed" variant="ghost" size="sm" type="button"
      @click="emit('reviewed')">标记已核对</Button>
  </div>
</template>

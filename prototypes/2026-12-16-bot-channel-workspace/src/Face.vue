<script setup lang="ts">
import { users } from './model'
defineProps<{i:number;size?:number}>()
const pics=import.meta.glob('./avatars/*.webp',{eager:true,import:'default'}) as Record<string,string>
</script>
<template><img :src="pics['./avatars/'+users[i].image+'.webp']" alt="" class="face" :style="{width:(size||28)+'px',height:(size||28)+'px'}"></template>

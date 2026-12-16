<script setup lang="ts">
const props=defineProps<{side:'nav'|'settings'}>()
const width=defineModel<number>({required:true})
const [low,high,initial]=props.side==='nav'?[200,420,310]:[280,520,340]
const direction=props.side==='nav'?1:-1
let start=0,origin=0
function set(value:number){width.value=Math.max(low,Math.min(high,Math.round(value)))}
function begin(e:PointerEvent){
  const node=e.currentTarget as HTMLElement
  node.setPointerCapture(e.pointerId)
  start=e.clientX
  origin=width.value
}
function move(e:PointerEvent){
  if((e.currentTarget as HTMLElement).hasPointerCapture(e.pointerId))set(origin+(e.clientX-start)*direction)
}
</script>
<template>
  <div class="splitter" role="separator" tabindex="0" aria-orientation="vertical"
    :aria-label="side==='nav'?'调整话题管理区宽度':'调整助手设置区宽度'" title="拖动调整宽度，双击恢复默认"
    :aria-valuenow="width" :aria-valuemin="low" :aria-valuemax="high"
    @pointerdown.prevent="begin" @pointermove="move" @dblclick="set(initial)"
    @keydown.left.prevent="set(width-direction*10)" @keydown.right.prevent="set(width+direction*10)"
    @keydown.home.prevent="set(low)" @keydown.end.prevent="set(high)"/>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, BookOpenText, ChevronDown, Image, MonitorPlay } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { hrefFor, resources, type ResourceId } from './resources'
import type { Mode } from './content'

const props=defineProps<{ids:ResourceId[];mode:Mode;place:'spec'|'play'|'record'}>()
const emit=defineEmits<{open:[id:ResourceId,key:string]}>()
const groups=computed(()=>[
  {kind:'interaction',name:'交互说明',icon:BookOpenText},
  {kind:'prototype',name:'查看原型',icon:MonitorPlay},
].map(g=>({...g,ids:props.ids.filter(id=>resources[id].kind===g.kind)})).filter(g=>g.ids.length))
const key=(kind:string)=>props.place+'-'+kind
function activate(e:MouseEvent,id:ResourceId){
  if(e.button!==0||e.altKey||e.metaKey||e.ctrlKey||e.shiftKey)return
  e.preventDefault()
  emit('open',id,key(resources[id].kind))
}
</script>

<template>
  <nav v-if="ids.length" class="resource-links" :class="place+'-links'" aria-label="原型与交互说明">
    <template v-for="g of groups" :key="g.kind">
      <Button v-if="g.ids.length===1" as-child variant="link" size="sm">
        <a :href="hrefFor(mode,g.ids[0])" :data-key="key(g.kind)" :data-kind="g.kind" aria-haspopup="dialog"
           :title="resources[g.ids[0]].label" @click="activate($event,g.ids[0])">
          <component :is="g.ids[0]==='still'?Image:g.icon"/>
          <span>{{g.ids[0]==='still'?'查看参考图':g.name}}</span>
          <span class="sr-only"> · {{resources[g.ids[0]].label}}</span>
          <ArrowUpRight class="link-arrow"/>
        </a>
      </Button>
      <DropdownMenu v-else>
        <DropdownMenuTrigger as-child>
          <Button size="sm" variant="link" :data-key="key(g.kind)" :data-kind="g.kind">
            <component :is="g.icon"/>{{g.name}} <span>{{g.ids.length}}</span><ChevronDown/>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent class="resource-menu" :side-offset="6" align="center" :collision-padding="10">
          <DropdownMenuItem v-for="id in g.ids" :key="id" @select="emit('open',id,key(g.kind))">
            <component :is="id==='still'?Image:g.icon"/>
            <span><b>{{resources[id].label}}</b><small>{{resources[id].note}}</small></span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </template>
  </nav>
</template>

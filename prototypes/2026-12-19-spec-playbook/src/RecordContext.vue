<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, BookOpen, Boxes, MonitorPlay } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { picture } from './art'
import ContactSample from './ContactSample.vue'
import type { RecordRow } from './content'

const props=defineProps<{item:RecordRow; available:RecordRow[]}>()
const emit=defineEmits<{inspect:[item:RecordRow]}>()
// Use the explicit citations in the example, restricted to the reader's current scope.
// A matching clause or a similar version label alone does not establish a link.
const counterpart=computed(()=>props.available.find(row=>row.id===props.item.compareWith))
const references=computed(()=>props.available.filter(row=>props.item.related?.includes(row.id)))
</script>

<template>
  <section v-if="counterpart" class="paper-files">
    <div class="section-head"><BookOpen/><h3>{{counterpart.group==='业务决定'?'对应的业务决定':'对应的条款原文'}}</h3></div>
    <Button variant="ghost" class="source-link peer" :data-key="'peer-'+counterpart.id" @click="emit('inspect',counterpart)">
      <span>
        <small>{{counterpart.actor}} · {{counterpart.version}} · {{counterpart.day}}</small>
        <b>{{counterpart.text}}</b>
        <small v-if="counterpart.note">{{counterpart.note}}</small>
      </span>
      <ArrowUpRight/>
    </Button>
  </section>

  <section v-if="item.replay" class="paper-files">
    <div class="section-head"><MonitorPlay/><h3>重放查重示例</h3><span>模拟数据</span></div>
    <ContactSample/>
  </section>

  <section v-if="references.length" class="paper-files">
    <div class="section-head"><Boxes/><h3>对应版本的记录</h3></div>
    <Button v-for="row in references" :key="row.id" variant="ghost" class="source-link version-link" :data-key="'ref-'+row.id" @click="emit('inspect',row)">
      <img :src="picture(row.kind==='代码变更'?'code':row.kind==='发送记录'||row.kind==='取用回执'?'handoff':'deliver')" alt=""/>
      <span><b>{{row.title}}</b><small>{{row.kind}} · {{row.version}} · {{row.day}}</small></span>
      <ArrowUpRight/>
    </Button>
  </section>
</template>

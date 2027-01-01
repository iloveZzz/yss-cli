<script setup lang="ts">
import { computed } from 'vue'
import { ArrowUpRight, ChevronRight, Columns3, FileText, Link2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { clauses, code, edition, requirements, stages } from './sample'
import type { Linked } from './useLinked'

const {app}=defineProps<{app:Linked}>()
const {v,tasks,detail,go,range,target,stage}=app
const label=computed(()=>v.fr?code(v.fr,'FR'):code(v.clause))
</script>
<template>
  <div class="tools flexline">
    <FileText/><b>{{edition}}</b><small>5 项需求 · 8 条验收</small><i class="grow"/>
    <Button variant="outline" data-return="spec-scope" @click="go(v.page==='scope'?'spec':'scope')">{{v.page==='scope'?'规格条款':'需求与验收'}}<ArrowUpRight/></Button>
  </div>
  <div class="evidence">
    <section class="panel tree">
      <h2>需求与验收</h2>
      <div v-for="(r,i) in requirements" :key="r">
        <Button variant="ghost" :aria-pressed="v.fr===i+1" @click="v.fr=i+1"><b>{{code(i+1,'FR')}}　{{r}}</b></Button>
        <Button v-for="c in clauses.filter(e=>e.fr.includes(i+1))" :key="c.id" variant="ghost" :aria-pressed="!v.fr&&v.clause===c.id" @click="v.fr=0;v.clause=c.id">
          <small>{{code(c.id)}}</small>{{c.text}}<Link2 v-if="c.fr.length>1" aria-label="共享验收"/>
        </Button>
      </div>
    </section>
    <article class="panel edition">
      <small>{{label}} · 本版</small>
      <h2>{{v.fr?requirements[v.fr-1]:range[0]?.text}}</h2>
      <div v-if="!v.fr" class="flexline">对应需求
        <Button v-for="fr in range[0]?.fr" :key="fr" variant="outline" @click="v.fr=fr">{{code(fr,'FR')}} {{requirements[fr-1]}}</Button>
      </div>
      <section v-for="c in range" :key="c.id" class="fact">
        <div class="flexline"><b>{{code(c.id)}}</b><span v-if="c.fr.length>1" class="tag tone1">共享 · 两项需求</span></div>
        <dl class="kv">
          <dt>约定</dt><dd>{{c.text}}。</dd>
          <dt>可查观察</dt><dd>{{c.fact}}</dd>
          <dt>本版实测</dt><dd :class="c.id===8?'receipt':'amber'">{{c.id===8?'实测通过 · SCRM 前端 1.8.2 / 服务 1.8.1 · 13:54':c.id===4?'旧版依据不能证明本版，需补验。':'未查到覆盖全部条件的本版实测。'}}</dd>
          <dt>体验意见</dt><dd>暂无可查的本人意见。</dd>
        </dl>
      </section>
      <div class="flexline">
        <h3>关联任务 · {{target.length}}</h3><i class="grow"/>
        <Button data-return="view-scope" @click="tasks(-1,label)"><Columns3/>按此范围看任务</Button>
      </div>
      <Button v-for="t of target" :key="t.id" variant="ghost" class="linework" :data-return="'ref'+t.id" @click="detail(t)">
        <small>#{{t.id}}</small>{{t.title}}<i class="grow"/><small>{{stages[stage(t)]}}</small><ChevronRight/>
      </Button>
    </article>
  </div>
</template>

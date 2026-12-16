<script setup lang="ts">
import {ref,nextTick} from 'vue'
import {ArrowLeft,ArrowUp,PanelLeft,Info,Pin,PinOff} from '@lucide/vue'
import {nav,launch,names,users,pin,inspect} from './model'
import {Button} from './components/ui/button'
import {Textarea} from './components/ui/textarea'
import Tool from './Tool.vue'
import Face from './Face.vue'
const initial=['我来核对各端回执与依赖。','空列表规则已确认。','已定位前端空状态文件。','已定位返回总数的文件。','我会按三个工程逐项核对。']
const stream=ref<HTMLElement>()
async function send(){
 const i=nav.active
 if(!nav.drafts[i].trim())return
 nav.history[i].push(nav.drafts[i]);nav.drafts[i]=''
 await nextTick();if(stream.value)stream.value.scrollTop=stream.value.scrollHeight
}
</script>
<template>
<main>
<header class="bar row"><Tool label="返回五人协作验收" @click="launch(5)"><ArrowLeft/></Tool><Face :i="nav.active" :size="25"/><b class="cut">{{names[nav.active]}}</b>
<Tool class="push" :label="nav.pinned.includes(nav.active)?'取消常用':'加入常用'" @click="pin(nav.active)"><PinOff v-if="nav.pinned.includes(nav.active)"/><Pin v-else/></Tool>
<Tool label="查看成员资料" @click="inspect(nav.active)"><Info/></Tool></header>
<div ref="stream" class="stream"><div class="column">
 <div class="divider"><small>单聊 · 本地演示</small></div>
 <div class="author row"><Face :i="nav.active"/><strong>{{names[nav.active]}}</strong><small>{{users[nav.active].project}}</small></div>
 <article class="response">{{initial[nav.active]}}</article>
 <div class="question" v-for="(msg,i) in nav.history[nav.active]" :key="i">{{msg}}<small>仅在本地演示</small></div>
</div></div>
<footer class="column"><div class="composer">
 <Textarea v-model="nav.drafts[nav.active]" aria-label="单聊草稿" placeholder="输入演示消息…" @keydown.enter.exact="(e:KeyboardEvent)=>{if(!e.isComposing){e.preventDefault();send()}}"/>
 <div class="row"><small>仅发给{{names[nav.active]}} · 本地模拟</small><Tool class="send push" label="发送单聊演示消息" :disabled="!nav.drafts[nav.active].trim()" @click="send"><ArrowUp/></Tool></div>
</div><div class="footnote row"><Button variant="ghost" @click="launch(5)">返回五人协作验收</Button></div></footer>
</main>
</template>

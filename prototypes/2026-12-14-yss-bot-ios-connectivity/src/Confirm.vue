<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Wifi, CircleCheck } from '@lucide/vue'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './components/ui/dialog'
import { Button } from './components/ui/button'
import { Checkbox } from './components/ui/checkbox'
import { Label } from './components/ui/label'
import { s, busy, network, count, up, affected, approve, selectNetwork, quit, minimize, stop, turnOff } from './demo'
const reviewed=ref(false)
watch(()=>s.modal,()=>{reviewed.value=false})
watch(()=>s.newTask,v=>{
  if(v)document.getElementById('cancel')?.focus()
},{flush:'post'})
const modal = computed(()=>s.modal)
const stops = computed(()=>modal.value==='stop'||(modal.value==='quit'&&!s.persistent&&up.value))
const texts = computed(()=>({
  network:['选择当前私网','只对所选网络开放移动连接。换到其他网络后，需要重新选择。'],
  quit:['退出桌面？',!up.value?'服务状态不变。':s.persistent?'常驻服务会保留，普通任务继续。依赖窗口的步骤需回到桌面。':'常驻尚未生效。彻底退出将结束服务，手机将无法连接。'],
  stop:['停止本次服务？','本次停止后手机会断开，保留配对和登录偏好。可手动启动，或按设置在下次本人登录时恢复。'],
  off:['关闭常驻及自启？',up.value?'取消长期设置，恢复随桌面退出。此操作不会立即停止服务或删除设备。':'取消长期设置，不会重新启动本次服务或删除设备。'],
  location:['桌面原卡位置','请在设计室 Mac（7C4A 92B1）打开「发布检查」→「核对预览」→ G08。定位不代表批准。'],
  auth:['仅批准本次切前台？','设计室 Mac（7C4A 92B1）· 发布检查助手 · 原卡 G08。已有授权只允许 Safari 的「发布预览」窗口本次切到前台。受信设备仍需逐笔生物识别和主机独立核实。'],
  '':['','']
})[s.modal])
let previous: HTMLElement|null=null
function openFocus(event:Event){
  previous=document.activeElement as HTMLElement
  event.preventDefault();document.getElementById('cancel')?.focus()
}
function backFocus(event:Event){
  event.preventDefault()
  if(previous?.isConnected && !previous.matches(':disabled')) previous.focus()
  else document.querySelector<HTMLElement>('[aria-current=page]')?.focus()
}
function locate(){
  if(s.window==='open')s.activeCard=true
  s.modal=''
}

</script>
<template>
  <Dialog :open="!!modal" @update:open="v=>{if(!v)s.modal=''}">
    <DialogContent class="confirm" :show-close-button="false" @open-auto-focus="openFocus" @close-auto-focus="backFocus">
      <DialogTitle>{{texts[0]}}</DialogTitle>
      <DialogDescription>{{texts[1]}}</DialogDescription>
      <div class="group" v-if="modal==='network'">
        <div class="row"><Wifi/><b class="grow">{{network}} · Wi-Fi</b><CircleCheck class="ok"/>当前私网</div>
      </div>
      <div class="group" v-if="stops">
        <div class="row warn" v-if="s.newTask">影响已变化，尚未停止。请重新确认。</div>
        <div class="row" v-for="task in affected" :key="task.id">{{task.id}} · {{task.label}} <b class="warn">{{task.status}}</b></div>
        <div v-if="!busy" class="row">没有运行中或待答任务</div>
        <div class="row">{{count?'小周的 iPhone'+(count===5?'、测试机 1、测试机 2、测试机 3、测试机 4':''):'暂无配对设备'}}</div>
      </div>
      <p v-if="stops&&busy" class="danger">以上任务会被中止，恢复服务后不会自动重派。</p>
      <div v-if="s.newTask && stops" class="row auto">
        <Checkbox id="impact" v-model="reviewed"/>
        <Label for="impact">已核对新增任务 J24 的中止影响</Label>
      </div>
      <div class="actions">
        <Button id="cancel" class="line" @click="s.modal=''">{{modal==='location'?'返回':'取消'}}</Button>
        <Button v-if="modal==='network'" class="primary" @click="selectNetwork">仅开启「{{network}}」</Button>
        <template v-if="modal==='quit'">
          <Button v-if="stops" class="primary" @click="minimize">先退托盘</Button>
          <Button :class="stops?'destructive':'primary'" :disabled="stops && s.newTask && !reviewed" @click="quit(reviewed)">{{busy&&stops?'中止任务并退出':'确认退出桌面'}}</Button>
        </template>
        <Button v-if="modal==='stop'" :disabled="s.newTask && !reviewed" class="destructive" @click="stop(reviewed)">{{busy?'中止任务并停止':'确认停止'}}</Button>
        <Button v-if="modal==='off'" class="destructive" @click="turnOff">关闭两项设置</Button>
        <Button v-if="modal==='location' && s.window==='open'" class="primary" @click="locate">模拟桌面定位</Button>
        <Button v-if="modal==='auth'" class="primary" @click="approve">模拟逐笔核验通过</Button>
      </div>
    </DialogContent>
  </Dialog>
</template>

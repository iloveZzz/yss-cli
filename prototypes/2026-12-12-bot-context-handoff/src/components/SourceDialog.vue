<script setup lang="ts">
import {computed,ref} from 'vue'
import { Dialog,DialogContent,DialogTitle,DialogDescription } from './ui/dialog'
import { Button } from './ui/button'
import { ArrowRight,FileText,Check } from '@lucide/vue'
import type {hosts,rows} from '../study'
const props=defineProps<{
  selected:number|null, evidence:typeof rows, host:typeof hosts[keyof typeof hosts],
  done:boolean, child:boolean, manual:boolean, deleted:boolean, cold:boolean, late:boolean
}>()
const emit=defineEmits<{close:[],select:[n:number]}>()
const row=computed(()=>props.evidence.find(r=>r.n===props.selected))
const file=ref(false)
</script>
<template>
  <Dialog :open="selected!==null" @update:open="open=>{if(!open){file=false;emit('close')}}">
    <DialogContent class="detail">
      <template v-if="row">
        <DialogTitle>第 {{row.n}} 轮 · {{row.title}}</DialogTitle>
        <DialogDescription>联系人导出规则　{{row.time}}　{{row.kind}}</DialogDescription>
        <blockquote>{{row.text}}</blockquote>
        <p>{{row.note}}</p>
        <Button v-if="row.n===8" variant="outline" size="sm" @click="emit('select',23)">查看后续决定<ArrowRight/></Button>
        <template v-if="row.n===15">
          <div class="evidence"><b>诊断日志 · 片段</b><p>读取完成，退出码 0。中间输出已省略，无法恢复全文。不会重跑命令。</p></div>
          <Button v-if="!file" variant="outline" size="sm" @click="file=true"><FileText/>核对文件版本</Button>
          <div v-else class="evidence" role="status"><b>当前可读 · export.md</b><p>原引用 v2，当前 v3。历史原件已不可用，当前内容仅供另行核对。</p></div>
        </template>
      </template>
      <template v-else-if="selected===-2">
        <DialogTitle>演练如何操作</DialogTitle>
        <DialogDescription>所有内容均为本机示例，切换场景或刷新会重置输入。</DialogDescription>
        <p>从右侧六栏摘要打开来源、修改内容，再确认交接。交接后可回到原话题，核对未发草稿。</p>
        <p>通过顶部场景演练切换至受限续聊、冲突、断线或敏感撤回。预览输入不会发出真实请求。</p>
      </template>
      <template v-else-if="selected===-3">
        <DialogTitle>导出范围复核 · 等待签收</DialogTitle>
        <DialogDescription>交付协作频道　事项 032</DialogDescription>
        <p>范围比对结果已提交，还需负责人签收。请在原事项中完成签收或明确终止。历史批准不能带入新话题。</p>
        <p class="fine">本次演练仅回看事项，不模拟签收。</p>
      </template>
      <template v-else-if="selected===-4">
        <DialogTitle>放弃本次交接草稿？</DialogTitle>
        <DialogDescription>六栏中的编辑将丢弃。原对话、回执和未发送的消息会保留。</DialogDescription>
        <div class="line"><Button variant="outline" @click="emit('close')">继续编辑</Button><Button variant="destructive" @click="emit('select',-5)">放弃草稿</Button></div>
      </template>
      <template v-else>
        <DialogTitle>{{selected===-1?'摘要采用范围':'执行追踪 · 上下文'}}</DialogTitle>
        <DialogDescription>{{ host.host }}　{{child?'联系人导出规则 · 续办':'联系人导出规则'}}</DialogDescription>
        <dl v-if="selected!==-1" class="facts">
          <dt>当前占用</dt><dd>{{ child?'等待新话题上报':host.detail }}</dd>
          <dt>累计用量</dt><dd>{{ child?'待上报':host.fee }}</dd>
          <dt>费用</dt><dd>未上报</dd>
          <dt>宿主压缩</dt><dd>{{host.host==='Pi'?'已确认关闭自动压缩':host.host==='MiniMax Code'?'无法关闭，是否发生未知':'关闭结果待核验'}}</dd>
          <dt>本轮恢复</dt><dd>{{cold&&child?'重新构建 · 已确认摘要 + 新话题第 1 至 2 轮，本轮输入 1 次':child?'新话题 · 采用已确认的摘要':host.host==='Pi'?'原生续接':'重新核对工作台依据'}}</dd>
          <dt>交接依据</dt><dd>{{manual?'本机事实与人工补充':done?'人工确认的六栏摘要':'以用户最终确认内容为准'}}</dd>
        </dl>
        <div v-if="deleted" class="evidence">原交接话题已删除，不能回读原消息。已确认的独立摘要仍可查看。</div>
        <template v-else>
          <h3>截至原话题第 {{late?25:24}} 轮</h3>
          <p>以下是可核对的摘录，其他轮次未逐字带入。第 15 轮诊断日志只有片段。未发送的内容和旧批准不随摘要转移。</p>
          <Button v-for="r in evidence.filter(r=>late||r.n<=24)" :key="r.n" size="sm" variant="outline" @click="emit('select',r.n)"><Check v-if="r.n===23"/>第 {{r.n}} 轮　{{r.title}}<ArrowRight/></Button>
        </template>
      </template>
    </DialogContent>
  </Dialog>
</template>

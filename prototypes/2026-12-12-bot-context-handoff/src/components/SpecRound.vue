<script setup lang="ts">
import { ref, onMounted, nextTick } from 'vue'
import { Sparkles, ChevronRight, CircleAlert, Copy, Reply, ArrowDown } from '@lucide/vue'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/dialog'
import RoundActions from './RoundActions.vue'
import { hosts, specRows } from '../study'
const emit=defineEmits<{quote:[summary:string],branch:[cutoff:number],resume:[summary:string]}>()
const history=ref<HTMLElement>()
const active=ref(4)
const trace=ref<number|null>(null)
const copyResult=ref('')
const first='已检查修订记录，当前只更新规格文本，未提交或推送。'
const result='提交未成功，文件已保留。恢复访问后先核对原请求，不能重复提交。'
function locate(n:number){
  const element=history.value?.querySelector<HTMLElement>('[data-round="'+n+'"]')
  element?.scrollIntoView({block:'start'})
  active.value=n
}
function track(){
  const panel=history.value
  if(!panel)return
  if(panel.scrollHeight-panel.scrollTop-panel.clientHeight<12){active.value=4;return}
  const top=panel.getBoundingClientRect().top
  const rows=Array.from(panel.querySelectorAll<HTMLElement>('[data-round]'))
  const row=rows.filter(el=>el.getBoundingClientRect().top<=top+24).pop()
  active.value=Number(row?.dataset.round??1)
}
function latest(){
  if(history.value)history.value.scrollTop=history.value.scrollHeight
  active.value=4
}
onMounted(()=>nextTick(latest))
async function copy(){
  try {await navigator.clipboard.writeText('执行提交 git commit');copyResult.value='已复制消息'}
  catch {copyResult.value='无法访问剪贴板，请选中消息复制。'}
}
</script>
<template>
  <div class="message-list spec-list" ref="history" tabindex="0" @scroll="track">
    <nav class="ticks" aria-label="定位我的消息">
      <Button v-for="r in specRows" :key="r.n" size="icon-xs" variant="ghost" :title="r.title" :aria-label="'第 '+r.n+' 条消息，'+r.title" :aria-current="active===r.n?'location':undefined" @click="locate(r.n)"><i/></Button>
    </nav>
    <div class="chat-scroll story">
      <template v-for="r in specRows.slice(0,2)" :key="r.n">
        <div class="bubble" :data-round="r.n">{{r.title}}</div>
        <div class="byline"><img :src="hosts.current.face" alt="">spec推进 <span>Pi · 完全访问</span><span>已完成</span></div>
        <p>{{r.text}}</p>
      </template>
      <div class="bubble" data-round="3">确认</div>
      <div class="byline"><img :src="hosts.current.face" alt="">spec推进 <span>Pi · 完全访问</span><span>已完成</span></div>
      <p>已核对《线索池联系人列表与批量导入》的修订记录，并同步更新 4 份文件。</p>
      <h3>本轮改动</h3>
      <ol>
        <li><code>docs/spec/…/lead-pool-contacts-spec.md</code><p>更新修订范围和终审记录。</p></li>
        <li><code>README.md</code><p>核对当前版本的规格索引。</p></li>
        <li><code>wiki/open-questions.md</code><p>同步修订稿的处理状态。</p></li>
        <li><code>wiki/sources.md</code><ul><li>2026-12-08 专题行更新为 <code>ready</code>（已确认），记录修订范围与 2026-12-16 终审确认。</li><li>2026-12-16 签收章节追加续接记录。随诊中心稿按条件延期，其余活跃专题逐份核对确认记录。</li></ul></li>
      </ol>
      <h3>说明</h3>
      <ul>
        <li>本轮仅编辑规格文本，未运行原型测试、构建或后端验证。未修改受保护的 <code>CONTEXT.md</code> 和 <code>.yss/</code>，未提交或推送。</li>
        <li>后续可继续核对移动端（<code>scrm-frontend-mobile</code>）契约快照与工作台轻版，或在条件满足时复查已延期的随诊稿。</li>
      </ul>
      <RoundActions @trace="trace=3" @quote="emit('quote',first)" @resume="emit('resume',first)" @branch="emit('branch',3)">
        <p>本轮核对 4 份文本记录。文件已保留，尚未提交。</p>
      </RoundActions>
      <div class="user-line" data-round="4">
        <Button variant="ghost" size="icon-xs" aria-label="复制消息" @click="copy"><Copy/></Button>
        <Button variant="ghost" size="icon-xs" aria-label="引用消息" @click="emit('quote','执行提交 git commit')"><Reply/></Button>
        <div class="bubble">执行提交 git commit</div>
      </div>
      <span v-if="copyResult" role="status" class="fine">{{copyResult}}</span>
      <div class="byline"><img :src="hosts.current.face" alt="">spec推进 <span>Pi · 完全访问</span><span>已完成</span></div>
      <p class="round-note">未提交，文件已保留。检出、权限或目录范围已变化，本轮文件访问已失效。</p>
      <details class="process">
        <summary><Sparkles/>已完成 10 项工具调用 · 共思考 28 秒 <b class="fail-count"><CircleAlert/>2 项失败</b><ChevronRight/></summary>
        <p>核对工作树和修改范围</p><p>git_commit · 请求被拒绝</p><p>重新选择工程，核对检出</p><p>git_commit · 再次被拒绝</p>
      </details>
      <p>提交未执行成功。本轮调用 <code>git_commit</code> 两次（含重新 <code>select</code> 后一次），均被工作台拒绝，返回以下说明。</p>
      <blockquote>检出、权限或目录范围已变化，本轮文件访问已失效。</blockquote>
      <p>因此 <strong>没有生成新的提交 SHA，HEAD 仍为 <code>bb19f74666450f890f0528472a10b1574c4c7481</code>，也未推送。</strong></p>
      <p>已确认工作区中本轮修改仍在。</p>
      <ul>
        <li><code>docs/spec/2026-12-08-lead-pool-contacts/2026-12-08-lead-pool-contacts-spec.md</code></li>
        <li><code>README.md</code></li><li><code>wiki/open-questions.md</code></li><li><code>wiki/sources.md</code></li>
      </ul>
      <p>工作树中还有大量既有的未提交改动（共 302 项），包括 <code>CONTEXT.md</code>、<code>DESIGN.md</code>、原型源码及其他规格文件。为避免覆盖并发修改，本轮保留了工作区中的文件。恢复访问后，需先核对原请求和文件范围，再决定是否继续。</p>
      <RoundActions @trace="trace=4" @quote="emit('quote',result)" @resume="emit('resume',result)" @branch="emit('branch',4)">
        <p>Pi · Home 工作区 · 4 份相关文件保留在工作树中</p><p>两次提交均被拒绝，本轮没有新提交，也没有推送。</p>
      </RoundActions>
    </div>
    <Button v-if="active!==4" size="icon-sm" variant="outline" class="latest" aria-label="回到最新" @click="latest"><ArrowDown/></Button>
    <Dialog :open="trace!==null" @update:open="v=>{if(!v)trace=null}">
      <DialogContent class="detail trace-dialog">
        <DialogTitle>执行追踪 · 第 {{trace}} 轮</DialogTitle>
        <DialogDescription>spec推进 · Pi · group/ccoder · 完全访问 · 本地演练</DialogDescription>
        <div class="trace-metrics">
          <div>上下文窗口<b>{{trace===4?'63%':'未知'}}</b>{{trace===4?'660,240 / 1,048,000 tokens · 模拟读数':'该轮读数未提供'}}</div>
          <div>工具调用<b>{{trace===4?'10 项':'24 项'}}</b>{{trace===4?'2':'4'}} 项失败</div>
          <div>累计用量与费用<b>未知</b>未提供完整读数</div>
        </div>
        <h3>本轮依据</h3>
        <p>{{trace===4?result:first}}</p>
        <template v-if="trace===4">
          <p>最近一次窗口占用低于整理阈值。此次提交失败的回执指出文件访问已失效。整理历史不能恢复文件权限。</p>
          <div class="round-evidence"><p>git_commit · 第一次被拒绝</p><p>select · 重新选择工程</p><p>git_commit · 第二次仍被拒绝</p></div>
          <p>工作台整理和宿主压缩均无可核实记录。不能据此推断从未发生压缩。</p>
        </template>
      </DialogContent>
    </Dialog>
  </div>
</template>

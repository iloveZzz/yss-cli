<script setup lang="ts">
import { computed, ref, shallowRef, onScopeDispose } from 'vue'
import { GitMerge, FolderGit2, ShieldCheck, CircleAlert, RotateCcw, Trash2 } from '@lucide/vue'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { dateLabel, dshWorkbenchView, errorMessage } from '@/services/workbench'
import type { DelegationTaskRecord } from '@/services/workbench-delegation'
import { worktrees, type TreeInfo, type TreePreview, type TreeResult, type ManualResult, type CheckResult } from '@/services/workbench-worktrees'

const props = defineProps<{task:Pick<DelegationTaskRecord,'id'|'status'> & Partial<DelegationTaskRecord>; stalled?:boolean}>()
const emit = defineEmits<{changed:[]}>()
const open = ref(false)
const info = shallowRef<TreeInfo>()
const preview = shallowRef<TreePreview>()
const busy = ref(false)
const error = ref('')
const notice = ref('')
const selected = ref<string[]>([])
const proof = ref<string[]>([])
const verified = ref('')
const passed = ref<ManualResult['status'][]>([])
const checks=ref<CheckResult[]>([])
const revision=shallowRef<Awaited<ReturnType<typeof worktrees.revision>> & {id:string}>()
const confirmDep=ref('')
const controller=shallowRef<AbortController>()
function signal() {
  controller.value=new AbortController()
  return controller.value.signal
}
function release() {
  const trial=preview.value?.trialId
  if (trial) void worktrees.releaseTrial(trial).catch(()=>{})
}
onScopeDispose(()=>{controller.value?.abort();release()})
function loadPreview(materialize=false,rebuild=false) {
  const refs=Object.fromEntries((info.value?.candidates??[]).filter(row=>row.revision && selected.value.includes(row.id)).map(row=>[row.treeId,row.revision!]))
  return worktrees.preview(selected.value,refs,signal(),materialize,rebuild)
}
const receipt = shallowRef<Awaited<ReturnType<typeof worktrees.history>>>()
const mode = ref<'select'|'confirm'|'remove'>('select')
const discard = ref(false)
const active = computed(()=>['running','waiting_children','waiting_human','canceling','queued','unverifiable'].includes(props.task.status))
const canVerify = computed(()=>!!preview.value && (!preview.value.checks.length ||
  !!preview.value.trial && preview.value.requirements.every((c,i)=>c.kind==='automatic' || (passed.value[i] && proof.value[i]?.trim()))))
const status = (s:string)=>s==='written'?'已写回 · 未提交':s==='partial'?'部分生效或待核对':'待回查'
const invalidate = () => {
  release()
  checks.value=[]
  confirmDep.value=''
  revision.value=undefined
  preview.value=undefined
  proof.value=[]
  passed.value=[]
  receipt.value=undefined
  verified.value=''
  mode.value='select'
  discard.value=false
}
async function act(fn:()=>Promise<void>) {
  if (busy.value || props.stalled || dshWorkbenchView.value) return
  busy.value=true
  error.value=''
  notice.value=''
  try { await fn() }
  catch(e) {
    error.value=errorMessage(e)
    verified.value=''
    mode.value='select'
    discard.value=false
  } finally {busy.value=false;controller.value=undefined}
}
async function refresh(select=false) {
  invalidate()
  selected.value=[]
  info.value=undefined
  const data=await worktrees.inspect(props.task.id)
  info.value=data
  if (select && data.candidates.some(c=>c.id===data.id)) {
    selected.value=[data.id]
    preview.value=await loadPreview()
  }
}
function start() {
  open.value=true
  void act(()=>refresh(true))
}
function toggle(id:string) {
  void act(async()=>{
    invalidate()
    selected.value=selected.value.includes(id)?selected.value.filter(i=>i!==id):[...selected.value,id]
    if (selected.value.length) preview.value=await loadPreview()
  })
}
function resume() {
  const ids = info.value?.resumeIds
  if (!ids?.length) return
  void act(async()=>{
    invalidate()
    selected.value=ids
    preview.value=await worktrees.recover(info.value!.id,info.value!.pending!,signal())
  })
}
function changeDependency(dep:string,operation:'remove'|'update') {
  const item=info.value
  if (!item?.revision) return
  if (confirmDep.value!==dep+operation) {confirmDep.value=dep+operation;return}
  void act(async()=>{
    await worktrees.dependency(item.id,dep,item.revision!,operation)
    emit('changed')
    await refresh()
    notice.value='已更新依赖，请重新核对完整成果并验证。'
  })
}
function verify(rebuild=false) {
  void act(async()=>{
    const current=preview.value
    if (!current) return
    if (rebuild || current.checks.length && !current.trial) {
      verified.value=''
      proof.value=[]
      passed.value=[]
      checks.value=[]
      const next=await loadPreview(true,rebuild)
      preview.value=next
      if (next.digest!==current.digest) notice.value='目标已变化，请重新核对差异和依据。'
      return
    }
    const evidence=current.requirements.flatMap((c,i)=>c.kind==='manual'?[{id:c.id,status:passed.value[i]!,evidence:proof.value[i] ?? ''}]:[])
    const res=await worktrees.verify(selected.value,current.digest,evidence,signal())
    checks.value=res.results
    verified.value=res.token ?? ''
    preview.value={...current,trial:undefined,trialId:undefined}
    if (!verified.value) error.value='必要检查未通过，请查看依据，重新准备验证目录后再试。'
  })
}
async function settled(result:TreeResult) {
  notice.value=result.status==='written'?'已核实写回，未暂存、未提交。修复目标仍须按约定复验并签收。':'仅部分生效或无法确认，请先核对原操作。'
  emit('changed')
  await refresh()
}
function confirmWrite() {
  void act(async()=>{
    const token=verified.value
    if (!token) return
    verified.value=''
    try { await settled(await worktrees.apply(selected.value,token,preview.value!.digest)) }
    catch(e) {
      await refresh()
      if (info.value?.pending) notice.value='回执未确认，请回查原操作，勿重复写入。'
      throw e
    }
  })
}
function remove() {
  void act(async()=>{
    const item=info.value
    if (!item?.cleanup) return
    await worktrees.remove(item.id,item.cleanup.digest,discard.value)
    emit('changed')
    await refresh()
    notice.value='已回收工作树，保留历史和已有写回。续改请从来源会话发起关联委派。'
  })
}
</script>

<template>
  <span v-if="dshWorkbenchView" class="text-xs text-muted-foreground">成果写回请到本机办理</span>
  <template v-else>
    <Button size="sm" variant="outline" :disabled="stalled" @click="start">
      <GitMerge/>{{ task.worktreeResult==='reclaimed'?'回收记录':active?'查看工作树':'成果写回' }}
    </Button>
    <Dialog :open="open" @update:open="v=>{if(!busy){open=v;if(!v)invalidate()}}">
      <DialogContent class="tree-dialog" :layer-z-index="180" :show-close-button="!busy"
        @escape-key-down="e=>{if(mode!=='select'){e.preventDefault();if(!busy){mode='select';discard=false}}}">
        <header>
          <DialogTitle>{{active?'工作树详情':'成果写回'}}</DialogTitle>
          <DialogDescription class="mt-1">按完整成果选择。仅写入当前原检出，保留本地未提交状态。</DialogDescription>
        </header>
        <div class="tree-body">
          <div v-if="info" class="flex gap-2 items-center flex-wrap text-xs">
            <FolderGit2 :size="16"/><strong>{{info.project}}</strong>
            <code>{{info.branch ?? '分离检出'}} · {{info.head.slice(0,10)}}</code>
            <span>写委派 · 同仓 {{info.occupied}}/2 · 全工作台 {{info.totalOccupied}}/4</span>
            <Button v-if="mode==='select'" variant="ghost" size="sm" :disabled="busy" @click="act(()=>refresh(true))"><RotateCcw/>重新核对</Button>
          </div>
          <p v-if="notice" role="status" class="notice">{{notice}}</p>
          <p v-if="error" class="warning" role="alert"><CircleAlert :size="15"/>{{error}}</p>
          <template v-if="info">
            <template v-if="mode==='remove' && info.cleanup">
              <h3>手动回收 · {{info.task}}</h3>
              <p>{{info.location}} · {{info.cleanup.bytes}} 字节改动</p>
              <p>已退出，无活跃引用。回收后只能新开关联委派。现有写回及记录保留。</p>
              <div class="box"><code v-for="path in info.cleanup.paths" :key="path">{{path}}</code></div>
              <label v-if="info.cleanup.unique" class="warning">
                <Checkbox v-model="discard" :disabled="busy"/>我确认放弃这棵工作树中未保留的独有内容
              </label>
            </template>
            <template v-else-if="mode==='confirm' && preview">
              <h3>确认写回原检出</h3>
              <p>{{preview.root}} · {{preview.branch}} @ {{preview.head}}</p>
              <p v-if="preview.recovered !== undefined">仅补写下列剩余文件。已生效的 {{preview.recovered}} 个文件不再写入。</p>
              <p v-for="v in preview.versions" :key="v">{{v}}</p>
              <div class="box"><code v-for="file in preview.changes" :key="file.path">{{file.path}}</code></div>
              <p class="notice">执行前将独占原仓库并复核目标、权限和内容。不会暂存、提交或推送。</p>
            </template>
            <template v-else>
              <div class="box">
                <strong>{{info.task}} · v{{info.version}} · 基线 {{info.base.slice(0,10)}}</strong>
                <p v-if="task.worktreeReviewVersion !== undefined">本次只读核对 v{{task.worktreeReviewVersion}}，下方展示当前成果。</p>
                <p v-if="active">{{task.queuedReason || task.waitingReason || '执行尚未核实结束，暂不可采用或回收本项。'}}</p>
                <code>{{info.location ?? '已回收 · 保留历史'}}</code>
                <p v-if="info.note">{{info.note}}</p>
                <Button v-if="info.pending" :disabled="busy" @click="act(async()=>settled(await worktrees.reconcile(info!.id,info!.pending!)))">核对原操作</Button>
                <Button v-if="info.resumeIds?.length" variant="outline" :disabled="busy" @click="resume">重新预览未生效部分</Button>
              </div>
              <div v-if="info.dependencies.length || info.refs.length" class="box">
                <strong>成果依赖</strong>
                <p v-if="info.refs.length">被 {{info.refs.join('、')}} 引用，保留工作树。</p>
                <div v-for="dep in info.dependencies" :key="dep.id" class="flex flex-wrap gap-2 items-center">
                  <span>{{dep.title}} v{{dep.version ?? '待确认'}} {{dep.stale?'· 已失效':''}}</span>
                  <Button v-if="dep.stale" variant="outline" size="sm" :disabled="busy" @click="changeDependency(dep.id,'update')">{{confirmDep===dep.id+'update'?'确认复核':'复核并更新至 v'+dep.current}}</Button>
                  <Button size="sm" variant="ghost" :disabled="busy" @click="changeDependency(dep.id,'remove')">{{confirmDep===dep.id+'remove'?'确认成果仍完整并解除':'解除依赖'}}</Button>
                </div>
              </div>
              <details v-if="info.revisions.length">
                <summary>成果版本 · {{info.revisions.length}} 份 {{info.unconfirmed?' · 有待核对修改':''}}</summary>
                <div v-for="r in info.revisions" :key="r.id" class="flex flex-wrap items-center gap-2">
                  <strong>v{{r.version}}</strong> 第 {{r.attempt}} 次尝试 · {{dateLabel(r.at)}} · {{r.seal.slice(0,10)}}
                  <span v-if="r.id===info.revision">当前有效</span><span v-if="r.id===info.unconfirmed">待核对</span>
                  <Button variant="outline" size="sm" :disabled="busy" @click="act(async()=>{revision={id:r.id,...await worktrees.revision(info!.id,r.id)}})">查看版本</Button>
                </div>
                <div v-if="revision" class="box">
                  <strong>v{{revision.version}} 相对原基线的改动</strong>
                  <div v-for="f in revision.changes" :key="f.path">
                    <code>{{f.path}}</code>
                    <div class="comparison"><pre v-if="f.before" class="old">{{f.before.text}}</pre><pre v-if="f.after" class="new">{{f.after.text}}</pre></div>
                  </div>
                  <Button v-if="revision.id===info.unconfirmed" :disabled="busy" @click="act(async()=>{await worktrees.revision(info!.id,revision!.id,true);emit('changed');await refresh(true)})">已核对中断修改，设为有效候选</Button>
                </div>
              </details>
              <h3>同检出待采用成果 · {{info.candidates.length}}</h3>
              <div v-if="info.candidates.length" class="box candidates">
                <label v-for="c in info.candidates" :key="c.id">
                  <Checkbox :model-value="selected.includes(c.id)" :disabled="busy" @update:model-value="toggle(c.id)"/>
                  <span>{{c.title}} · {{c.assistant}} v{{c.version}} {{c.incremental?'增量':''}} {{c.status!=='completed'?'（任务未完成）':''}}</span>
                  <code>{{c.base.slice(0,9)}}</code>
                </label>
              </div>
              <div v-if="preview" class="review">
                <section>
                  <p v-if="preview.recovered !== undefined" class="notice">已匹配 {{preview.recovered}} 个文件，仅列出剩余改动。请重新验证完整组合。</p>
                  <h3>完整组合 {{preview.fullCount}} 个文件 · 待写回 {{preview.changes.length}} 个</h3>
                  <p>{{preview.versions.join('、')}}</p>
                  <details v-if="preview.retained.length">
                    <summary>已满足并纳入验证 · {{preview.retained.length}} 个文件</summary>
                    <code v-for="path in preview.retained" :key="path">{{path}} · {{preview.contributions[path]?.map(id=>preview!.authors[id]).join('、') || '已核对'}}</code>
                  </details>
                  <p v-if="!preview.changes.length">目标文件已满足，确认只更新贡献记录。</p>
                  <details v-for="(file,i) in preview.changes" :key="file.path" :open="i===0">
                    <summary>{{file.before?(file.after?'修改':'删除'):'新增'}} · {{file.path}} {{(preview.contributions[file.path]?.length ?? 0)>1?'· 共同贡献':''}}</summary>
                    <p v-if="preview.contributions[file.path]?.length" class="text-xs text-muted-foreground">{{preview.contributions[file.path]?.map(id=>preview!.authors[id]).join('、')}}</p>
                    <div class="comparison">
                      <pre v-if="file.before" class="old">原内容 {{file.before.executable?'· 可执行':''}}<br>{{file.before.text}}</pre>
                      <pre v-if="file.after" class="new">写回后 {{file.after.executable?'· 可执行':''}}<br>{{file.after.text}}</pre>
                    </div>
                  </details>
                </section>
                <section>
                  <h3>写回检查</h3>
                  <div class="box">
                    <p><ShieldCheck :size="15"/> 目标、范围、依赖与冲突{{verified?'已核验':'待复核'}}</p>
                    <p v-if="!preview.checks.length">未登记项目测试。请核对是否还有约定的必要检查。</p>
                    <template v-else>
                      <code v-if="preview.trial">{{preview.trial}}</code>
                      <Button v-if="preview.trial" variant="outline" size="sm" :disabled="busy" @click="verify(true)">重新生成验证目录</Button>
                      <div v-for="(check,i) in preview.requirements" :key="check.id">
                        <strong>{{check.kind==='automatic'?'受管自动检查':'人工核验'}} · {{check.name}}</strong>
                        <p v-if="check.config==='unavailable'" class="warning">验证器不可用</p>
                        <template v-if="check.kind==='manual' && preview.trial">
                          <select v-model="passed[i]" :aria-label="check.name+'核验结论'" :disabled="busy" class="my-2 w-full rounded border bg-background p-1.5">
                            <option disabled :value="undefined">选择核验结论</option>
                            <option value="passed">通过</option><option value="failed">失败</option><option value="unavailable">无法验证</option>
                          </select>
                          <Input v-model="proof[i]" :aria-label="check.name" placeholder="验证目录内的制品相对路径" :disabled="busy"/>
                          <p class="text-xs text-muted-foreground">使用被 Git 忽略的独立文本报告。不要填写密钥。</p>
                        </template>
                      </div>
                    </template>
                    <div v-for="r in checks" :key="r.id">
                      <p>{{r.source}} · {{r.status==='passed'?'通过':r.status==='failed'?'失败':'未通过'}} · {{r.durationMs}} ms</p>
                      <p v-if="r.detail" class="warning">{{r.detail}}</p>
                      <code v-if="r.evidence">依据 {{r.evidence}}</code>
                    </div>
                    <p v-if="verified" class="notice">已核对当前版本，等待写回确认。</p>
                  </div>
                </section>
              </div>
              <details v-for="row in info.history" :key="row.id">
                <summary>{{status(row.status)}} · {{dateLabel(row.at)}}</summary>
                <p v-if="row.recoveryOf">恢复自 {{row.recoveryOf}}</p>
                <p v-if="row.resumedBy">已关联恢复操作 {{row.resumedBy}}</p>
                <p>{{row.versions.join('、')}} · {{row.head.slice(0,10)}}</p>
                <code v-for="item in row.outcomes" :key="item">{{item}}</code>
                <Button size="sm" variant="outline" :disabled="busy" @click="act(async()=>{receipt=await worktrees.history(info!.id,row.id)})">查看当次差异与依据</Button>
              </details>
              <section v-if="receipt" class="box">
                <p>{{receipt.consistent?'当前文件仍与回执一致':'当前内容或版本已变化，无法证明仍一致'}}</p>
                <h3>历史记录 · {{dateLabel(receipt.at)}} · {{status(receipt.status)}}</h3>
                <p>{{receipt.versions.join('、')}} · {{receipt.head.slice(0,10)}}</p>
                <p v-for="(check,i) in receipt.checks" :key="i">{{check}} · {{receipt.evidence[i]}}</p>
                <details v-for="file in receipt.changes" :key="file.path">
                  <summary>{{file.path}}</summary>
                  <div class="comparison">
                    <pre v-if="file.before" class="old">写回前<br>{{file.before.text}}</pre>
                    <pre v-if="file.after" class="new">计划写回<br>{{file.after.text}}</pre>
                  </div>
                </details>
              </section>
            </template>
          </template>
        </div>
        <footer>
          <span v-if="busy" role="status">{{mode==='confirm'?'等待原仓库独占并核实写入…':'正在核对…'}}</span>
          <Button v-if="busy && controller" size="sm" variant="outline" @click="controller.abort()">取消操作</Button>
          <template v-if="mode==='select'">
            <Button v-if="info?.cleanup" variant="outline" :disabled="busy" @click="mode='remove';discard=false;verified=''"><Trash2/>手动回收</Button>
            <span class="ml-auto">已选 {{selected.length}} 份</span>
            <Button v-if="verified" :disabled="busy || stalled" @click="mode='confirm'">确认写回</Button>
            <Button v-else-if="preview?.checks.length && !preview.trial" :disabled="busy || stalled" @click="verify()">准备隔离验证</Button>
            <Button v-else :disabled="busy || stalled || !canVerify" @click="verify()">验证组合</Button>
          </template>
          <template v-else>
            <Button variant="outline" :disabled="busy" @click="mode='select';discard=false">取消</Button>
            <Button v-if="mode==='confirm'" :disabled="busy || stalled" @click="confirmWrite">写回原检出</Button>
            <Button v-else variant="destructive" :disabled="busy || stalled || (!!info?.cleanup?.unique && !discard)" @click="remove">确认回收</Button>
          </template>
        </footer>
      </DialogContent>
    </Dialog>
  </template>
</template>

<style scoped>
:global([data-slot="dialog-content"].tree-dialog) {width:min(1080px,94vw);max-width:94vw;height:min(720px,90dvh);grid-template-rows:auto minmax(0,1fr) auto;overflow:hidden;font-size:13px;overflow-wrap:anywhere;--border:var(--yss-colors-border)}
.tree-body {overflow:auto;display:flex;flex-direction:column;gap:12px;padding:2px 6px;min-height:0;min-width:0}
.tree-body>* {flex:none}
.tree-body svg {display:inline-block;vertical-align:middle}
.tree-dialog footer,.candidates label {display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.tree-dialog footer {justify-content:flex-end;border-top:1px solid var(--border);padding-top:12px}
.box,.tree-dialog details {border:1px solid var(--border);border-radius:9px;padding:12px;display:grid;gap:7px}
.tree-dialog details:not([open]) {display:block}
.tree-dialog h3 {font-size:14px;font-weight:600}
.tree-dialog code {display:block;white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.6 monospace;color:var(--brand-color-text-secondary)}
.tree-dialog summary,.candidates label {cursor:pointer}
.candidates label {padding:5px}
.candidates code {margin-left:auto}
.review {display:grid;grid-template-columns:minmax(0,1fr) minmax(240px,32%);gap:16px}
.review section {min-width:0;display:grid;align-content:start;gap:8px}
.comparison {display:grid;gap:4px;max-height:44vh;overflow:auto}
.comparison pre {font:12px/1.65 monospace;white-space:pre-wrap;padding:8px;margin:0;overflow-wrap:anywhere}
.old,.warning {color:#99382e;background:#fff0eb}
.new,.notice {color:#165c41;background:#e5f7ee}
.warning,.notice {border-radius:7px;padding:10px;display:flex;align-items:center;gap:8px}
@media(max-width:800px){.review{grid-template-columns:minmax(0,1fr)}}
</style>

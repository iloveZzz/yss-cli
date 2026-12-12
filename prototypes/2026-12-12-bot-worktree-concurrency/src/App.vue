<script setup lang="ts">
import { computed, ref } from 'vue'
import { Archive, ArrowRight, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleDashed,
  FileCode2, FolderGit2, GitBranch, GitCompare, GitMerge, History, ListChecks, LockKeyhole,
  Monitor, RotateCcw, ShieldCheck, SquareStack, Trash2, TriangleAlert } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import bot from './bot.svg'
import { commonFile, people, sample, scenes } from './scenarios'

const scene = ref('normal')
const modal = ref('')
const current = ref(0)
const selection = ref([0, 1])
const written = ref<number[]>([0, 0, 0])
const removed = ref<number[]>([])
const linked = ref<number[]>([])
const archived = ref(false)
const version = ref(1)
const released = ref(false)
const target = ref('7c8e041')
const verified = ref(false)
const problem = ref('')
const receiptDue = ref(false)
const partial = ref(false)
const pendingReview = ref<number[]>([])
const log = ref<string[]>([])
const collapsed = ref<string[]>([])
const discard = ref(false)
const queueStep = ref(0)
const queue = computed(() => scene.value === 'queue')
const busy = computed(() => queue.value && queueStep.value < 3)
const remote = computed(() => scene.value === 'remote')
const changed = computed(() => target.value === 'release')
const filesOf = (i: number) => sample(i, scene.value, i === 0 ? version.value : 1)
const adopted = (i: number) => written.value[i] === (i === 0 ? version.value : 1)
const recycled = (i: number) => removed.value.includes(i)
const referenced = (id: number) => scene.value === 'dependency' && id === 0 && !adopted(1) && !recycled(1)
const protectedTree = (id: number) => referenced(id) || pendingReview.value.includes(id)
const finished = (i: number) => !queue.value || i < queueStep.value
const tasks = computed(() => people.slice(0, queue.value ? 3 : 2).map((person, id) => {
  const changes = filesOf(id)
  const lines = changes.flatMap(f => f.rows)
  const job = scene.value === 'dependency' && id === 1 ? '补测列表翻页' : scene.value === 'conflict' && id === 1 ? '调整默认页码' : person.job
  const status = recycled(id) ? '已回收' : pendingReview.value.includes(id) ? '待核对' : adopted(id) ? '已写回' : finished(id) ?
    (id === 0 && version.value === 2 ? '增量待采用' : '待采用') :
    id === 0 ? '等待审批' : id === 2 && !queueStep.value ? '排队中' : '执行中'
  return { ...person, id, job, changes, status, ver: id === 0 ? version.value : 1,
    add: lines.filter(s => s.startsWith('+')).length, del: lines.filter(s => s.startsWith('-')).length }
}))
const item = computed(() => tasks.value[current.value])
const selectable = (id: number) => finished(id) && !pendingReview.value.includes(id) && !adopted(id) && !recycled(id)
const candidates = computed(() => tasks.value.filter(t => selectable(t.id)))
const selected = computed(() => tasks.value.filter(t => selection.value.includes(t.id)))
const count = computed(() => selected.value.length)
const combo = computed(() => selected.value.map(t => t.name + ' v' + t.ver).join('、'))
const includesA = computed(() => selection.value.includes(0))
const includesB = computed(() => selection.value.includes(1))
const pair = computed(() => includesA.value && includesB.value)
const canMerge = computed(() => scene.value === 'merge' && pair.value)
const conflict = computed(() => scene.value === 'conflict' && pair.value)
const files = computed(() => {
  const all = new Map<string, {name: string, hunks: {author: string, line: number, rows: string[]}[]}>()
  for (const task of selected.value) {
    for (const c of task.changes) {
      const key = conflict.value ? c.file + task.name : c.file
      const group = all.get(key) ?? { name: c.file, hunks: [] }
      group.hunks.push({author:task.name, line:c.line, rows:c.rows})
      all.set(key, group)
    }
  }
  return Array.from(all.values())
})
const block = computed(() => {
  if (remote.value) return 'DSH 只能查看本例摘要。请回到有权的本机工作台办理。'
  if (partial.value) return '仅部分文件生效。已保留实际修改和原件，须先解决差异。禁止重复写回或强制回滚。'
  if (receiptDue.value) return '连接中断，写回结果未知。请核对原操作，暂勿重新写入。'
  if (busy.value) return '同仓仍有写任务。全部退出后才可独占写回。'
  if (changed.value) return '目标已切换到 release。停止写回，请先恢复原检出和 main 分支。'
  if (!count.value) return ''
  if (scene.value === 'dependency' && includesB.value && pendingReview.value.includes(0))
    return '依赖的青禾成果有新内容待核对，已停止该组合。'
  if (scene.value === 'dependency' && includesB.value && !includesA.value && !written.value[0])
    return '小满的测试依赖青禾的翻页结果。请一并选择青禾，或先解除依赖。'
  if (scene.value === 'local' && includesA.value && !released.value)
    return 'src/contacts/paging.ts 有用户未提交修改。即使改在不同行，也须先处理或取消选择青禾。'
  if (conflict.value) return commonFile + ' 第 23 行有两种改法。请单选或退回协调，两份原件均保留。'
  if (['merge', 'conflict'].includes(scene.value) && written.value.some(Boolean))
    return '同一文件已有另一任务的未提交写回。请先核对原文件，不能叠加写入。'
  return ''
})
const ready = computed(() => count.value > 0 && !block.value && !problem.value && verified.value)
const frozen = computed(() => remote.value || receiptDue.value)
const nextRevision = computed(() => target.value === '7c8e041' ? '93ad5f0' :
  (parseInt(target.value, 16) + 1).toString(16).padStart(7, '0'))
const conclusion = computed(() => block.value || problem.value ||
  (ready.value ? '必要检查已通过。确认前请核对所选版本和目标。' :
  count.value ? '仅在隔离区验证所选版本，不改动原工程。' :
  candidates.value.length ? '请至少选择一份完整成果。' : '当前没有待采用的成果。'))
const title = computed(() => ({
  confirm: '确认写回原检出', archive: '归档来源主会话', remove: '手动回收工作树',
  task: item.value.job, log: '活动记录',
} as Record<string, string>)[modal.value])
const noCleanup = computed(() => frozen.value || busy.value || changed.value)
const reason = (i: number) => pendingReview.value.includes(i) ? '回收确认后新增了独有文件，保留整树待重新核对' :
  referenced(i) ? '保留，小满仍引用青禾的成果，暂不可回收' : recycled(i) ? '已回收，历史可查' : !finished(i) ?
  '有在途任务' : adopted(i) ? '已写回，无独有内容和活跃引用' : '保留，仍有未采用的独有成果'
function invalidate() {
  verified.value = false
  problem.value = ''
  collapsed.value = []
}
function reset(key: string) {
  if (!key) return
  document.querySelector('.scroll')?.scrollTo(0, 0)
  scene.value = key
  modal.value = ''
  current.value = 0
  queueStep.value = 0
  selection.value = key === 'queue' ? [] : key === 'dependency' ? [1] : [0, 1]
  written.value = [0, 0, 0]
  pendingReview.value = []
  partial.value = false
  removed.value = []
  linked.value = []
  archived.value = released.value = receiptDue.value = discard.value = false
  version.value = 1
  target.value = '7c8e041'
  log.value = []
  invalidate()
}
function choose(i: number) {
  if (frozen.value || !selectable(i)) return
  selection.value = selection.value.includes(i) ? selection.value.filter(id => id !== i) : [...selection.value, i]
  invalidate()
}
function show(key: string, id = current.value) {
  current.value = id
  discard.value = false
  modal.value = key
}
function note(s: string) {
  log.value.unshift(s)
  document.querySelector('.scroll')?.scrollTo(0, 0)
}
function check() {
  if (!count.value || block.value) return
  problem.value = scene.value === 'fail' && pair.value ? '组合回归测试失败。详情返回列表后页码重置，请改选或修正后复验。' :
    scene.value === 'missing' && !released.value ? '未执行联系人回归测试。测试服务不可用，请恢复后再验证。' : ''
  verified.value = !problem.value
  note(combo.value + ' · ' + (problem.value || '组合通过 · main @ ' + target.value))
}
function changeTarget(value: string) {
  target.value = value
  invalidate()
  note('目标变化，旧检查和确认失效。' + (changed.value ? '当前为 release。' : '已重新预览 main @ ' + value))
  modal.value = ''
}
function apply() {
  if (!ready.value || modal.value !== 'confirm') return
  modal.value = ''
  if (scene.value === 'lost' && !released.value) {
    receiptDue.value = true
    note('写回 #01 未收到回执，已暂停重试。')
    return
  }
  finish()
}
function finish() {
  if (receiptDue.value) {
    released.value = true
    receiptDue.value = false
    note('已回查 #01，全部文件与预览一致，未重放。')
  }
  note(combo.value + ' · 已写回 main @ ' + target.value + ' · ' + files.value.length + ' 个文件已核实，未暂存、未提交。')
  for (const t of selected.value) written.value[t.id] = t.ver
  selection.value = []
  invalidate()
}
function revise() {
  version.value = 2
  selection.value = [0]
  modal.value = ''
  invalidate()
  note('青禾复用 WT-104 修正小数页码，原文件与 v1 回执完全一致。仅预览本次增量。')
}
function archive() {
  if (noCleanup.value) return
  archived.value = true
  for (const t of tasks.value) {
    if (!recycled(t.id) && adopted(t.id) && !protectedTree(t.id)) removed.value.push(t.id)
  }
  note('来源主会话已归档。' + tasks.value.map(t => t.name + ' · ' + reason(t.id)).join('。'))
  modal.value = ''
}
function changedDuringCleanup() {
  const id = current.value
  pendingReview.value.push(id)
  selection.value = selection.value.filter(i => i !== id)
  discard.value = false
  invalidate()
  note(item.value.name + '在回收前新增 notes.txt。原确认失效，已停止回收并保留全部内容。')
  modal.value = ''
}
function cleanup() {
  if (protectedTree(current.value)) return
  if (noCleanup.value || (!adopted(current.value) && !discard.value)) return
  const id = current.value
  removed.value.push(id)
  selection.value = selection.value.filter(i => i !== id)
  note(item.value.name + (adopted(id) ? '已回收工作树。' : '已确认放弃独有成果并回收。') + '历史记录保留。')
  invalidate()
  modal.value = ''
}
function newTask() {
  linked.value.push(current.value)
  note('已关联新委派 · 等待可用基线。原修改尚未提交，未建新树。')
  modal.value = ''
}
function progress() {
  if (!busy.value) return
  const i = queueStep.value++
  selection.value.push(i)
  invalidate()
  note(tasks.value[i].name + '已产出，释放 1 个名额。' + (i === 0 ? '紫苏开始执行。' : ''))
}
</script>

<template>
  <div class="window">
    <header class="bar">
      <div class="row brand"><img :src="bot" alt="">YSS Bot <span>/</span> <span>频道 · 体验改进</span></div>
      <div class="row simulation">
        <span class="tag"><i/>模拟演练</span>
        <Select :model-value="scene" @update:model-value="v => reset(String(v))">
          <SelectTrigger size="sm" aria-label="演练场景"><SelectValue/></SelectTrigger>
          <SelectContent position="popper" :side-offset="5"><SelectGroup>
            <SelectItem v-for="[key,name] in scenes" :key="key" :value="key">{{ name }}</SelectItem>
          </SelectGroup></SelectContent>
        </Select>
        <Button variant="ghost" size="icon" aria-label="重置当前演练" title="重置当前演练" @click="reset(scene)"><RotateCcw/></Button>
      </div>
    </header>

    <div class="frame">
      <aside>
        <div class="topic">
          <div class="row faint"><SquareStack/>来源主会话</div>
          <h2>联系人体验优化</h2>
          <span>{{ archived ? '已归档 · 保留记录' : '频道事项 #36' }}</span>
        </div>
        <div class="row nav-title"><GitMerge/>成果写回 <span class="pill">{{ candidates.length }}</span></div>
        <div class="row subhead">委派任务 <span>{{ tasks.length }}</span></div>
        <Button v-for="t in tasks" :key="t.id" class="person" variant="ghost" @click="show('task',t.id)">
          <img :src="t.pic" alt=""><span><b>{{ t.job }}</b><small>{{ t.name }} · {{ t.status }}</small></span><ChevronRight/>
        </Button>
        <div class="side-end">
          <div class="capacity" v-if="!remote">
            <div class="row"><GitBranch/>同仓写入 <strong>{{ busy ? Math.min(2,3-queueStep) : 0 }} / 2</strong></div>
            <div class="slots"><i v-for="i in 2" :key="i" :class="{on:busy && i <= 3-queueStep}"/></div>
            <small>工作台 {{ queue ? Math.min(2,3-queueStep)+2 : 0 }} / 4 · 待采用不占用</small>
          </div>
          <Button variant="ghost" class="side-button" @click="show('log')"><History/>活动记录</Button>
          <Button v-if="!remote" variant="ghost" class="side-button" :disabled="archived || noCleanup" @click="show('archive')"><Archive/>{{ archived ? '主会话已归档' : '归档主会话' }}</Button>
        </div>
      </aside>

      <main>
        <div class="scroll">
          <div class="row page-title"><h1>成果写回</h1><span class="context"><Monitor/>{{remote?'DSH · 仅查看':'本机工作台'}}</span></div>
          <div class="row path"><FolderGit2/>scrm-frontend <ChevronRight/><GitBranch/>main <code>{{ target === 'release' ? '目标已切换' : target }}</code></div>
          <div v-if="log.length" role="status" class="row event"><History/><span>{{log[0]}}</span><Button variant="ghost" @click="show('log')">查看记录</Button></div>
          <div class="row demo-box" v-if="busy">
            <span>{{ queueStep===0 ? '青禾等待审批，仍占名额。紫苏排队等候。' : '任务按可用名额运行，待采用成果已释放占用。' }}</span>
            <Button variant="outline" @click="progress">{{ ['模拟批准并完成青禾','模拟小满完成','模拟紫苏完成'][queueStep] }}</Button>
          </div>
          <div class="row demo-box" v-if="scene==='advance'">
            <span>模拟预览后目标变化</span>
            <Button v-if="!changed" variant="outline" @click="changeTarget(nextRevision)">新增提交</Button>
            <Button variant="outline" @click="changeTarget(changed?'93ad5f0':'release')">{{ changed?'恢复 main':'切换分支' }}</Button>
          </div>

          <section class="choices">
            <div class="row sec"><h2>任务成果</h2><span>{{ remote ? '已授权摘要' : '按完整成果选择' }}</span></div>
            <div class="list">
              <div v-for="t in tasks" :key="t.id" class="row choice" :class="{chosen:selection.includes(t.id) && !remote}">
                <Checkbox v-if="!remote" :model-value="selection.includes(t.id)" :disabled="!selectable(t.id)||frozen"
                  :aria-label="'选择'+t.name+'的成果'" @update:model-value="choose(t.id)"/>
                <img :src="t.pic" alt="">
                <Button variant="ghost" class="task-title" :aria-label="t.name+' · '+t.job+' · '+t.status" @click="show('task', t.id)">
                  <b>{{t.job}}</b><span>{{t.name}} · {{finished(t.id) ? 'v'+t.ver : t.time}}</span>
                </Button>
                <span v-if="finished(t.id) && !remote && !recycled(t.id)" class="stats">{{t.changes.length}} 个文件 <em>+{{t.add}}</em> <del>−{{t.del}}</del></span>
                <span class="state" :class="{done:adopted(t.id) && !recycled(t.id), off:!selectable(t.id)}">{{t.status}}</span>
                <Button variant="ghost" size="icon" :aria-label="t.name+'任务详情'" @click="show('task',t.id)"><ChevronRight/></Button>
              </div>
            </div>
          </section>

          <div v-if="!remote" class="review">
            <section class="diff">
              <div class="row sec"><h2>组合差异</h2><span>{{files.length}} {{ conflict ? '份原始差异' : '个文件' }}</span>
                <Button v-if="files.length" variant="ghost" class="link" @click="collapsed=collapsed.length ? [] : files.map((_,i)=>String(i))">{{collapsed.length?'全部展开':'全部折叠'}}</Button>
              </div>
              <div v-if="!files.length" class="empty">
                <component :is="written.some(Boolean)?CircleCheck:GitCompare"/>
                <b>{{ written.some(Boolean) ? '已写回 · 未提交' : busy ? '等待任务产出' : '尚未选择成果' }}</b>
                <p>{{ written.some(Boolean) ? '可在任务详情查阅回执。修复事项仍需按约定复验和签收。' : '选择待采用的完整成果后，在这里核对变更。' }}</p>
                <Button v-if="written.some(Boolean)" variant="outline" @click="show('task', written.findIndex(Boolean))">查看写回详情</Button>
              </div>
              <div v-if="canMerge" class="row merged"><GitMerge/>同文件的两处修改已在隔离区试合，请复验。</div>
              <div v-if="conflict" class="warning">试合冲突。以下分别展示原件，尚未合成。</div>
              <div class="patch" v-for="(f,k) in files" :key="f.name+k">
                <Button variant="ghost" class="file-head" :aria-expanded="!collapsed.includes(String(k))"
                  @click="collapsed=collapsed.includes(String(k))?collapsed.filter(x=>x!==String(k)):[...collapsed,String(k)]">
                  <component :is="collapsed.includes(String(k))?ChevronRight:ChevronDown"/><FileCode2/>
                  <code>{{f.name}}</code><span>{{f.hunks.map(h=>h.author).join(' + ')}}</span>
                </Button>
                <div v-if="!collapsed.includes(String(k))" class="code">
                  <div v-for="h in f.hunks" :key="h.author" class="hunk">
                    <div v-for="(line,i) in h.rows" :key="i" :class="{plus:line[0]==='+',minus:line[0]==='-'}">
                      <span>{{line[0] === '-' ? '' : h.line + h.rows.slice(0,i).filter(l=>l[0]!=='-').length}}</span><code>{{line}}</code>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <section class="checks">
              <div class="row sec"><h2>写回检查</h2></div>
              <div class="panel">
                <div class="row check" v-for="c in ['原检出与目标版本','变更范围与依赖','文件内容与冲突','联系人回归测试']" :key="c">
                  <component :is="verified?CircleCheck:problem && c.includes('测试')?CircleAlert:CircleDashed" :class="{pass:verified,fail:problem && c.includes('测试')}"/>
                  {{c}}<span>{{verified?'通过':problem && c.includes('测试')?(scene==='fail'?'失败':'未执行'):'待验证'}}</span>
                </div>
                <div class="message" aria-live="polite" :class="{warning:block || problem,pass:ready}">
                  <component :is="block || problem ? TriangleAlert : ShieldCheck"/>{{ conclusion }}
                </div>
                <Button variant="outline" v-if="scene==='local' && !released && includesA" @click="released=true;invalidate();note('用户已另行处理原文件，已重新预览。')">模拟用户处理完毕</Button>
                <Button variant="outline" v-if="problem && scene==='missing'" @click="released=true;invalidate();note('测试服务已恢复，待重新验证。')">模拟恢复服务</Button>
                <Button variant="outline" v-if="receiptDue && !partial" @click="partial=true;note('回查 #01 · ' + files.map((file, index) => file.name + (index===0?' 已生效':' 未生效')).join('，'))">模拟仅首个文件生效</Button>
              </div>
              <p class="hint" v-if="written.some(Boolean)">写回保持本地未提交。修复目标还需复验与签收。</p>
            </section>
          </div>
          <div v-else class="empty"><LockKeyhole/><b>请在本机办理写回和清理</b><p>{{block}}</p></div>
        </div>
        <footer class="row">
          <div v-if="!remote"><strong>已选 {{count}} 份成果</strong><small>{{ partial ? '部分生效，保留现场待处理' : receiptDue ? '回执待核对，暂停再次写入' : '写回原检出 · 不暂存、不提交、不推送' }}</small></div>
          <div v-else><strong>DSH · 仅查看</strong><small>本机路径及文件内容已隐藏</small></div>
          <Button v-if="partial" variant="outline" @click="show('log')">查看核对记录</Button>
          <Button v-else-if="receiptDue" @click="finish"><History/>核对原操作</Button>
          <Button v-else-if="!remote && ready" @click="show('confirm')">确认写回<ArrowRight/></Button>
          <Button v-else-if="!remote" :disabled="!!block || !count || !!problem" @click="check"><ListChecks/>验证组合</Button>
        </footer>
      </main>
    </div>
  </div>

  <Dialog :open="!!modal" @update:open="v=>{if (!v) modal=''}">
    <DialogContent class="sheet">
      <DialogTitle>{{title}}</DialogTitle>
      <DialogDescription>{{ ({
        task: item.name+' · '+item.status+' · '+(finished(item.id)?'v'+item.ver:'尚未产出'),
        archive: '只回收已写回、无独有内容、无活跃引用且复核安全的工作树。',
        remove: '请核对本次回收的对象和影响。取消会保留原内容。',
        confirm: '请核对所选版本。写回后为本地未提交修改。',
        log: '本轮模拟的活动记录，最近的操作在前。'
      } as Record<string,string>)[modal] }}</DialogDescription>

      <template v-if="modal==='task'">
        <div class="facts">
          <p>来源 <b>联系人体验优化 · {{item.time}}</b></p>
          <p>工程与基线 <b>scrm-frontend / main · 7c8e041</b></p>
          <p v-if="!remote">任务工作树 <b>{{item.status==='排队中'?'尚未创建':item.tree + (recycled(item.id)?' · 已回收':' · 受管')}}</b></p>
          <p v-if="finished(item.id) && !pendingReview.includes(item.id)">单项检查 <b>通过 · 不替代组合验证</b></p>
          <p v-if="written[item.id]">已核实写回 <b>v{{written[item.id]}} · 未提交</b></p>
          <p v-if="linked.includes(item.id)">关联委派 <b>等待包含上次成果的提交</b></p>
        </div>
        <div v-if="!remote && finished(item.id)">
          <p class="row"><FileCode2/>{{ recycled(item.id) ? '历史变更' : '变更文件' }}</p>
          <code class="block" v-for="f in item.changes" :key="f.file">{{f.file}}</code>
        </div>
        <p v-if="!remote">{{ noCleanup ? block : reason(item.id) }}</p>
        <p v-else>{{block}}</p>
        <div class="row modal-actions" v-if="!remote && !noCleanup">
          <Button v-if="!recycled(item.id)" variant="outline" :disabled="protectedTree(item.id)" @click="show('remove')"><Trash2/>手动回收</Button>
          <Button v-if="item.id===0 && adopted(0) && !recycled(0) && !protectedTree(0) && version===1 && scene==='normal'" @click="revise">模拟继续修正</Button>
          <Button v-if="recycled(item.id) && written[item.id] && !linked.includes(item.id)" @click="newTask">新建关联委派</Button>
        </div>
      </template>

      <template v-else-if="modal==='confirm'">
        <div class="facts">
          <p>原检出 <b>~/Projects/scrm-frontend</b></p>
          <p>目标 <b>main @ {{target}}</b></p>
          <p>组合 <b>{{combo}}</b></p>
          <p>差异 <b>{{files.length}} 个文件 · {{version===2 && includesA?'含青禾 v2 增量':'必要检查通过'}}</b></p>
        </div>
        <div><code class="block" v-for="f in files" :key="f.name">{{f.name}}</code></div>
        <p class="row"><ShieldCheck/>独占写入前再次核对。不会暂存、提交或推送。</p>
        <Button v-if="scene==='advance'" variant="outline" @click="changeTarget(nextRevision)">模拟确认时分支前进</Button>
        <div class="row modal-actions"><Button variant="outline" @click="modal=''">取消</Button><Button @click="apply">写回原检出</Button></div>
      </template>

      <template v-else-if="modal==='archive'">
        <div class="facts"><p v-for="t in tasks" :key="t.id">{{t.name}} · {{t.tree}}<b>{{adopted(t.id)&&!recycled(t.id)&&!protectedTree(t.id)?'将回收 · ':''}}{{reason(t.id)}}</b></p></div>
        <p>会话归档后可查历史。已回收任务若要续改，需新建关联委派。</p>
        <div class="row modal-actions"><Button variant="outline" @click="modal=''">取消</Button><Button @click="archive">确认归档</Button></div>
      </template>

      <template v-else-if="modal==='remove'">
        <div class="facts">
          <p>{{item.tree}} · {{item.name}}<b>{{item.job}} v{{item.ver}}</b></p>
          <p>复核 <b>归属明确 · 已退出 · 无活跃引用</b></p>
          <p v-for="f in item.changes" :key="f.file"><code>{{f.file}}</code><b>{{adopted(item.id)?'写回保留':'独有内容'}}</b></p>
        </div>
        <p>保留历史及已有写回。回收后不能在原树续改。</p>
        <label class="row warning" v-if="!adopted(item.id)"><Checkbox :model-value="discard" @update:model-value="v=>discard=v===true"/>我确认放弃这份尚未写回的独有成果</label>
        <div class="row modal-actions"><Button variant="outline" @click="modal=''">取消</Button><Button variant="destructive" :disabled="!adopted(item.id)&&!discard" @click="cleanup">确认回收</Button></div>
        <Button variant="outline" :disabled="!adopted(item.id)&&!discard" @click="changedDuringCleanup">模拟确认后新增文件</Button>
      </template>

      <template v-else-if="modal==='log'">
        <ol class="timeline">
          <li v-for="(entry,i) in log" :key="i">{{entry}}</li>
          <li v-for="t in [...tasks].reverse()" :key="t.tree">{{t.time}} · {{t.name}}接受委派 · {{t.job}}</li>
        </ol>
      </template>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import {
  Archive, ArrowLeft, ArrowUp, ArrowUpRight, BookOpen, Check, ChevronRight, CircleAlert,
  ClipboardCheck, FileText, FolderGit2, FolderOpen, GitBranch, History, Layers, Link2,
  LayoutDashboard, PanelLeftClose, PanelLeftOpen, Sparkles, PanelsTopLeft,
  ListChecks, LockKeyhole, MessageSquareText, Paperclip, ShieldCheck,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import FeltIcon from '../../2026-12-02-spec-issue-lifecycle/src/FeltIcon.vue'
import WorkbenchHome from './WorkbenchHome.vue'
import SpecDetail from './SpecDetail.vue'
import { originalDraft, sample, scenarios, useDemo, type Screen } from './demo'

const { state, scenario, currentBranch, selectedMaterials, blockedReason, choose, reset, openSession, send, reconcile } = useDemo()
const heading = ref<HTMLElement>()
const expanded = ref(false)
const connectionOpen = ref(false)
const historyOpen = ref(window.matchMedia('(min-width: 1000px)').matches)
const navigation = [
  { screen:'workbench', label:'工作台', icon:LayoutDashboard },
  { screen:'projects', label:'产品与工程', icon:FolderGit2 },
  { screen:'specs', label:'规格管理', icon:ListChecks },
  { screen:'session', label:'AI Agent', icon:Sparkles },
  { screen:'recovery', label:'原工作台恢复', icon:Archive },
] as const
const activeNav = computed(() => state.value.screen === 'spec' ? 'specs' : state.value.screen)
function navigate(screen: Screen) {
  if (screen === 'session') openSession()
  else state.value.screen = screen
}
const originalDraftLabel = computed(() =>
  state.value.legacyDraft ? '上版演练（来源待核对）' : originalDraft.spec + ' ' + originalDraft.title,
)
const editing = computed(() => state.value.mode === 'edit')
const status = computed(() => ({
  none: '尚未开始', draft: '未发送', pending: '结果待核对', complete: '已核对',
})[state.value.phase])
const titleByScreen: Record<Screen, string> = {
  workbench: '工作台', projects: '产品与工程', specs: '规格管理',
  spec: sample.name, session: '核对交付清单', recovery: '原工作台恢复',
}
watch(() => [state.value.screen, state.value.phase, scenario.value], async () => {
  await nextTick()
  heading.value?.focus({ preventScroll: true })
})

function switchScenario(value: unknown) {
  const item = scenarios.find(option => option.id === value)
  if (item) choose(item.id)
}
</script>

<template>
  <div v-if="!scenario" class="invalid">
    <CircleAlert :size="30" /><h1>找不到这个演练场景</h1>
    <p>请使用已有场景入口。</p>
    <Button @click="choose('standard')">进入正常办理</Button>
  </div>
  <div v-else class="app-shell" :class="{ expanded, 'native-session':state.screen === 'session' }">
    <a class="skip" href="#main-content" @click.prevent="heading?.focus()">跳到当前内容</a>
    <header class="hostbar">
      <span class="dsh-name"><Layers aria-hidden="true" />DeepSeek Harness</span>
      <span class="host-scope">{{ sample.home }}</span>
      <nav aria-label="DSH 宿主入口">
        <Button variant="ghost" :aria-current="state.screen !== 'session' ? 'location' : undefined" @click="navigate('workbench')"><PanelsTopLeft />YSS 工作台</Button>
        <Button v-if="state.phase !== 'none'" variant="ghost" :aria-current="state.screen === 'session' ? 'location' : undefined" @click="openSession"><MessageSquareText />原生会话</Button>
      </nav>
    </header>
    <nav class="workbench-rail" aria-label="工作台主导航">
      <span class="y-mark" aria-label="YSS">Y</span>
      <Button v-for="item in navigation" :key="item.screen" variant="ghost" class="rail-link" :title="item.label" :aria-label="item.label" :aria-current="activeNav === item.screen ? 'page' : undefined" :disabled="!state.connected && ['session','projects','specs'].includes(item.screen)" @click="navigate(item.screen)">
        <component :is="item.icon" :stroke-width="1.7" /><span>{{ item.label }}</span>
      </Button>
      <Button variant="ghost" class="rail-link rail-toggle" :aria-label="expanded ? '收起主导航' : '展开主导航'" :title="expanded ? '收起主导航' : '展开主导航'" :aria-expanded="expanded" @click="expanded = !expanded"><component :is="expanded ? PanelLeftClose : PanelLeftOpen" /><span>收起导航</span></Button>
    </nav>
    <aside class="project-rail" aria-label="工程栏">
      <span>工程</span><Button v-if="state.connected" variant="ghost" class="project-shortcut" :aria-label="'查看工程 '+sample.project" :title="sample.project" @click="navigate('projects')"><FeltIcon kind="spec" :size="40" /></Button>
    </aside>
    <div class="window">
      <main id="main-content">
        <header class="page-head">
          <div>
            <nav v-if="state.screen === 'spec'" class="breadcrumbs" aria-label="面包屑">
              <Button variant="link" @click="navigate('workbench')">工作台</Button><span>/</span><Button variant="link" @click="navigate('specs')">规格管理</Button><span>/</span><strong>{{ sample.spec }}</strong>
            </nav>
            <div v-else class="page-context"><span class="brand-y">Y</span><b>YSS</b><i></i><span>{{ state.screen === 'session' ? 'DSH 原生会话' : '本机工作台' }}</span></div>
            <h1 ref="heading" tabindex="-1">{{ titleByScreen[state.screen] }}</h1>
            <div v-if="state.screen === 'spec'" class="meta-line"><span class="status-chip">已采用 {{ sample.version }}</span><span>{{ sample.project }}</span><code>docs/spec/export-checklist.md</code><span>Spec 绑定检出 <code>{{ sample.branch }}</code></span><span>当前实际检出 <code>{{ currentBranch }}</code></span></div>
            <p v-else class="meta-line">{{ sample.home }} · {{ state.connected ? sample.project : '原工作台未连接' }}</p>
          </div>
          <div class="header-actions" v-if="state.screen === 'workbench'"><Button variant="ghost" aria-controls="connection-details" :aria-expanded="connectionOpen" @click="connectionOpen = !connectionOpen"><span class="connection-dot" :class="{ disconnected:!state.connected }"></span>{{ state.connected ? '本机已连接' : '未连接' }}</Button><Button v-if="state.connected" variant="outline" @click="navigate('projects')">工程管理</Button><Button v-if="state.connected" variant="outline" @click="navigate('specs')">全部规格<ArrowUpRight /></Button></div>
          <Button v-if="state.screen === 'spec'" variant="outline" class="session-entry" @click="openSession"><Sparkles />{{ state.phase === 'none' ? '在 DSH 中继续' : '返回原会话' }}</Button>
          <Button v-if="state.screen === 'session'" variant="outline" @click="navigate('spec')"><ArrowLeft />查看关联 Spec</Button>
        </header>
        <section v-if="connectionOpen && state.screen === 'workbench'" id="connection-details" class="panel connection-details">
          <h2>插件与连接</h2><dl class="summary-facts"><div><dt>安装来源</dt><dd>YSS 生态试点 · macOS Apple 芯片</dd></div><div><dt>DSH 插件</dt><dd>已启用</dd></div><div><dt>本机服务</dt><dd>{{ state.connected ? '已连接原工作台' : '未连接' }}</dd></div></dl>
        </section>
        <div class="layout" :class="{ 'full-width':['spec','workbench','specs','projects'].includes(state.screen), 'session-layout':state.screen === 'session', 'history-open':historyOpen }">
          <aside v-if="state.screen === 'session'" class="history-pane">
            <Button variant="ghost" class="history-trigger" :aria-expanded="historyOpen" title="会话列表" aria-label="会话列表" @click="historyOpen = !historyOpen"><History /><span>会话列表</span></Button>
            <div v-if="historyOpen" class="history-item"><strong>核对交付清单</strong><small>{{ sample.spec }} · {{ status }}</small></div>
          </aside>
          <div class="primary-col">
            <template v-if="state.screen === 'workbench'">
              <WorkbenchHome v-if="state.connected" :state="state" @navigate="navigate" />
              <section v-else class="card offline"><h2><CircleAlert />原工作台未连接</h2><p>DSH 插件已启用。本机服务尚未连回原数据目录。</p><div class="header-actions"><Button @click="state.connected = true">模拟接回原服务</Button><Button variant="outline" @click="navigate('recovery')">查看恢复入口</Button></div></section>
            </template>
            <section v-else-if="state.screen === 'projects'" class="panel document">
              <h2>产品 Home</h2><p>{{ sample.home }}</p>
              <div class="project-row"><FeltIcon kind="spec" :size="40" /><div><strong>{{ sample.project }}</strong><small>{{ sample.folder }}</small></div><Button variant="outline" @click="navigate('specs')">查看关联规格</Button></div>
              <dl class="branch-pair"><dt>Spec 绑定检出</dt><dd><code>{{ sample.branch }}</code></dd>
                <dt>当前实际检出</dt><dd><code>{{ currentBranch }}</code></dd></dl>
            </section>
            <section v-else-if="state.screen === 'specs'" class="panel document">
              <h2>规格</h2><div class="project-row"><FeltIcon kind="spec" :size="32" /><div><strong>{{ sample.name }}</strong><small>{{ sample.spec }} · {{ sample.version }} · {{ sample.project }}</small></div><Button variant="outline" @click="navigate('spec')">打开 Spec<ChevronRight /></Button></div>
            </section>
            <SpecDetail v-else-if="state.screen === 'spec'" :state="state" @session="openSession" />
            <template v-else-if="state.screen === 'session'">
              <div v-if="state.phase === 'draft'" class="chat-draft">
              <div class="chat-origin"><FeltIcon kind="workspace" :size="32" /><div><strong>DSH 原生会话</strong><small>{{ sample.session }} · 草稿尚未发送</small></div></div>
              <section v-if="scenario === 'draft' || scenario === 'privacy'" class="card original-draft" aria-label="保留的原草稿">
                <h2><History />原草稿 · {{ originalDraftLabel }}</h2>
                <p>{{ state.originalDraftText }}</p>
                <span class="chip"><Paperclip />{{ originalDraft.attachment }}</span>
                <Button v-if="scenario === 'draft'" variant="outline" size="sm" :aria-pressed="state.reviewAttachmentSelected"
                  @click="state.reviewAttachmentSelected = !state.reviewAttachmentSelected">
                  {{ state.reviewAttachmentSelected ? '从本轮移除附件' : '将附件加入本轮' }}
                </Button>
              </section>
              <section class="card compose">
                <div class="card-heading"><h2><MessageSquareText />会话草稿</h2><span class="tag">{{ status }}</span></div>
                <h3>本轮授权</h3>
                <div class="choices" role="group" aria-label="本轮授权">
                  <Button variant="outline" :aria-pressed="!editing" @click="state.mode = 'read'"><BookOpen />只读核对</Button>
                  <Button variant="outline" :aria-pressed="editing" @click="state.mode = 'edit'"><FileText />编辑指定文件</Button>
                </div>
                <p class="scope-note">{{ editing ? '允许编辑 ' + sample.target : '仅核对所选资料，工程文件保持原样。' }}</p>
                <div class="disclosure"><ShieldCheck /><div><strong>发送范围</strong><p>{{ scenario === 'privacy' ? '模型请求及附带日志范围尚待核实。' : '演练使用脱敏资料。发送本轮指令、所选材料和目标检出。' }}</p></div></div>
                <div v-if="blockedReason" role="status" class="notice"><CircleAlert /><span>{{ blockedReason }}</span></div>
                <Label for="instruction">本轮指令</Label>
                <Textarea id="instruction" v-model="state.text" :rows="3" />
                <h3 v-if="scenario === 'draft'">本轮发送材料 · {{ sample.spec }}</h3>
                <div class="materials" aria-label="本轮发送材料" aria-live="polite">
                  <span v-for="material in selectedMaterials" :key="material" class="chip"><FileText />{{ material }}</span>
                  <span v-if="!selectedMaterials.length" class="subtle">尚未选择材料</span>
                  <Button v-if="!state.attached" variant="outline" size="sm" @click="state.attached = true"><Link2 />附加所选 Spec</Button>
                </div>
                <div class="actions">
                  <Button variant="ghost" @click="state.screen = 'spec'"><ArrowLeft />返回 Spec</Button>
                  <Button :disabled="!!blockedReason" @click="send">发送本轮<ArrowUp /></Button>
                </div>
              </section>
              </div>
              <section v-else class="card receipt" aria-live="polite">
                <div class="card-heading"><h2><ClipboardCheck />本轮执行记录</h2><span class="tag" :class="{ amber: state.phase === 'pending' }">{{ status }}</span></div>
                <div class="sent"><small>已发送的指令</small><p>{{ state.text }}</p></div>
                <div v-if="scenario === 'draft'" class="sent-materials" aria-label="本轮已发送材料">
                  <small>本轮已发送材料（模拟）</small><ul><li v-for="material in selectedMaterials" :key="material">{{ material }}</li></ul>
                </div>
                <details v-if="scenario === 'draft'" class="original-draft"><summary>查看保留的原草稿 · {{ originalDraftLabel }}</summary>
                  <p>{{ state.originalDraftText }}</p><span class="chip"><Paperclip />{{ originalDraft.attachment }}</span>
                </details>
                <div v-if="state.phase === 'pending'" class="pending">
                  <h3>提交结果待核对</h3>
                  <p>连接在受理后断开。先核对原轮回执，再确定已有的文件结果。</p>
                  <Button variant="outline" @click="reconcile"><History />核对原轮回执</Button>
                </div>
                <div v-else>
                  <div class="verified"><Check /><strong>{{ editing ? '已核对 1 处文件写入' : '只读核对完成，0 处文件写入' }}</strong></div>
                  <p v-if="!editing">脱敏样例中的导出说明尚未写明勾选范围。</p>
                  <div v-else class="diff"><div><FileText />{{ sample.target }}</div><code class="removed">− 导出列表中的交付项。</code><code class="added">+ 仅导出当前已勾选的交付项。</code></div>
                  <div class="receipt-meta"><span>模拟回执</span><code>{{ sample.receipt }}</code><span>采用版本</span><code>{{ sample.version }}</code></div>
                </div>
                <div class="actions"><Button variant="outline" @click="state.screen = 'spec'"><ArrowLeft />返回关联 Spec</Button></div>
              </section>
            </template>

            <template v-else>
              <section v-if="!state.connected" class="card offline">
                <h2><Archive />从旧入口取回</h2>
                <p>先在旧桌面核对原数据目录和在途作业。回到工作台，接回同一服务后可查看资料清单。</p>
                <Button variant="outline" @click="state.screen = 'workbench'"><ArrowLeft />返回工作台</Button>
              </section>
              <section v-else class="card recovery">
                <h2><Archive />已找到的旧资料</h2>
                <dl class="inventory">
                  <div><dt>原工作台</dt><dd>Atlas · 自选数据目录</dd></div>
                  <div><dt>已采用的 Spec</dt><dd>{{ sample.spec }} · {{ sample.name }} · {{ sample.version }}</dd></div>
                  <div><dt>原作业 J-031</dt><dd>中断，需从原记录核对</dd></div>
                  <div><dt>原队列</dt><dd>1 项，保持暂停</dd></div>
                  <div><dt>Bot 草稿</dt><dd>1 份，仅旧客户端可读</dd></div>
                </dl>
                <div class="actions"><Button variant="outline" @click="state.recoveryDetail = !state.recoveryDetail">{{ state.recoveryDetail ? '收起取回说明' : '查看草稿取回方式' }}</Button><Button @click="state.screen = 'spec'">打开原 Spec<ArrowUpRight /></Button></div>
                <p v-if="state.recoveryDetail" class="notice" role="status">从旧桌面的 Bot 频道打开未发送草稿，保存到你选择的位置后核对内容。恢复资料期间，队列保持暂停。</p>
              </section>
            </template>
          </div>
          <aside v-if="state.screen === 'session' || state.screen === 'recovery'" class="context" aria-label="YSS 上下文">
            <section v-if="!state.connected" class="card context-card">
              <h2><Link2 />插件与连接</h2>
              <dl class="facts"><div><dt>安装来源</dt><dd>YSS 生态试点</dd></div><div><dt>DSH 插件</dt><dd>已启用</dd></div><div><dt>本机服务</dt><dd>{{ state.connected ? '已连接原工作台' : '未连接' }}</dd></div></dl>
            </section>
            <section v-if="state.connected" class="card context-card">
              <div class="card-heading"><h2><FolderGit2 />工程上下文</h2></div>
              <dl class="facts"><div><dt>产品 Home</dt><dd>{{ sample.home }}</dd></div><div><dt>目标工程</dt><dd>{{ sample.project }}</dd></div></dl>
              <div class="checkout"><span><FolderOpen />{{ sample.folder }}</span><span><GitBranch />Spec 绑定检出 <code>{{ sample.branch }}</code></span><span><GitBranch />当前实际检出 <code>{{ currentBranch }}</code></span></div>
              <div v-if="state.checked" class="binding"><ShieldCheck />检出已核对</div>
              <div v-else class="mismatch"><strong>检出不一致</strong><p>当前分支 {{ currentBranch }}，与所选 Spec 的 {{ sample.branch }} 不符。</p><Button size="sm" variant="outline" @click="state.checked = true">模拟返回原检出并核对</Button></div>
            </section>
            <section v-if="state.connected" class="card context-card">
              <h2><Link2 />本轮关联</h2>
              <dl class="facts"><div><dt>Spec</dt><dd><code>{{ sample.spec }} / {{ sample.version }}</code></dd></div><div><dt>会话</dt><dd>{{ state.phase === 'none' ? '尚未创建' : sample.session }}</dd></div><div><dt>状态</dt><dd>{{ status }}</dd></div></dl>
              
            </section>
            <p class="local-note"><LockKeyhole />仅使用演练数据</p>
          </aside>
        </div>
        <footer class="demo-footer"><span>工作台原型 · 本机演练</span><div>
          <Label for="scenario-select">模拟场景</Label>
          <Select :model-value="scenario" @update:model-value="switchScenario"><SelectTrigger id="scenario-select" aria-label="模拟场景"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem v-for="item in scenarios" :key="item.id" :value="item.id">{{ item.label }}</SelectItem></SelectContent>
          </Select>
          <Button variant="ghost" aria-label="重置当前演练" @click="reset">重置</Button>
        </div></footer>
      </main>
    </div>
  </div>
</template>

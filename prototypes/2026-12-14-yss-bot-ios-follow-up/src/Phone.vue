<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Button } from './components/ui/button'
import { Label } from './components/ui/label'
import { Textarea } from './components/ui/textarea'
import {
  Inbox,
  MessagesSquare,
  Layers,
  Monitor,
  Signal,
  BatteryFull,
  LockKeyhole,
  ChevronLeft,
  ChevronRight,
  Check,
  Star,
  FileSearch,
  ArrowUpRight,
  CircleCheck,
  WifiOff,
  Bell,
  CloudUpload,
  ShieldCheck,
  Bookmark,
  TriangleAlert,
  MessageSquareText,
  RefreshCcw,
} from '@lucide/vue'
import {
  brand,
  qa,
  dev,
  audit,
  s,
  open,
  mine,
  connected,
  pending,
  reply,
  choices,
  phase,
  unlock,
  stale,
  evidence,
  save,
  quote,
  tests,
  pushText,
  gateway,
  start,
  stop,
  fresh,
  toggleNetwork,
  say,
  type Page,
} from './demo'
const tabs = [
  ['inbox', '收件箱', Inbox],
  ['chats', '会话', MessagesSquare],
  ['tasks', '任务', Layers],
  ['diagnostics', '主机', Monitor],
] as const
const titles: Record<Page, string> = {
  inbox: '收件箱',
  answer: '答复测试助手',
  receipt: '原通知',
  lock: '',
  results: '本轮成果',
  mark: '回电脑核对',
  saved: '个人续办',
  diagnostics: '主机',
  upload: '发送截图',
  tasks: '任务',
  chats: '会话',
  other: '联系人去重',
  held: '授权挂起',
  format: '导出格式',
  verify: '提交待核实',
  draft: '原话题草稿',
  missing: '无法核对',
}
const deep = computed(() => !tabs.some((t) => t[0] === s.page))
const panel = ref<HTMLElement>()
watch(
  () => s.page,
  async () => {
    await nextTick()
    panel.value?.focus({ preventScroll: true })
  },
)
function mainTask() {
  if (s.uncertain) open('verify')
  else if (s.second) open('format')
  else if (s.ended) open('results')
  else open(s.answer ? 'receipt' : 'answer')
}
function back() {
  if (s.page === 'draft' || s.page === 'mark') open('results')
  else open('inbox')
}
function follow() {
  if (!connected.value) return
  s.followed = !s.followed
  s.read = true
  say(s.followed ? '已关注当前事项，仅此手机生效' : '已取消关注，待答提醒保留')
}
</script>
<template>
  <section class="iphone" :class="{ locked: s.page === 'lock' }" aria-label="iPhone">
    <div class="status row">
      <b>9:41</b><i class="island" /><span class="row"
        ><Signal v-if="s.online" /><WifiOff v-else />{{ s.online ? '5G' : '' }}<BatteryFull
      /></span>
    </div>
    <div v-if="s.page === 'lock'" class="lock">
      <LockKeyhole />
      <p>12 月 14 日 星期一</p>
      <strong>09:41</strong>
      <Button class="banner" variant="ghost" @click="unlock">
        <img :src="brand" alt="" /><span
          ><b>YSS Bot</b
          ><span>{{ s.alert === 'test' ? '有一条测试提醒' : '有一项工作需要你查看' }}</span></span
        ><small>现在</small>
      </Button>
      <p class="swipe">轻点提醒模拟解锁</p>
    </div>
    <template v-else>
      <div class="phone-head row" v-if="deep">
        <Button variant="ghost" aria-label="返回" @click="back"><ChevronLeft /></Button
        ><b>{{ titles[s.page] }}</b
        ><span class="endcap" />
      </div>
      <article ref="panel" tabindex="-1" class="phonebody" :key="s.page">
        <div v-if="!deep" class="row page-title">
          <h2>{{ titles[s.page] }}</h2>
          <span class="spacer" /><Button
            variant="ghost"
            aria-label="手机通知设置"
            class="square"
            @click="open('diagnostics')"
            ><Bell
          /></Button>
        </div>
        <template v-if="s.page === 'missing'">
          <div class="box stack">
            <TriangleAlert /><strong>{{ s.revoked ? '已撤销这台设备' : '暂时无法核对原通知' }}</strong>
            <p>
              {{ s.revoked ? '已清理个人资料。另一部手机仍可使用。' : '请核对主机、设备订阅和网络连接。' }}
            </p>
            <Button v-if="!s.revoked" class="soft" :disabled="!connected" @click="unlock"
              >重新核对原通知</Button
            >
          </div>
        </template>
        <template v-else>
          <p v-if="!s.online" class="warn"><WifiOff />离线 · 上次同步 09:39</p>
          <p v-if="deep && s.page !== 'upload'" class="eyebrow">办公室 Mac · 8F2A　/　客户管理</p>
          <template v-if="s.page === 'inbox'">
            <div class="segment hosts">
              <Button variant="ghost" :aria-pressed="!s.filter" @click="s.filter = false">全部主机</Button
              ><Button variant="ghost" :aria-pressed="s.filter" @click="s.filter = true">办公室 Mac</Button>
            </div>
            <template v-if="pending && !s.uncertain">
              <h3>待我处理 <em>1</em></h3>
              <Button variant="ghost" class="task" @click="mainTask"
                ><img :src="qa" alt="" /><span
                  ><b>{{ s.second ? '选择导出格式' : '导出哪些记录？' }}</b
                  ><small>测试助手 · 导出功能验证</small></span
                ><span class="label">待答</span><ChevronRight
              /></Button>
            </template>
            <template v-if="s.uncertain || s.uploadPending">
              <h3>提交待核实 <em>1</em></h3>
              <Button variant="ghost" class="task" @click="open(s.uncertain ? 'verify' : 'upload')"
                ><RefreshCcw /><span
                  ><b>{{ s.uncertain ? '导出范围答复' : '截图核对' }}</b
                  ><small>只查询原请求</small></span
                ><ChevronRight
              /></Button>
            </template>
            <template v-if="fresh || (s.scene === 0 && mine && !s.otherSeen)">
              <h3>
                关注事项有变化 <em>{{ Number(fresh) + Number(s.scene === 0 && mine && !s.otherSeen) }}</em>
              </h3>
              <Button v-if="fresh" variant="ghost" class="task" @click="open('results')"
                ><img :src="qa" alt="" /><span
                  ><b>导出功能验证</b><small>{{ phase }} · 版本 {{ s.version }}</small></span
                ><Star class="star" /><ChevronRight
              /></Button>
              <Button
                v-if="s.scene === 0 && mine && !s.otherSeen"
                variant="ghost"
                class="task"
                @click="open('other')"
                ><img :src="dev" alt="" /><span
                  ><b>联系人去重</b><small>开发助手 · 规则比对有进展</small></span
                ><Star class="star" /><ChevronRight
              /></Button>
            </template>
            <template v-if="mine && s.mark && !s.mark.checked"
              ><h3>待回电脑 <em>1</em></h3>
              <Button variant="ghost" class="task" @click="open('saved')"
                ><Bookmark /><span
                  ><b>{{ evidence[s.mark.index][1] }}</b
                  ><small>{{
                    !s.mark.synced ? '仅存手机' : s.mark.opened ? '桌面已打开' : '待桌面核对'
                  }}</small></span
                ><ChevronRight /></Button
            ></template>
            <template v-if="s.answer && !s.uncertain && !s.second && !fresh"
              ><h3>{{ s.ended ? '近期结果' : '进行中' }}</h3>
              <Button variant="ghost" class="task" @click="mainTask"
                ><img :src="qa" alt="" /><span
                  ><b>导出功能验证</b><small>{{ phase }}</small></span
                ><ChevronRight /></Button
            ></template>
            <template v-if="s.scene === 4"
              ><Button variant="ghost" class="task" @click="open('upload')"
                ><CloudUpload /><span
                  ><b>发送截图</b><small>{{ s.uploaded ? '已受理' : '查看上传情况' }}</small></span
                ><ChevronRight /></Button
            ></template>
            <template v-if="!s.filter"
              ><h3>主机同步</h3>
              <div class="box stack hostbox">
                <p class="row">
                  <i :class="s.online ? 'online-dot' : 'off-dot'" />办公室 Mac<span class="spacer" /><small>{{
                    s.online ? '已同步' : '待同步'
                  }}</small>
                </p>
                <p class="row">
                  <i class="off-dot" />家中 Mac<span class="spacer" /><small>离线 · 上次 08:16</small>
                </p>
              </div></template
            >
            <p v-if="s.device" class="muted">手机 B · 独立关注与查看记录</p>
          </template>
          <template v-else-if="s.page === 'answer'">
            <div v-if="s.answer" class="box stack">
              <b>原问题已由 {{ s.by }} 答复</b>
              <p>当前选择未提交，请核对原回执。</p>
              <Button class="soft" @click="open('receipt')">查看原回执</Button>
            </div>
            <template v-else>
              <div class="box stack">
                <div class="agent row"><img :src="qa" alt="" />导出功能验证</div>
                <strong>导出哪些记录？</strong>
                <p>共有 128 条记录，已勾选 12 条。</p>
                <Button
                  variant="ghost"
                  class="choice"
                  v-for="(option, i) in choices"
                  :key="option"
                  :aria-pressed="s.choice === i"
                  @click="s.choice = i"
                  >{{ option }}<Check v-if="s.choice === i"
                /></Button>
                <Button class="primary" :disabled="!connected" @click="reply()">确认答复</Button>
              </div>
              <Button variant="ghost" class="link" @click="follow" :disabled="!connected"
                ><Star :class="{ star: s.followed && mine }" />{{
                  s.followed ? '取消关注本事项' : '关注本事项'
                }}</Button
              ></template
            >
          </template>
          <template v-else-if="s.page === 'verify'">
            <div class="box stack">
              <RefreshCcw /><strong>答复结果待核实</strong>
              <p>已保留原稿。恢复连接后只查原请求。</p>
              <Button
                class="primary"
                @click="() => { if (!s.online) toggleNetwork(); s.uncertain = false; open('receipt') }"
                >{{ s.online ? '查询原请求' : '恢复连接并核对' }}</Button
              >
            </div></template
          >
          <template v-else-if="s.page === 'receipt'">
            <div class="box stack">
              <p class="good"><CircleCheck />已答复 · 只读</p>
              <strong>导出哪些记录？</strong>
              <p>{{ s.answer }}</p>
              <small>来源 {{ s.by }} · 主机受理 1 次</small>
              <p v-if="s.second">同一轮另有待答，请从收件箱查看。</p>
            </div>
            <Button v-if="s.ended" class="primary wide" @click="open('results')">查看本轮成果</Button>
            <Button v-else class="soft wide" @click="open('inbox')">返回收件箱</Button>
          </template>
          <template v-else-if="s.page === 'held'">
            <div class="box stack">
              <b>交付授权 v2 已挂起</b><p>追加预算超出现有授权，请在桌面核对。</p>
              <small>客户管理 / 导出功能验证</small>
            </div>
          </template>
          <template v-else-if="s.page === 'format'">
            <div class="box stack">
              <b>导出格式 · 新问题</b>
              <p>{{ s.second ? '请回 Mac 选择导出格式，原范围答复保留。' : '已由 Mac 选择 CSV，原范围答复保留。' }}</p>
              <small>客户管理 / 导出功能验证</small>
            </div>
          </template>
          <template v-else-if="s.page === 'results'">
            <div class="row between">
              <strong>导出功能验证</strong
              ><Button variant="ghost" class="link" :disabled="!connected" @click="follow"
                ><Star :class="{ star: s.followed && mine }" />{{
                  s.device ? '另一设备' : s.followed ? '已关注' : '关注'
                }}</Button
              >
            </div>
            <p class="muted">
              v{{ s.version }} ·
              {{ s.failed ? '执行超时中断，已保留 3 项结果' : '本轮完成 · 3 项通过，1 项失败' }}
            </p>
            <p v-if="!s.failed" class="muted">未覆盖跨日导出 · 工作树未写回</p>
            <h3>选择证据</h3>
            <div class="list">
              <Button
                variant="ghost"
                v-for="([type, title], i) in evidence"
                :key="type"
                class="choice"
                :aria-pressed="s.selected === i"
                @click="s.selected = i"
                ><span
                  ><small>{{ type }}</small
                  >{{ title }}</span
                ><Check v-if="s.selected === i"
              /></Button>
            </div>
            <p class="finding">{{ evidence[s.selected][2] }}</p>
            <template v-if="mine"
              ><Button
                v-if="!s.mark || stale"
                class="primary wide"
                @click="() => { s.note = ''; open('mark') }"
                ><Bookmark />标记回电脑核对</Button
              >
              <Button v-else class="primary wide" @click="open('saved')">查看续办结果</Button>
              <Button class="soft wide" @click="quote"
                ><MessageSquareText />引用到原话题草稿</Button
              ></template
            >
          </template>
          <template v-else-if="s.page === 'draft'">
            <div class="box stack">
              <Label for="draft">仅存于原话题 · 未发送</Label><Textarea id="draft" v-model="s.draft" /><Button
                class="primary"
                @click="open('results')"
                >保留草稿</Button
              >
            </div>
          </template>
          <template v-else-if="s.page === 'mark'">
            <div class="box stack">
              <small>导出功能验证 · v{{ s.editingVersion }}</small
              ><b>{{ evidence[s.selected][1] }}</b>
              <p>{{ evidence[s.selected][2] }}</p>
              <Label for="note">个人备注</Label
              ><Textarea id="note" v-model="s.note" placeholder="例如，复核十万行导出耗时" />
              <p class="muted">仅此手机和原 Mac 可见，不会发给助手。</p>
              <p v-if="s.editingVersion !== s.version" class="warn">原版已更新，请返回重新核对证据。</p>
              <Button class="primary" :disabled="s.editingVersion !== s.version" @click="save">{{
                s.online ? '确认同步到 Mac' : '仅存本机'
              }}</Button
              ><Button variant="ghost" @click="open('results')">取消</Button>
            </div>
          </template>
          <template v-else-if="s.page === 'saved' && s.mark && mine">
            <div class="box stack">
              <Bookmark /><b>{{ evidence[s.mark.index][1] }} · v{{ s.mark.version }}</b>
              <p class="memo">{{ s.mark.note || '未附备注' }}</p>
              <p :class="stale ? 'warn' : 'good'">
                {{
                  stale
                    ? '成果已换版，原标记不会套用'
                    : !s.mark.synced
                      ? '仅存本机，待确认同步'
                      : s.mark.checked
                        ? '个人已核对'
                        : s.mark.opened
                          ? '桌面已打开'
                          : '已同步，待回电脑'
                }}
              </p>
              <p>工作树未写回 · 尚未签收</p>
              <Button
                v-if="!s.mark.synced && !stale"
                class="primary"
                :disabled="!connected"
                @click="s.mark.synced = true"
                >确认同步到 Mac</Button
              >
              <Button class="soft" @click="open('results')">{{
                stale ? '重新选择证据' : '查看本轮成果'
              }}</Button>
            </div>
          </template>
          <template v-else-if="s.page === 'diagnostics'">
            <h3>办公室 Mac · 通知诊断</h3>
            <p v-if="s.device" class="muted">手机 B 独立管理订阅。</p>
            <template v-else>
              <div class="box stack">
                <div class="kv"><span>渠道</span>{{ gateway[s.provider] }}</div>
                <div class="kv"><span>系统许可</span>{{ s.permit ? '允许' : '未允许' }}</div>
                <div class="kv"><span>设备注册</span>{{ s.registered ? '已注册' : '未注册' }}</div>
                <div class="kv"><span>主机订阅</span>{{ s.subscribed ? '已绑定' : '未绑定' }}</div>
                <div class="kv">
                  <span>网关</span
                  >{{ !s.provider ? '未配置' : s.unreachable ? '不可达' : s.test ? '已受理' : '待测试' }}
                </div>
                <div class="kv"><span>Apple 受理</span>{{ s.test >= 2 ? '已确认' : '未知' }}</div>
                <p class="hintline">
                  {{ s.revoked ? '已撤销' : s.device ? '请使用手机 A 演练测试' : pushText }}
                </p>
                <Button
                  class="primary"
                  :disabled="!connected || !s.provider || !s.permit || !s.registered || s.unreachable"
                  @click="() => { s.subscribed = !s.subscribed; s.test = 0 }"
                  >{{ s.subscribed ? '关闭此主机通知' : '订阅此主机提醒' }}</Button
                >
                <p class="muted">{{ s.subscribed ? '待处理与关注结果' : '前台同步继续可用' }}</p>
              </div>
              <Button
                class="soft wide"
                :disabled="!mine"
                @click="() => { s.permit = !s.permit; s.subscribed = false; s.test = 0 }"
                >{{ s.permit ? '模拟拒绝系统通知' : '恢复系统许可' }}</Button
              >
              <Button
                class="soft wide"
                :disabled="!mine"
                @click="() => { s.registered = !s.registered; s.subscribed = false; s.test = 0 }"
                >{{ s.registered ? '模拟令牌失效' : '重新注册设备' }}</Button
              >
            </template> </template
          ><template v-else-if="s.page === 'upload'">
            <div class="box stack">
              <div class="agent row"><img :src="audit" alt="" />界面核对助手</div>
              <strong>导出流程 · 6 张截图</strong>
              <p class="muted">编码后合计 884 KiB</p>
              <div class="segments"><i v-for="n in 8" :key="n" :class="{ sent: n <= s.segments }" /></div>
              <p role="status">
                {{
                  s.uploaded
                    ? '已受理 · 核实 1 次'
                    : s.uploadPending
                      ? '待核实 · 最终回包丢失'
                      : s.uploading
                        ? (s.online ? '上传中' : '离线暂停') + ' · ' + s.segments + ' / 8 段'
                        : s.kept
                          ? '上传已取消，原稿保留'
                          : '准备发送'
                }}
              </p>
              <Button
                class="primary"
                v-if="!s.uploading && !s.uploadPending && !s.uploaded"
                :disabled="!connected"
                @click="start"
                >发送截图</Button
              >
              <Button v-if="s.uploading" class="soft" @click="toggleNetwork">{{
                s.online ? '模拟切网中断' : '恢复并核对已收段'
              }}</Button>
              <Button
                v-if="s.uploadPending"
                class="primary"
                :disabled="!connected"
                @click="() => { s.uploaded = true; s.uploadPending = false }"
                >查询原请求</Button
              >
              <Button v-if="s.uploading" variant="ghost" @click="stop">取消上传</Button>
            </div>
            <h3>另一项待答</h3>
            <div class="box stack">
              <b>保留 CSV 表头？</b
              ><Button class="soft" :disabled="!connected || s.checked" @click="s.checked = true">{{
                s.checked ? '已答复 · 保留' : '答复保留表头'
              }}</Button>
            </div>
          </template>
          <template v-else-if="s.page === 'other'">
            <div class="box stack">
              <div class="row agent"><img :src="dev" alt="" />开发助手</div>
              <b>规则比对进行中</b>
              <p>正在比对同一渠道内的重复联系人。</p>
              <small>独立事项 · 导出任务不受影响</small>
            </div></template
          >
          <template v-else>
            <h3>办公室 Mac · 8F2A</h3>
            <Button class="task" variant="ghost" @click="mainTask"
              ><img :src="qa" alt="" /><span
                ><b>导出功能验证</b><small>{{ phase }}</small></span
              ><ChevronRight
            /></Button>
            <Button class="task" variant="ghost" @click="open('other')"
              ><img :src="dev" alt="" /><span><b>联系人去重</b><small>正在比对</small></span
              ><ChevronRight
            /></Button>
            <Button class="task" variant="ghost" @click="open('upload')"
              ><img :src="audit" alt="" /><span><b>截图核对</b><small>查看上传</small></span
              ><ChevronRight
            /></Button>
            <Button v-if="mine && s.mark" class="task" variant="ghost" @click="open('saved')"
              ><Bookmark />查看个人续办</Button
            >
          </template>
        </template>
      </article>
      <nav v-if="!deep && !s.revoked" aria-label="手机导航" class="tabs">
        <Button
          v-for="[page, label, icon] in tabs"
          :key="page"
          variant="ghost"
          :aria-pressed="s.page === page"
          @click="open(page)"
          ><component :is="icon" />{{ label }}</Button
        >
      </nav>
    </template>
    <div class="homebar"></div>
  </section>
</template>

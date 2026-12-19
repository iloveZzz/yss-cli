<script setup lang="ts">
import { computed, ref, watch, nextTick, shallowRef } from 'vue'
import { Button } from '@/registry/new-york-v4/ui/button'
import { Label } from '@/registry/new-york-v4/ui/label'
import { Textarea } from '@/registry/new-york-v4/ui/textarea'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/registry/new-york-v4/ui/dialog'
import { Bell, ChevronRight, FileDiff, LockKeyhole, Monitor, ShieldCheck, X } from '@lucide/vue'
import { workspace, type View } from './workspace'
import { people, specName, states, tests, transfer } from './catalog'
import Face from './Face.vue'
import Picker from './Picker.vue'
import MatterList from './MatterList.vue'
import Settings from './Settings.vue'
import Consent from './Consent.vue'
import Evidence from './Evidence.vue'
const {
  s,
  viewed: t,
  directScope,
  sending,
  room,
  mentioned,
  open,
  close,
  jump,
  confirmTransfer,
  follow,
  nextRevision,
  change,
} = workspace()
const titles: Record<View, string> = {
  mention: '点名一位成员',
  settings: '频道设置',
  new: '新建研发频道',
  activity: '工作过程',
  evidence: '实测依据',
  grant: '核对本次权限',
  work: '协作事项',
  allWork: '全部协作事项',
  attention: '需要我处理',
  skills: '成员能力',
  spec: '本次采用的规格',
  stop: '停止这件工作？',
  revoke: '撤回本次授权？',
  assistant: '助手信息',
  runtime: '本话题运行设置',
  handoff: '转交给研发频道',
  service: '本机执行状态',
  subscription: '订阅新版差异',
  revision: '第 4 版有什么变化',
  review: '查看结果',
  history: '变更记录',
  scope: '项目范围',
  menu: '目录',
  about: '原型演示',
}
const mode = ref<View>('work')
const backTo = shallowRef<HTMLElement | null>(null)
const isSetup = computed(() => ['new', 'settings'].includes(mode.value))
const head = ref<HTMLElement>()
const summary = ref('')
const access = ref('')
const person = computed(() => people[s.person])
function applyScope() {
  if (!person.value || sending.value) return
  const discussion = access.value === 'discussion'
  if (discussion !== !!s.discussion[s.person]) delete s.replies[s.person]
  s.discussion[s.person] = discussion
  close()
}
const scope = computed(() => s.rooms[s.transferRoom])

function focusBack() {
  nextTick(() => {
    if (s.panel === 'settings' || s.composing) return
    if (backTo.value?.isConnected && backTo.value !== document.body && !backTo.value.matches(':disabled'))
      backTo.value.focus({ preventScroll: true })
    else
      document.querySelector<HTMLElement>('textarea[aria-label="输入消息"]')?.focus({ preventScroll: true })
  })
}
watch(
  () => s.panel,
  (v, prev) => {
    if (!v) return
    if (!prev) {
      const el = document.activeElement as HTMLElement
      backTo.value =
        s.person >= 0 && (el.closest('[role="menu"]') || el === document.body)
          ? (document.getElementById('direct-more') ?? el)
          : el
    }
    mode.value = v
    if (v === 'runtime') access.value = s.discussion[s.person] ? 'discussion' : 'read'
    if (v === 'handoff') summary.value = transfer
    nextTick(() => {
      if (prev) head.value?.focus({ preventScroll: true })
    })
  },
  { immediate: true },
)
function interrupt() {
  s.suspended = !s.suspended
  if (s.suspended) {
    for (const pending of Object.values(s.replies)) pending.remaining = 0
  }
  for (const a of s.current) {
    if (a.status === 'run') {
      change(a, 'lost')
    }
  }
  close()
}
function transferWork() {
  confirmTransfer(summary.value)
}

function mention(id: number) {
  mentioned.value = id
  close()
}
function showRevision() {
  s.change = true
  s.revisionLater = false
  open('revision')
}
function deferRevision() {
  s.revisionLater = true
  close()
}
function minimize() {
  close()
  s.minimized = true
}
function confirmEnd() {
  if (!t.value || t.value.status === 'done') return
  t.value.notice = mode.value
  change(t.value, 'stopping')
  close()
}
</script>
<template>
  <Dialog
    :open="!!s.panel"
    @update:open="
      (v) => {
        if (!v) close()
      }
    "
  >
    <DialogContent
      class="surface"
      :style="mode === 'settings' ? { translate: 'none' } : undefined"
      :class="{
        'matter-dialog': ['work', 'attention', 'allWork'].includes(mode),
        config: isSetup,
        drawer: mode === 'settings',
        tall: ['evidence', 'activity'].includes(mode),
      }"
      :show-close-button="false"
      @close-auto-focus.prevent="focusBack"
      @open-auto-focus.prevent="head?.focus({ preventScroll: true })"
    >
      <header class="dialog-head" ref="head" tabindex="-1">
        <DialogTitle>{{ titles[mode] }}</DialogTitle>
        <DialogDescription class="sr-only">本地交互样例，当前操作仅在这次模拟中生效。</DialogDescription>
        <Button variant="ghost" aria-label="关闭" class="ico" @click="close"><X /></Button>
      </header>
      <Settings v-if="isSetup" :key="mode" />
      <Consent v-else-if="mode === 'grant' && t" :t="t" />
      <Evidence
        v-else-if="(mode === 'activity' || mode === 'evidence') && t"
        :activity="mode === 'activity'"
        :t="t"
      />
      <template v-else-if="(mode === 'assistant' || mode === 'runtime') && person">
        <div class="scroll content">
          <div class="target">
            <Face :person="s.person" /><strong>{{ person.name }}</strong>
          </div>
          <p v-if="mode === 'assistant'">{{ person.about }}。</p>
          <div v-if="mode === 'runtime'" class="edit">
            <Label for="direct-range">本话题范围</Label>
            <Picker
              id="direct-range"
              label="本话题范围"
              :value="access"
              :options="[
                ['read', person.repo + ' · 只读'],
                ['discussion', '独立讨论'],
              ]"
              @change="access = $event"
            />
            <p class="tip">
              {{
                access === 'discussion'
                  ? '只使用话题里的消息和材料，不读取工程。'
                  : '仅可读取这个工程，不能写回。'
              }}仅对本话题后续消息生效。
            </p>
          </div>
          <p v-else>本话题范围 · {{ directScope }}</p>
          <p class="tip">OpenCode · ACP · {{ s.suspended ? '服务中断' : '本机在线' }}</p>
          <p v-if="sending && mode === 'runtime'" role="status">回复结束后可应用新的范围。</p>
          <div v-if="mode === 'assistant'" class="hint">
            <LockKeyhole />单聊内容仅在这里可见。转交前可以核对接收人和摘要。
          </div>
        </div>
        <footer v-if="mode === 'runtime'">
          <Button variant="outline" @click="close">取消</Button>
          <Button :disabled="sending" @click="applyScope">应用到本话题</Button>
        </footer>
        <footer v-else>
          <Button variant="outline" @click="close">返回</Button>
          <Button @click="open('runtime')">运行设置</Button>
        </footer>
      </template>
      <template v-else-if="mode === 'handoff'">
        <div class="scroll content">
          <div class="target">
            <Face :group="scope.team" /><b>{{ scope.title }}</b>
          </div>
          <div>
            <p class="tip">仅以下成员收到摘要</p>
            <div class="receivers">
              <span v-for="i in scope.team" :key="i"
                ><Face :person="i" :size="20" />{{ people[i].short }}</span
              >
            </div>
          </div>
          <div class="edit">
            <Label for="share">待发送摘要</Label><Textarea id="share" rows="4" v-model="summary" />
          </div>
          <div class="hint">
            <LockKeyhole />原始私聊、内部备注和附件留在这里。转交只发送上方摘要，工程授权另行核对。
          </div>
          <p v-if="!scope.project" role="alert">
            这个频道仅用于讨论。请先在频道设置中绑定工程，再回来转交开发。
          </p>
          <p v-if="!summary.trim()" role="alert">请填写要转交的内容。</p>
        </div>
        <footer>
          <Button variant="outline" @click="close">取消</Button
          ><Button
            :disabled="s.suspended || !scope.project || !summary.trim() || !!s.links[s.person]"
            @click="transferWork"
            >确认转交</Button
          >
        </footer>
      </template>
      <template v-else-if="mode === 'mention'">
        <div class="scroll content">
          <p v-if="mentioned >= 0 && !room.team.includes(mentioned)" role="alert">
            原点名成员已离开频道。消息未发出，请重新选择接收人。
          </p>
          <p v-else>下一条只发给选中的成员。</p>
          <Button
            variant="outline"
            class="result-link"
            v-for="i in s.rooms[s.room].team"
            :key="i"
            @click="mention(i)"
            ><Face :person="i" :size="24" />{{ people[i].name }}</Button
          >
        </div>
        <footer>
          <Button @click="mention(-1)">返回自动分工</Button>
        </footer>
      </template>
      <template v-else-if="mode === 'skills'">
        <div class="scroll content">
          <p class="tip">按当前所选成员核对分工。此处仅演示能力缺口，不会安装技能或改变授权。</p>
          <p v-for="(person, id) in people" :key="id" v-show="id < 4 || s.edit?.team.includes(id)">
            <strong>{{ person.short }}</strong> ·
            {{ s.edit?.team.includes(id) ? person.about : '缺少成员，请在频道设置中补充' }}
          </p>
        </div>
        <footer><Button @click="close">返回设置</Button></footer>
      </template>
      <template v-else-if="mode === 'history' || mode === 'scope'">
        <div class="scroll content">
          <h3>{{ room.title }}</h3>
          <template v-if="mode === 'history'">
            <p v-if="!room.changes.length" class="tip">当前场景尚无设置变更。</p>
            <p v-for="(item, index) in room.changes" :key="index">{{ item }}</p>
            <p class="tip">本页仅展示保存过的设置，不改变已有工作。</p>
          </template>
          <template v-else-if="room.project">
            <p>主工程 · hello</p>
            <p>前端 · hello-frontend</p>
            <p>后端 · hello-backend</p>
            <p class="tip">三仓已关联。此处查看生效范围，不会实际接入工程或授予写入权限。</p>
          </template>
          <p v-else>仅使用对话材料，尚未绑定项目。</p>
        </div>
        <footer><Button @click="close">返回</Button></footer>
      </template>
      <template v-else-if="mode === 'about'">
        <div class="scroll content">
          <p>
            {{
              s.person >= 0
                ? people[s.person].name + ' · ' + people[s.person].about
                : '本地模拟 · ' + s.rooms.length + ' 个频道，' + s.current.length + ' 件工作'
            }}
          </p>
          <Button v-for="a in s.current" :key="a.id" variant="outline" class="result-link" @click="jump(a)"
            >{{ a.title }} · 第 {{ a.version }} 版 · {{ states[a.status] }}<ChevronRight
          /></Button>
          <p class="tip">用右上角「演示」切换情境。原型只调整研发协作，其他工作台设置保留原位置。</p>
        </div>
        <footer>
          <Button variant="outline" @click="open('new')">新建频道</Button><Button @click="close">返回</Button>
        </footer>
      </template>
      <MatterList v-else-if="['work', 'attention', 'allWork'].includes(mode)" :key="mode" :mode="mode" />
      <template v-else-if="mode === 'subscription'">
        <div class="scroll content">
          <div class="target">
            <Bell /><strong>{{ specName }}</strong
            ><small>{{ s.follow ? '已订阅' : '未订阅' }}</small>
          </div>
          <p>出现新确认版时自动比对差异。草稿不会提醒，未经你继续交办不会开发新版。</p>
          <div class="hint"><ShieldCheck />只读取你有权查看的版本。取消订阅不会中止已经交办的工作。</div>
          <Button v-if="s.follow && !s.chosenNew" variant="outline" @click="showRevision"
            ><FileDiff />{{ s.change ? '查看第 4 版差异' : '模拟第 4 版确认' }}</Button
          >
          <p v-if="s.chosenNew" class="meta">第 4 版已有工作记录。</p>
        </div>
        <footer>
          <Button variant="outline" @click="close">返回</Button
          ><Button @click="follow(!s.follow)">{{ s.follow ? '取消订阅' : '订阅这份 Spec' }}</Button>
        </footer>
      </template>
      <template v-else-if="mode === 'revision'">
        <div class="scroll content">
          <p class="eyeline">{{ specName }} · 第 3 版 → 第 4 版</p>
          <div class="diff">
            <b>新增 AC-05</b>
            <p>重置链接过期后，用户可以直接返回登录页。</p>
          </div>
          <p>原有 4 条要求保留。需要补充前端返回路径，核对后端过期状态，使用新版组合复验。</p>
          <p class="tip">只完成了比较。继续后会新建第 4 版工作，按本次范围核权。</p>
        </div>
        <footer>
          <Button variant="outline" @click="deferRevision">稍后再说</Button
          ><Button @click="nextRevision">继续开发第 4 版</Button>
        </footer>
      </template>
      <template v-else-if="mode === 'spec'">
        <div class="scroll content">
          <h3>{{ t?.title ?? specName }} · 第 {{ t?.version ?? 3 }} 版</h3>
          <p class="tip">已确认 · 仅供本地模拟</p>
          <ol class="history">
            <li v-for="[code, title, result] of tests(t ?? { title: specName, version: 3 })" :key="code">
              <b>{{ code }}</b>
              <div>
                {{ title }}
                <p class="tip">{{ result }}</p>
              </div>
            </li>
          </ol>
          <p v-if="t?.status === 'decision'" class="failed">
            另有未确认说明提出保留自助入口，与 AC-04 冲突。
          </p>
        </div>
        <footer>
          <Button variant="outline" @click="close">返回</Button
          ><Button
            v-if="s.room === 0 && s.person < 0 && t?.title !== '联系人搜索'"
            @click="open('subscription')"
            >新版订阅</Button
          >
        </footer>
      </template>
      <template v-else-if="mode === 'service'">
        <div class="scroll content">
          <div class="target">
            <Monitor /><strong>{{ s.suspended ? '本机服务中断' : '本机服务在线' }}</strong>
          </div>
          <p>
            关闭聊天窗口后，获准的工作可以继续。电脑休眠或服务退出时无法保证推进。再次连接会先核对原执行。
          </p>
          <p class="tip">本演示只模拟窗口关闭。关闭实际网页会重置场景。</p>
          <Button v-if="!s.suspended" variant="outline" @click="minimize">模拟关闭聊天窗口</Button>
          <Button variant="outline" @click="interrupt">{{
            s.suspended ? '模拟服务恢复' : '模拟服务中断'
          }}</Button>
        </div>
        <footer><Button @click="close">返回</Button></footer>
      </template>
      <template v-else-if="(mode === 'stop' || mode === 'revoke') && t">
        <div class="scroll content">
          <p>{{ t.title }} · 第 {{ t.version }} 版</p>
          <p>先拦住新操作，再核对在途工作退出。保留可用证据和已有改动。旧授权不会恢复。</p>
          <p v-if="t.status === 'done'" role="status">工作刚刚交付，本次权限已经结束。</p>
        </div>
        <footer>
          <Button variant="outline" @click="close">取消</Button
          ><Button variant="destructive" :disabled="t.status === 'done'" @click="confirmEnd">{{
            mode === 'stop' ? '确认停止' : '确认撤回'
          }}</Button>
        </footer>
      </template>
    </DialogContent>
  </Dialog>
</template>

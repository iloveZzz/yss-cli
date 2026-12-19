<script setup lang="ts">
import { ref, watch, onMounted, nextTick } from 'vue'
import { Button } from '@/components/ui/button'
import { InputGroup, InputGroupTextarea, InputGroupAddon } from '@/components/ui/input-group'
import {
  ArrowUp,
  AtSign,
  Layers,
  ShieldCheck,
  Plus,
  Sparkles,
  ArrowRight,
  FileText,
  LockKeyhole,
  ChevronRight,
  History,
  FileDiff,
  MessagesSquare,
  ChevronDown,
} from '@lucide/vue'
import { workspace } from './workspace'
import { people, initialAsk, states, canResume } from './catalog'
import Receipt from './Receipt.vue'
import Face from './Face.vue'
const {
  s,
  room,
  dm,
  sending,
  transferPending: canTransfer,
  work,
  works,
  choices,
  mentioned,
  channelView,
  draft,
  lines,
  open,
  send,
  jump,
  choose,
  nextRevision,
} = workspace()
const feed = ref<HTMLElement>()
const behind = ref(false)
function bottom() {
  if (feed.value) feed.value.scrollTop = feed.value.scrollHeight
  behind.value = false
}
function track() {
  const a = feed.value
  if (a) behind.value = a.scrollHeight - a.scrollTop - a.clientHeight > 60
}
onMounted(() => {
  if (s.change) bottom()
})
watch(
  () => s.focusKey,
  () =>
    nextTick(() => {
      if (feed.value) feed.value.scrollTop = 0
      if (lines.value.length) bottom()
    }),
)
watch(
  () => work.value?.status,
  () => {
    if (!behind.value) nextTick(bottom)
  },
)
function key(e: KeyboardEvent) {
  if (!e.isComposing && e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    send()
  }
}

function quick(value: string) {
  if (value === '现在进度怎么样？') {
    send(true)
    return
  }
  const previous = draft.value
  draft.value = value
  send()
  draft.value = previous
}
</script>
<template>
  <div class="bot-conversation-shell">
    <section
      ref="feed"
      v-scroll-edges
      class="bot-conversation scroll-fade-y thread"
      aria-label="对话记录"
      @scroll="track"
    >
      <div class="bot-messages">
        <article class="bot-round">
          <template v-if="dm">
            <div class="welcome" v-if="!lines.length">
              <Face :person="s.person" :size="60" />
              <h2>{{ people[s.person].name }}</h2>
              <p>{{ people[s.person].about }}</p>
              <Button
                :disabled="s.suspended"
                variant="outline"
                @click="quick('只解释登录 Spec 的邮件停用规则，先不要开发。')"
                >解释登录规则</Button
              >
              <Button :disabled="s.suspended" variant="outline" @click="quick(initialAsk)"
                >按登录 Spec 完成前后端开发</Button
              >
            </div>
          </template>
          <template v-else-if="work">
            <div class="bot-user">
              <div class="min-w-0">
                <p>{{ work.request }}</p>
              </div>
            </div>
            <section class="bot-round-assistant">
              <header class="bot-round-heading">
                <div class="bot-round-meta">
                  <span class="bot-avatar-live"><Face :person="0" :size="24" /></span>
                  <strong>Spec 需求与规格助手</strong><span class="muted">OpenCode</span>
                </div>
              </header>
              <div class="source-markdown typeset answer">
                <p v-if="work.status === 'done'">
                  {{
                    work.version === 1
                      ? '联系人搜索的两项行为已在前后端组合上复验。'
                      : work.version === 3
                        ? '前端已修正邮件停用后仍显示自助入口的问题。测试助手用两端的新版本复验，4 项全部通过。'
                        : '这次补齐了过期链接的返回路径，新旧场景已一起复验。'
                  }}
                </p>
                <p v-else-if="work.status === 'decision'">
                  我核对到一处规则冲突，需要你选定依据。其他三项已独立验证。
                </p>
                <p v-else-if="work.status === 'lost' || work.status === 'missing'">
                  我保留了上次执行的记录。恢复前先核对原件。
                </p>
                <p v-else-if="['grant', 'blocked', 'member'].includes(work.status)">
                  已找到《{{ work.title }}》第
                  {{ work.version }} 版。准备交付两个工程的隔离成果和组合实测，暂未修改工程。
                </p>
                <p v-else-if="['paused', 'hold', 'stopping', 'stopped', 'revoked'].includes(work.status)">
                  这件工作的记录已保留。原工程没有变化。
                </p>
                <p v-else>
                  按《{{ work.title }}》第 {{ work.version }} 版办理。仅在隔离环境修改和验证。{{
                    work.quiet ? '需要你决定时提醒。' : '交付或需要你决定时提醒。'
                  }}
                </p>
              </div>
              <Receipt :task="work" :key="work.id" />
            </section>
          </template>
          <div v-else-if="works.length && !s.composing" class="pick-work">
            <h2>
              {{ s.ambig ? '想继续哪一件？' : works.length === 2 ? '当前有两件工作' : '频道消息' }}
            </h2>
            <p>{{ s.ambig ? '只恢复你选中的一件。' : '可以分别查看，也可以发消息。' }}</p>
            <Button
              v-for="t in choices"
              :key="t.id"
              class="result-link"
              variant="outline"
              :disabled="s.ambig && (s.suspended || !canResume(t))"
              @click="choose(t)"
              ><FileText />{{ t.title }} · 第 {{ t.version }} 版 · {{ states[t.status] }}<ChevronRight
            /></Button>
            <Button v-if="s.ambig" variant="ghost" @click="s.ambig = false">暂不继续</Button>
          </div>
          <div v-else-if="s.composing || !lines.length" class="welcome">
            <Face :group="room.team" :size="64" />
            <h2>{{ s.composing ? '新交办' : '这次想完成什么？' }}</h2>
            <p>
              {{
                room.project ? '描述目标，频道会自动安排合适的成员。' : '先讨论材料。要操作工程时再绑定项目。'
              }}
            </p>
            <Button variant="outline" @click="draft = initialAsk"><FileText />按登录 Spec 开发并验收</Button>
            <Button v-if="s.composing" variant="outline" @click="draft = '完成联系人搜索的开发和组合验证。'"
              ><FileText />开发并验证联系人搜索</Button
            >
            <Button variant="outline" @click="draft = '只解释登录 Spec 的邮件停用规则，先不要开发。'"
              ><MessagesSquare />先问规则</Button
            >
          </div>
          <div
            v-if="!dm && !s.composing && work?.version === 3 && s.room === 0 && s.change && !s.revisionLater"
            class="reply revision"
          >
            <FileDiff />
            <div>
              <h3>登录与密码重置 · 第 4 版已确认</h3>
              <p>新增 1 条验收，过期链接应能返回登录页。第 3 版成果不变，尚未开始开发。</p>
              <div class="inline-row">
                <Button variant="outline" @click="open('revision')">查看差异</Button
                ><Button @click="nextRevision">继续开发第 4 版</Button>
              </div>
            </div>
          </div>
          <template v-for="(m, i) of lines" :key="i"
            ><div v-if="m.mine" class="bot-user">
              <div class="min-w-0">
                <p>{{ m.body }}</p>
              </div>
            </div>
            <div v-else class="reply short">
              <Face :person="dm ? s.person : 0" :size="30" />
              <p>{{ m.body }}</p>
            </div>
            <template v-if="dm && i === s.transferAt[s.person]">
              <template v-if="canTransfer">
                <div class="reply">
                  <Face :person="s.person" />
                  <div>
                    <h3>{{ people[s.person].short }}</h3>
                    <p>
                      我可以先核对规则。开发和独立验收需要其他成员参与，建议转到「{{
                        s.rooms[s.transferRoom].title
                      }}」。
                    </p>
                    <div class="inline-row">
                      <Button :disabled="s.suspended || sending" @click="open('handoff')"
                        >预览转交内容<ArrowRight
                      /></Button>
                    </div>
                    <small class="meta"><LockKeyhole />你确认前，频道看不到这段对话。</small>
                  </div>
                </div>
              </template>
              <template v-else-if="work">
                <div class="reply">
                  <Face :person="s.person" />
                  <div>
                    <h3>{{ people[s.person].short }}</h3>
                    <p>已将你确认的摘要交给「{{ s.rooms[work.room].title }}」，私聊原文留在这里。</p>
                    <Button class="result-link" variant="outline" @click="jump(work)"
                      ><FileText />{{ work.title }} · {{ states[work.status] }}<ChevronRight
                    /></Button>
                  </div>
                </div>
              </template>
            </template>
          </template>
          <div class="inline-row" v-if="!dm && s.pending[s.room]">
            <Button @click="open('settings')">选择工程</Button
            ><Button variant="ghost" @click="delete s.pending[s.room]">取消交办</Button>
          </div>
        </article>
      </div>
    </section>
  </div>
  <div class="bot-composer dock">
    <Button v-if="behind" variant="outline" class="return" @click="bottom"><ChevronDown />回到最新</Button>
    <div v-if="!dm" class="target-row">
      <Button
        v-if="work || s.composing"
        variant="ghost"
        size="xs"
        class="text-primary destination"
        :aria-label="(work ? work.title + '第' + work.version + '版' : '新交办') + '，回到频道输入'"
        title="回到频道输入"
        @click="channelView(s.room, 0)"
      >
        <Layers :size="13" /><span class="truncate" v-if="work"
          ><span class="reply-target-long">{{
            '回复 · ' + work.title + ' · 第 ' + work.version + ' 版'
          }}</span
          ><span class="reply-target-short"
            >{{ work.version === 1 ? '联系人' : '登录' }} · 第 {{ work.version }} 版</span
          ></span
        ><span v-else>新交办</span><span aria-hidden="true">×</span>
      </Button>
      <span v-else class="channel-target"><Layers :size="13" />频道消息</span>
      <span class="flex-1" />
      <Button v-if="work" size="xs" variant="ghost" @click="quick('现在进度怎么样？')"
        ><History :size="12" />查进度</Button
      >
      <Button variant="ghost" size="xs" @click="open('mention')"
        ><AtSign :size="12" />{{
          mentioned >= 0 ? (room.team.includes(mentioned) ? people[mentioned].short : '重选成员') : '点名'
        }}</Button
      >
    </div>
    <InputGroup class="bot-input">
      <div class="bot-composer-input">
        <InputGroupTextarea
          v-model="draft"
          aria-label="输入消息"
          :placeholder="dm ? '向助手发送消息…' : '向频道交办工作、补充要求或查询进度…'"
          rows="2"
          @keydown="key"
        />
      </div>
      <InputGroupAddon align="block-end" class="bot-composer-tools">
        <div class="bot-composer-options">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            title="引用规格"
            aria-label="引用规格"
            class="bot-tool-btn"
            @click="open('spec')"
            ><Plus :size="14"
          /></Button>

          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            title="查看采用的要求"
            class="bot-tool-btn"
            @click="open('spec')"
            ><Sparkles :size="14"
          /></Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            v-if="!dm"
            class="bot-scope-pill"
            @click="work && ['grant', 'blocked'].includes(work.status) ? open('grant') : open('service')"
            ><ShieldCheck :size="13" /><span
              >{{ room.project || '仅讨论' }} ·
              {{
                work?.status === 'grant' ? '权限待核对' : work?.status === 'run' ? '本次隔离' : '未授权写回'
              }}</span
            ><ChevronDown :size="12"
          /></Button>
        </div>
        <div class="bot-composer-actions">
          <Button
            type="button"
            size="icon"
            :disabled="!draft.trim() || (dm && (sending || s.suspended))"
            class="bot-send-btn"
            aria-label="发送"
            @click="send()"
            ><ArrowUp :size="16"
          /></Button>
        </div>
      </InputGroupAddon>
    </InputGroup>
    <div class="bot-composer-runtime">
      <span class="bot-runtime-status"
        ><span class="bot-runtime-dot" :data-state="s.suspended ? 'error' : 'ready'" /><span
          class="bot-runtime-label"
          >OpenCode · ACP ·
          <Button class="bot-runtime-model-btn" variant="ghost" @click="open('service')"
            >{{ s.suspended ? '服务中断' : '本机在线' }}<ChevronDown :size="12" /></Button></span
      ></span>
      <span class="demo-note">本地模拟</span
      ><span class="keyhint">{{
        dm && s.suspended ? '服务恢复后可发送' : sending ? '回复结束后可发送' : 'Enter 发送'
      }}</span>
    </div>
  </div>
</template>

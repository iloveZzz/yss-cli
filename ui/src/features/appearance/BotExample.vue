<script setup lang="ts">
import { ref } from 'vue'
import {
  ChevronRight,
  CircleCheck,
  Clock3,
  MessageCircle,
  FileText,
  GitPullRequest,
  Terminal,
  Users,
  ArrowUp,
  Square,
  ChevronDown,
} from '@lucide/vue'
import BotPortrait from '@/components/bot-portrait/BotPortrait.vue'
import { botAvatarStyle } from './appearance'

const assistant = { shape: 'crop', color: 'teal' } as const
const props = defineProps<{ full: boolean; thread: string }>()
const emit = defineEmits<{ thread: [t: string] }>()
const expanded = ref(false),
  draft = ref(''),
  running = ref(true),
  sent = ref('')
function send() {
  if (!draft.value.trim()) return
  sent.value = draft.value
  draft.value = ''
  running.value = true
}
</script>
<template>
  <article class="example" :class="{ full }">
    <div class="chathead">
      <BotPortrait :avatar="assistant" :variant="botAvatarStyle" />
      <div>
        <strong>{{ props.thread === '频道' ? '交付协作' : '研发助手' }}</strong>
        <p class="note">{{ thread === '频道' ? '频道 · 3 位成员' : '个人助手 · YSS 工作台' }}</p>
      </div>
      <div class="seg tabs" aria-label="切换对话示例">
        <button
          v-for="t in ['私聊', '频道']"
          :key="t"
          :aria-pressed="t === props.thread"
          @click="emit('thread', t)"
        >
          <component :is="t === '私聊' ? MessageCircle : Users" />{{ t }}
        </button>
      </div>
    </div>
    <div class="msgs" tabindex="0" aria-label="示例消息">
      <p class="bubble">
        {{ thread === '频道' ? '今天有哪些事项需要我确认？' : '帮我看下本周的交付进度。' }}
      </p>
      <div class="agent"><BotPortrait :avatar="assistant" :variant="botAvatarStyle" /> 研发助手 <time>10:24</time></div>
      <div class="prose">
        <p v-if="thread === '频道'">
          本周还有 <b>1 项</b> 待确认。请核对「项目概览」的界面调整，测试记录已由质量助手补齐。
        </p>
        <p v-else>
          本周已完成 <b>8 项任务</b>，还有 2 项进行中。<br />其中 <code>workbench</code> 的构建和测试已通过。
        </p>
        <div class="tablebox">
          <table aria-label="本周交付">
            <thead>
              <tr>
                <th>交付事项</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><FileText /> 规格文档</td>
                <td>
                  <span class="status good"><CircleCheck />已完成</span>
                </td>
              </tr>
              <tr class="selected">
                <td><GitPullRequest /> 项目概览</td>
                <td>
                  <span class="status wait"><Clock3 />待确认</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="codebox">
          <div><b>TypeScript</b><span>进度计算</span></div>
          <pre><em>const</em> progress = done / total</pre>
        </div>
        <button class="command" @click="expanded = !expanded" :aria-expanded="expanded">
          <Terminal /><span>执行检查</span><code class="out">✓ 12 / 12</code
          ><component :is="expanded ? ChevronDown : ChevronRight" />
        </button>
        <pre class="log out" v-if="expanded">
$ pnpm test
检查完成  12 passed
退出码    0</pre>
        <template v-if="full">
          <h3>下一步建议</h3>
          <p>先核对项目概览在窄窗口下的表格换行，再确认合并请求。原有工程筛选条件会保留。</p>
          <p>
            本次变更包括左侧工程导航、顶部搜索框和待处理清单。可以从清单进入最近的工作记录，核对文件差异和审批意见。
          </p>
          <h3>检查记录</h3>
          <p
            v-for="(paragraph, i) in [
              '页面打开后展示最近使用的工程。在两个工程之间切换时，项目名称和任务数量同时更新。',
              '返回工作台时，列表停留在上次的位置。已有草稿和未完成的编辑继续保留。',
              '长标题允许换行，筛选项收进工具菜单后，键盘仍能访问全部操作。',
              '本轮还需复核深色主题中的高亮行、提示图标和错误信息。',
            ]"
            :key="i"
          >
            {{ paragraph }}
          </p>
          <p v-if="sent" class="bubble">{{ sent }}</p>
          <p role="status" class="process">
            <i v-if="running" class="pulse" />{{ running ? '正在汇总检查记录' : '已停止汇总' }}
          </p>
        </template>
      </div>
    </div>
    <form v-if="full" @submit.prevent="send" class="composer">
      <input v-model="draft" placeholder="输入消息，试试保留草稿" aria-label="消息草稿" /><button
        v-if="running"
        type="button"
        @click="running = false"
        aria-label="停止汇总"
      >
        <Square /></button
      ><button v-else type="submit" :disabled="!draft.trim()" aria-label="发送示例消息"><ArrowUp /></button>
    </form>
  </article>
</template>

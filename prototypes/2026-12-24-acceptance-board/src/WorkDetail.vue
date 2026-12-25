<script setup lang="ts">
import { computed, ref } from 'vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  ChevronRight,
  ArrowRight,
  UserPlus,
  UserRoundCheck,
  ShieldCheck,
  History,
  Check,
  Bot,
  ClipboardCheck,
  Send,
  UserRoundPlus,
  UserRound,
  FileCheck2,
  BookOpen,
  FileText,
  FlaskConical,
  Layers3,
} from '@lucide/vue'
import { order, skills, type Pilot } from './pilot'
import { owners, byId, digest, observations, fr, source, type Task } from './model'
import { lead, requests } from './team'
import { canRead, clearedFor, type BotTab } from './trail'
import TaskLinks from './TaskLinks.vue'
import WorkState from './WorkState.vue'
const props = defineProps<{ t: Task; p: Pilot; children: Task[]; projectIcon?: string }>()
const emit = defineEmits<{
  configure: [name: string, create: boolean]
  advance: []
  replace: [name: string]
  open: [id: number]
  proof: []
  bot: [tab: BotTab]
  fr: [id: string]
  ac: [id: string]
  locate: []
}>()
const creating = ref(false),
  name = ref('移动端审查 Bot'),
  editing = ref(false),
  authorize = ref(false)
const swapping = ref(false)
const backup = computed(() =>
  props.p.reviewer !== props.p.defaultReviewer
    ? props.p.defaultReviewer
    : props.p.reviewer === '质量审查 Bot'
      ? '独立复核 Bot'
      : '质量审查 Bot',
)
function swap() {
  emit('replace', backup.value)
  swapping.value = false
  authorize.value = false
}
const unavailable = ref(false)
const invalid = computed(() =>
  creating.value ? !name.value.trim() || Object.hasOwn(owners, name.value.trim()) : unavailable.value,
)
const step = computed(() => order.indexOf(props.p.step))
const checkpoint = computed(() => [0, 1, 2, 3, 1, 3, 3][step.value])
const product = computed(() => props.p.member !== 'engineer')
const target = computed(() => [52, 52, 52, 51, 52, 53, 50][step.value])
const next = computed(
  () =>
    [
      '配置执行 Bot',
      '核对并派发审查',
      '查看审查进展',
      '回到 #51 修复',
      '前往 #52 复审 M2',
      '前往 #53 复测',
      '查看交付结果',
    ][step.value],
)
const skillEvidence = computed(() => {
  const n = step.value
  switch (props.t.id) {
    case 50:
      return n === 6 ? '已到本地交付终点 · 不代签' : '用户指定 · 仅推进至本地交付'
    case 51:
      return n >= 4 ? '模拟回执 · M2 修复候选' : '模拟回执 · M1 初版候选'
    case 52:
      return [
        '已推荐 · 未配置，未执行',
        '已选用 · 未派发，未执行',
        '已派发 · D52-1 等待回执',
        '模拟回执 · M1 发现问题',
        'M1 有回执 · M2 尚未复审',
        '模拟回执 · M2 复审通过',
        '模拟回执 · M2 复审通过',
      ][n]
    case 53:
      return n === 6 ? '模拟回执 · E53-2 复测通过' : '模拟回执 · E53-1 首测失败'
    default:
      return '执行情况未知'
  }
})
const ready = computed(() => props.p.online && props.p.enabled)
const log = computed(() => {
  const n = step.value
  switch (props.t.id) {
    case 50:
      return ['林舟显式选择持续推进 · 交付至本地', '分配实现、独立审查和跨仓联调', ...props.p.history]
    case 51:
      return [
        'implement · 生成移动端候选 M1',
        '组件自检通过 · 仅核对本地状态',
        ...(n >= 3 ? ['接收审查发现 · 原实现续办'] : []),
        ...(n >= 4 ? ['diagnosing-bugs · 定位旧日期复用', 'implement · 修正并生成 M2，单仓检查通过'] : []),
      ]
    case 52:
      return ['匹配职责 · 移动端只读审查', ...props.p.history.filter((x) => !x.includes('已引用 #53'))]
    default:
      return [
        'yss-integration-testing · M1 × B7',
        '首测失败 · 次日查不到补建计划',
        ...(n >= 4 ? ['接收复测候选 M2 · 仍使用 B7'] : []),
        ...(n === 6 ? ['复测通过 · 原用例按次日查回 1 条'] : []),
      ]
  }
})
function save() {
  if (!invalid.value) emit('configure', creating.value ? name.value : '审查 Bot', creating.value)
}
function cancelSetup() {
  editing.value = false
  creating.value = false
  unavailable.value = false
  name.value = '移动端审查 Bot'
}
</script>
<template>
  <section class="d21" :key="t.id">
    <div class="d21-path">
      <Button v-if="t.primary" variant="ghost" @click="emit('fr', t.primary)"
        ><Layers3 />{{ t.primary }} · {{ fr[t.primary] }}</Button
      >
      <template v-if="t.parent"
        ><ChevronRight /><Button variant="ghost" @click="emit('open', t.parent)"
          >#{{ t.parent }} 补建流程</Button
        ></template
      >
    </div>
    <div class="d21-title">
      <h2>{{ t.title }}</h2>
      <WorkState :task="t" />
    </div>
    <div class="d21-meta">
      <span><UserRound />{{ lead(t) }}</span>
      <span><img v-if="projectIcon" :src="projectIcon" alt="" />{{ t.bot?.project }}</span>
      <Button
        v-if="t.owner !== '未配置'"
        variant="ghost"
        :aria-label="'打开' + t.owner + '会话'"
        @click="emit('bot', '会话')"
        ><img :src="owners[t.owner] || owners['审查 Bot']" alt="" />{{ t.owner }}<ChevronRight
      /></Button>
    </div>
    <p class="d21-goal">{{ t.id === 50 ? '实现、审查并联调补建流程，交付到本地。' : t.next }}</p>
    <slot />
    <section class="workdetail">
      <div v-if="t.id === 52" class="d21-track" aria-label="审查进度">
        <div
          v-for="(label, i) in step >= 4
            ? ['确认助手', '只读复审', '复审结果']
            : ['配置助手', '只读派发', '审查结果']"
          :key="label"
          :class="{ complete: i < checkpoint, now: i === checkpoint }"
          :aria-current="i === checkpoint ? 'step' : undefined"
        >
          <span><Check v-if="i < checkpoint" /><component v-else :is="[Bot, Send, ClipboardCheck][i]" /></span
          >{{ label }}
        </div>
      </div>
      <div v-if="t.id === 52 && step <= 2 && (!editing || step > 0)" class="d21-review">
        <div v-if="!step" class="d21-empty"><UserRoundPlus /></div>
        <img v-else :src="owners[t.owner] || owners['审查 Bot']" alt="" />
        <div>
          <strong>{{ !step ? '需要独立审查助手' : step === 1 ? '已关联，等待授权' : '只读审查中' }}</strong>
          <small
            >{{ !step ? '推荐技能' : step === 1 ? '已选技能' : '已派发' }} · code-review ·
            <span class="d21-nowrap">{{
              !step ? '未配置，未执行' : step === 1 ? '未派发，未执行' : '等待回执'
            }}</span></small
          >
        </div>
        <span class="d21-access"><ShieldCheck />只读</span>
      </div>
      <p v-else-if="t.id !== 50 && (t.id !== 52 || step > 0)" class="d21-report">
        <strong v-if="t.id === 52 && step >= 5">第 2 次审查 · </strong>{{ t.bot?.result }}
      </p>
      <div v-if="t.id === 50 && step < 6" class="d21-next">
        <span><component :is="step === 0 ? UserRoundPlus : ArrowRight" /></span>
        <div>
          <strong>{{
            [
              '独立审查缺少助手',
              '审查已配置，等待授权',
              '等待审查回执',
              '发现日期偏差',
              '修复完成，等待复审',
              '复审通过，等待复测',
            ][step]
          }}</strong><small>{{
            [
              '#52 · 只读审查移动端代码',
              '#52 尚未派发',
              '#52 正在核对 M1',
              '#51 需修正补建日期',
              '#52 需核对 M2',
              '#53 需复测 M2 × B7',
            ][step]
          }}</small>
        </div>
        <Button v-if="!product" @click="emit('open', target)">{{ next }}<ArrowRight /></Button>
      </div>
      <div class="d21-swap" v-if="!product && t.id === 52 && [1, 4].includes(step)">
        <Button v-if="!swapping" variant="ghost" @click="swapping = true"
          ><UserRoundCheck />更换审查 Bot</Button
        >
        <div v-else class="setupbox">
          <b>改派给{{ backup }}</b>
          <p>已核对移动端工程和 code-review，只读且未参与实现。保留历史，频道默认助手不变。</p>
          <div class="linebuttons">
            <Button variant="outline" @click="swapping = false">取消改派</Button
            ><Button :disabled="!ready" @click="swap">确认改派</Button>
          </div>
        </div>
      </div>
      <div v-if="!product && t.id === 52 && !step" :class="editing ? 'setupbox' : 'd21-config'">
        <template v-if="editing">
          <div class="seg selectmode">
            <Button variant="ghost" :aria-pressed="!creating" @click="creating = false"
              ><UserRoundCheck />复用已有</Button
            >
            <Button variant="ghost" :aria-pressed="creating" @click="creating = true"
              ><UserPlus />按模板新建</Button
            >
          </div>
          <template v-if="creating">
            <Label for="botname">助手名称</Label>
            <Input id="botname" v-model="name" maxlength="24" />
            <small>按 Vue 工程预填 · 审查模板 · Pi / 团队默认模型</small>
          </template>
          <div class="recommend" v-else>
            <img :src="owners['审查 Bot']" alt="" />
            <div>
              <strong>审查 Bot</strong>　<small>推荐复用</small>
              <p>具备移动端只读审查能力，未参与实现。</p>
            </div>
          </div>
          <div class="factlist">
            <small>运行环境</small><span>Pi · 团队默认模型</span><small>关联频道</small
            ><span>SCRM 研发群</span><small>负责工程</small><span>scrm-frontend-mobile</span
            ><small>技能</small><span>code-review · {{ !creating && unavailable ? '缺失' : '可用' }}</span
            ><small>访问权限</small><span>仅查看差异，不允许写入</span>
          </div>
          <small v-if="!creating">移动端 Bot 参与实现，不能独立审查。</small>
          <Label v-if="!creating"
            ><Checkbox v-model="unavailable" aria-label="模拟缺少技能" />模拟候选缺少 code-review</Label
          >
          <small v-if="!creating && unavailable" class="treeblocked"
            >缺少审查技能，无法关联。可改用含此技能的模板新建。</small
          >
          <div class="linebuttons">
            <Button variant="outline" @click="cancelSetup">取消</Button
            ><Button :disabled="invalid" @click="save">{{ creating ? '确认新建并关联' : '确认关联' }}</Button>
          </div>
          <small v-if="creating && Object.hasOwn(owners, name.trim())" class="treeblocked"
            >同名助手已存在，请改名或复用。</small
          >
          <small>关联后仍需单独授权派发。</small>
        </template>
        <Button v-else @click="editing = true"><UserRoundCheck />查看推荐助手</Button>
      </div>
      <template v-else-if="!product && step < 6 && !swapping && t.id !== 50">
        <div v-if="t.id === target" class="setupbox">
          <template v-if="step === 1">
            <b><ShieldCheck /> 核对本次只读委派</b>
            <p>{{ p.reviewer }} 将审查 M1 的 AC-MUI-19 和 AC-MUI-33。</p>
            <Button v-if="!authorize" @click="authorize = true">核对本次授权</Button>
            <template v-else
              ><small>本次只允许查看代码和提出意见。不会授权修复、提交或推送。</small
              ><Button :disabled="!ready" @click="emit('advance')">确认只读派发</Button></template
            >
          </template>
          <template v-else>
            <b>{{
              step === 2
                ? '独立审查 · M1'
                : step === 3
                  ? '原实现续办 · 第 1 轮检修'
                  : step === 4
                    ? '独立复审 · M2'
                    : '原场景复测 · M2 × B7'
            }}</b>
            <small>{{
              step === 2
                ? '审查者只提交发现，由已获本地修复授权的 #51 处理。'
                : step === 3
                  ? '仅执行本地修复，返回 M2 后需独立复审。'
                  : step === 4
                    ? '核对 M2 · 同一工程、相同验收范围，确认只读复审。原 M1 记录保留。'
                    : '重放取消 → 次日补建 → 按日查询，保留首测失败。'
            }}</small>
            <Button :disabled="!ready" @click="emit('advance')">{{
              step === 2
                ? '模拟审查回执'
                : step === 3
                  ? '模拟修复生成 M2'
                  : step === 4
                    ? '确认只读复审 M2'
                    : '模拟复测通过'
            }}</Button>
          </template>
          <small v-if="!ready" class="treeblocked">请先恢复频道权限和研发端连接。</small>
        </div>
        <Button v-else class="routebtn" variant="outline" @click="emit('open', target)"
          >{{ next }}<ArrowRight
        /></Button>
      </template>
    </section>
    <TaskLinks
      v-if="children.length"
      :items="children"
      children-only
      @open="emit('open', $event)"
      @locate="emit('locate')"
    />
    <Button
      v-if="t.id === 53 || t.id === 50 || step === 6"
      variant="ghost"
      class="d21-prooflink"
      :aria-label="'查看联调证据 · ' + (step === 6 ? '2 次' : '1 次')"
      @click="emit('proof')"
    >
      <FlaskConical /><span>联调证据</span>
      <strong :class="step === 6 ? 'good' : 'bad'">{{
        step === 6 ? 'M2 × B7 复测通过' : 'M1 × B7 首测失败'
      }}</strong><ChevronRight
    /></Button>
    <section class="d21-scope">
      <div class="d21-section">
        <h3><FileCheck2 />关联验收</h3>
        <span>本版 · {{ t.ids.length }} 条</span>
      </div>
      <Button v-for="id in t.ids" :key="id" variant="ghost" class="d21-link" @click="emit('ac', id)"
        ><small>{{ id }}</small
        ><span>{{ byId(id).title }}</span
        ><ChevronRight
      /></Button>
    </section>
    <div v-if="t.owner !== '未配置'" class="d21-tools">
      <Button variant="ghost" @click="emit('bot', '工作记录')"><Bot />Bot 工作记录</Button>
      <Button v-if="canRead(p)" variant="ghost" @click="emit('bot', '调研与成果')"
        ><BookOpen />调研与成果</Button
      >
      <small v-if="clearedFor(p, t)">原会话已清空</small>
    </div>
    <details class="d21-more">
      <summary><History />{{ product ? '协作信息' : '技能与执行记录' }}<ChevronRight /></summary>
      <div class="d21-info">
        <p>
          {{ source(t) }} · {{ t.bot?.scope }} ·
          {{
            t.id === 50
              ? '仅本地交付，不提交、推送或签收'
              : t.id === 52
                ? step < 2
                  ? '0 次委派'
                  : step >= 5
                    ? '2 次审查'
                    : '1 次委派'
                : '本地模拟'
          }}
        </p>
        <p>
          {{ t.id === 50 ? '用户指定' : t.id === 52 && step === 0 ? '推荐技能' : '本轮选用' }}
          <code>{{ skills[t.id] }}</code> · {{ skillEvidence }}
        </p>
        <p v-for="a in requests([t], p)" :key="a.kind">
          {{ a.done ? '已处理' : '待处理' }} · {{ a.who }} · {{ a.label }}
        </p>
        <template v-if="!product"
          ><h3>执行时间线 <small>模拟记录</small></h3>
          <ol class="loglines">
            <li v-for="(line, i) in log" :key="i" :class="{ negative: line.includes('失败') }">{{ line }}</li>
          </ol></template
        >
      </div>
    </details>
    <details class="d21-more">
      <summary><FileText />规格依据<ChevronRight /></summary>
      <div class="d21-info">
        <p>pd-spec · {{ digest }}</p>
        <p v-for="id in t.ids" :key="id">{{ id }} · 第 {{ byId(id).line }} 行</p>
        <p v-if="observations[t.ids[0]]">
          交互说明第 {{ observations[t.ids[0]].line }} 行 · {{ observations[t.ids[0]].summary }}
        </p>
        <small>原型观察仅供查证，未接入真实环境或签收记录。</small>
      </div>
    </details>
    <Button v-if="t.id === 53 && step === 6" variant="outline" class="routebtn" @click="emit('open', 50)"
      >回到 #50 查看交付与验收<ChevronRight
    /></Button>
  </section>
</template>

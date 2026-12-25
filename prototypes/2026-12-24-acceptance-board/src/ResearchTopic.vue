<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  History,
  Fingerprint,
  CircleCheck,
  CircleDashed,
  CircleAlert,
  PencilLine,
  GitCompareArrows,
  BookOpen,
} from '@lucide/vue'
import { adopted, cited, type Candidate } from './trail'
import { order, type Pilot } from './pilot'
const props = defineProps<{ p: Pilot }>()
const version = defineModel<Candidate>({ required: true })
const emit = defineEmits<{
  run: [ref: string]
  proof: [v: Candidate]
  correct: [reason: string]
  ac: [id: string]
}>()
const n = computed(() => order.indexOf(props.p.step))
const history = defineModel<boolean>('history', { default: false }),
  editing = ref(false),
  reason = ref('')
const engineer = computed(() => props.p.member === 'engineer')
const used = computed(() => adopted(props.p))
const versions: Candidate[] = ['M1', 'M2', 'M3']
const facts = computed(() => ({
  M1: {
    label: '首测失败',
    text: '补建计划落在旧日期，次日查询少了 1 条。',
    cause: n.value >= 3 ? '审查发现补建时复用了原提醒日期。' : '联调复现了偏差，原因待独立审查。',
    proof: 'E53-1',
    amount: '0 条',
    symbol: CircleAlert,
    color: 'red',
  },
  M2: {
    label: n.value === 6 ? '复测通过' : '待验证',
    text:
      n.value === 6
        ? '按新选日期查回 1 条，原提醒 A9 保持取消。'
        : n.value >= 4
          ? '修复候选已生成，尚无组合复测结果。'
          : '暂无本组合的验证结果。',
    cause:
      n.value >= 5 ? '独立复审确认日期取值已修正。' : n.value >= 4 ? '等待独立复审。' : '不能沿用首测结果。',
    proof: n.value === 6 ? 'E53-2' : '',
    amount: n.value === 6 ? '1 条' : '未测',
    symbol: n.value === 6 ? CircleCheck : CircleDashed,
    color: n.value === 6 ? 'green' : 'amber',
  },
  M3: {
    label: '待验证',
    text: '本组合待验证，暂无适用结论。',
    cause: 'M3 为假设候选。M2 的复测和签收均不适用于此组合。',
    proof: '',
    amount: '未测',
    symbol: CircleDashed,
    color: 'amber',
  },
}))
const current = computed(() => facts.value[version.value])
function cancel() {
  editing.value = false
  reason.value = ''
}
function save() {
  if (!engineer.value || !reason.value.trim() || !cited(props.p) || version.value === 'M3') return
  emit('correct', reason.value.trim())
  cancel()
}
function mayLeave() {
  if (reason.value.trim() && !window.confirm('更正原因尚未保存。放弃更正并继续？')) return false
  cancel()
  return true
}
function choose(v: Candidate) {
  if (v !== version.value && mayLeave()) version.value = v
}
defineExpose({ mayLeave })
watch(version, cancel)
</script>
<template>
  <section class="rtopic">
    <div class="bt-line bt-split">
      <h2>取消后补建的日期归属</h2>
      <span class="bt-soft"><Fingerprint /> 自动归纳</span>
    </div>
    <p class="bt-note">取消旧提醒后，次日能否查回新建计划？</p>
    <div class="bt-line bt-versions">
      <Button v-for="v in versions" :key="v" variant="ghost" :aria-pressed="version === v" @click="choose(v)"
        >{{ v }} × B7{{ v === 'M3' ? ' · 假设' : '' }}</Button
      >
    </div>
    <div class="bt-fact" aria-live="polite">
      <div class="bt-line">
        <span class="bt-result" :class="current.color"
          ><component :is="current.symbol" />{{ current.label }}</span
        >
        <span class="bt-soft">{{ current.proof ? '#53 测试 Bot · ' : '' }}{{ version }} × B7</span>
      </div>
      <h3>{{ current.text }}</h3>
      <p>{{ current.cause }}</p>
      <div v-if="current.proof" class="bt-line bt-split">
        <small>仅验证取消后补建，未覆盖其他权限场景</small>
        <Button variant="ghost" @click="emit('proof', version)"
          >{{ current.proof }} 联调证据 <ArrowUpRight
        /></Button>
      </div>
    </div>
    <Button class="bt-disclosure" variant="ghost" :aria-expanded="history" @click="history = !history"
      ><GitCompareArrows />历史演进与版本对比 <span class="grow" /><component
        :is="history ? ChevronDown : ChevronRight"
    /></Button>
    <section v-if="history" class="bt-history">
      <div class="bt-compare" v-for="v in versions" :key="v" :class="{ selected: v === version }">
        <Button variant="ghost" @click="choose(v)">{{ v }} × B7</Button
        ><span :class="facts[v].color">{{ facts[v].label }}</span
        ><span>次日 {{ facts[v].amount }}</span>
        <Button
          v-if="facts[v].proof && engineer"
          variant="ghost"
          @click="emit('run', v === 'M1' ? 'R53-1' : 'R53-2')"
          >{{ facts[v].proof }}<ArrowUpRight
        /></Button>
        <small v-else>{{ facts[v].proof || '无证据' }}</small>
      </div>
      <p class="bt-note">同一规格与操作，预期次日查回 1 条。切换候选只改变查阅范围。</p>
    </section>
    <template v-if="version !== 'M3'">
      <div class="bt-line bt-split bt-section">
        <h3>发现与采用{{ n >= 4 ? ' · M1 → M2' : '' }}</h3>
        <Button v-if="engineer && cited(p) && !editing" variant="ghost" @click="editing = true"
          ><PencilLine />{{ used ? '纠正关联' : '恢复关联' }}</Button
        >
      </div>
      <div v-if="n < 3" class="bt-note">#53 已报告跨日异常。尚无 #52 的独立审查发现，采用情况待核实。</div>
      <div v-else class="bt-steps">
        <div>
          <b>#52 · {{ p.firstReviewer }} · 审查 M1</b>
          <p>发现错误沿用了原提醒日期。</p>
          <Button v-if="engineer" variant="ghost" @click="emit('run', 'R52-1')"
            >查看 R52-1 <ChevronRight
          /></Button>
        </div>
        <div>
          <b>#51 · {{ !cited(p) ? '采用待核实' : used ? '已采用，生成 M2' : '已解除关联' }}</b>
          <p>
            {{
              !cited(p)
                ? '已收到发现，尚未核实修复引用和对应成果。'
                : used
                  ? '修复轮次明确引用了这条发现，改用新选日期。'
                  : '保留 M2 和原结论，不再将此次修复归因于这条发现。'
            }}
          </p>
          <Button v-if="engineer && n >= 4" variant="ghost" @click="emit('run', 'R51-2')"
            >查看 R51-2 <ChevronRight
          /></Button>
        </div>
        <div v-if="n >= 5">
          <b>#52 · M2 独立复审</b>
          <p>{{ p.reviewer }} 确认日期取值已修正。复审意见与业务验收分别保留。</p>
          <Button v-if="engineer" variant="ghost" @click="emit('run', 'R52-2')"
            >查看 R52-2 <ChevronRight
          /></Button>
        </div>
      </div>
      <section v-if="editing" class="bt-edit">
        <b>{{ used ? '解除 #52 发现与 #51 修复的采用关系' : '恢复原引用与修复成果的关联' }}</b>
        <p>只更正归属。原回执、代码成果、复测和签收保持不变。</p>
        <Textarea
          v-model="reason"
          maxlength="180"
          aria-label="更正原因"
          placeholder="填写更正原因"
          rows="2"
        />
        <div class="bt-line">
          <Button variant="outline" @click="cancel">取消</Button
          ><Button :disabled="!reason.trim()" @click="save">{{ used ? '确认解除' : '确认恢复' }}</Button>
        </div>
      </section>
      <div class="bt-audit" v-if="engineer && p.trail.corrections.length">
        <b><History /> 更正历史 · R52-1 → R51-2</b>
        <p v-for="(c, i) in p.trail.corrections" :key="i">
          林舟 · {{ c.at }} · {{ c.adopted ? '恢复' : '解除' }} · {{ c.reason }}
        </p>
      </div>
    </template>
    <h3 class="bt-section">查阅依据</h3>
    <div class="bt-line">
      <BookOpen />移动端 MVP
      <Button v-for="id in ['AC-MUI-19', 'AC-MUI-33']" :key="id" @click="emit('ac', id)" variant="outline"
        >{{ id }}<ArrowUpRight
      /></Button>
    </div>
    <p class="bt-note">
      条款限定核对范围。{{
        engineer ? '展开对应轮次查阅执行记录。' : '当前仅可查阅共享摘要和获准的验收内容。'
      }}
    </p>
  </section>
</template>

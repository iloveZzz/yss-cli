<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { Check, RotateCcw, Smile } from '@lucide/vue'
import { faces, states, styles, type InteractionState, type Rule, type Style } from '@yss/protocol/bot-interactions'
import BotAvatarExpression from './BotAvatarExpression.vue'
import BotLiveAvatar from './BotLiveAvatar.vue'
import { locked, pref, saveAppearance, saving } from './appearance'
import { reduced } from './motion'

const emit = defineEmits<{ saved: [] }>()
const style = ref<Style>(pref.value.avatarStyle)
const gallery = ref(false)
const state = ref<InteractionState>('idle')
const scene = ref<'direct' | 'sidebar'>('direct')
const replay = ref(0)
const demo = { shape: 'crop', color: 'plum' } as const
const drafts = reactive<Record<string, Rule>>({})
const key = computed(() => style.value + '/' + state.value)
const labels = { flat: '扁平', plush: '毛绒' }
const strengths = { normal: '标准', soft: '轻柔', off: '静态' }
const action = computed(() => state.value === 'thinking'
  ? style.value === 'flat' ? '跳动三点' : '头顶三点'
  : style.value === 'flat' ? '晃动感叹号' : '摇头')
const still = computed(() => state.value === 'thinking'
  ? style.value === 'flat' ? '静态三点' : '静态头顶三点'
  : style.value === 'flat' ? '静态感叹号' : '静态表情')
function preview(variant: Style) {
  const rules = pref.value.interactions[variant]
  return { ...rules, [state.value]: { ...rules[state.value], ...drafts[variant + '/' + state.value] } }
}
// A retry or a readback after a lost response may confirm a pending patch.
watch(() => pref.value.interactions, saved => {
  for (const id of Object.keys(drafts)) {
    const [variant, phase] = id.split('/') as [Style, InteractionState]
    const draft = drafts[id]
    for (const field of Object.keys(draft) as (keyof Rule)[]) {
      if (draft[field] === saved[variant][phase][field]) delete draft[field]
    }
    if (!Object.keys(draft).length) delete drafts[id]
  }
})
const rule = computed(() => preview(style.value)[state.value])
const transformed = computed(() => scene.value === 'direct' && style.value === 'flat' &&
  rule.value.effect && rule.value.effect !== 'portrait')
function change(patch: Rule) {
  const updates = { ...drafts[key.value], ...patch }
  for (const option of Object.keys(updates) as (keyof Rule)[]) {
    if (updates[option] === pref.value.interactions[style.value][state.value][option]) delete updates[option]
  }
  if (Object.keys(updates).length) drafts[key.value] = updates
  else delete drafts[key.value]
}
function cancel() { delete drafts[key.value] }
async function commit(mode: 'apply' | 'reset' | 'all') {
  const target = key.value
  const base = { style: style.value, state: state.value }
  const interaction = mode === 'all' ? 'reset' : mode === 'reset'
    ? { ...base, reset: true as const } : { ...base, patch: { ...drafts[target] } }
  if (!await saveAppearance({ interaction })) return
  if (mode === 'all') for (const id of Object.keys(drafts)) delete drafts[id]
  else delete drafts[target]
  emit('saved')
}
watch([state, scene, () => rule.value.effect, () => rule.value.strength], () => replay.value++, { flush: 'post' })
</script>

<template>
  <h2><Smile />Bot 交互 <span class="note">两种风格分别保存</span></h2>
  <div class="interactions" data-setting="interactions">
    <div class="tools">
      <select v-model="state" aria-label="预览工作状态">
        <option v-for="(label, id) in states" :key="id" :value="id">{{ label }}{{ drafts[style + '/' + id] ? ' · 未应用' : '' }}</option>
      </select>
      <div class="seg" aria-label="预览位置">
        <button type="button" :aria-pressed="scene === 'direct'" @click="scene = 'direct'">单聊</button>
        <button type="button" :aria-pressed="scene === 'sidebar'" @click="scene = 'sidebar'">侧栏</button>
      </div>
      <button v-if="state === 'failed'" type="button" @click="replay++"><RotateCcw />重播</button>
    </div>
    <div class="comparison">
      <button v-for="variant in styles" :key="variant" type="button" :aria-pressed="style === variant"
        :aria-label="'编辑' + labels[variant] + '交互'" @click="style = variant">
        <Check v-if="style === variant" class="tick" />
        <BotLiveAvatar :avatar="demo" identity="example" :scene="scene" :variant="variant" :preview="preview(variant)"
          :size="scene === 'direct' ? 66 : 39" :state="state === 'notify' ? 'idle' : state" :unread="state === 'notify'" :pulse="replay" />
        <span>{{ labels[variant] }}{{ drafts[variant + '/' + state] ? ' · 未应用' : '' }}</span>
      </button>
    </div>
    <p class="hint">选择上方头像编辑对应风格，预览不会切换工作台头像。</p>
    <fieldset :disabled="locked">
      <legend>{{ labels[style] }} · {{ states[state] }}</legend>
      <label v-if="rule.effect">动作
        <select aria-label="动作" :value="rule.effect" @change="change({ effect: ($event.target as HTMLSelectElement).value as Rule['effect'] })">
          <option value="auto">{{ action }}</option>
          <option value="portrait">保留角色</option>
          <option value="still">{{ still }}</option>
        </select>
      </label>
      <label v-if="rule.face">表情
        <select aria-label="表情" :value="rule.face" :disabled="!!transformed" @change="change({ face: ($event.target as HTMLSelectElement).value as Rule['face'] })">
          <option v-for="(name, face) in faces" :key="face" :value="face">{{ name }}</option>
        </select>
      </label>
      <label v-if="state === 'idle'">视线
        <select aria-label="视线" :value="rule.follow ? 'smart' : 'off'" @change="change({ follow: ($event.target as HTMLSelectElement).value === 'smart' })">
          <option value="smart">智能跟随</option><option value="off">关闭</option>
        </select>
      </label>
      <label v-if="state === 'sleeping'">自动休眠
        <select aria-label="自动休眠" :value="rule.minutes" @change="change({ minutes: Number(($event.target as HTMLSelectElement).value) })">
          <option v-for="n in [0, 1, 3, 5, 10, 15, 30, 60, 120]" :key="n" :value="n">{{ n ? n + ' 分钟后' : '关闭' }}</option>
        </select>
      </label>
      <label>动效强度
        <select aria-label="动效强度" :disabled="rule.effect === 'still'" :value="rule.effect === 'still' ? 'off' : rule.strength"
          @change="change({ strength: ($event.target as HTMLSelectElement).value as Rule['strength'] })">
          <option v-for="(name, strength) in strengths" :key="strength" :value="strength">{{ name }}</option>
        </select>
      </label>
    </fieldset>
    <div v-if="rule.face && !transformed" class="face-picker">
      <button type="button" class="show-faces" :aria-expanded="gallery" @click="gallery = !gallery">
        <Smile />{{ gallery ? '收起表情' : '浏览 16 种表情' }}
      </button>
      <div v-if="gallery" class="faces" role="group" aria-label="表情预设">
        <button v-for="(name, face) in faces" :key="face" type="button" :aria-pressed="rule.face === face"
          :disabled="locked" @click="change({ face })">
          <span class="mini" aria-hidden="true"><BotAvatarExpression :avatar="demo" :face="face" :variant="style" :moving="false" /></span>
          {{ name }}
        </button>
      </div>
    </div>
    <p v-if="reduced" class="hint">已减弱动效。预览和工作台都保留静态提示。</p>
    <p v-else-if="transformed" class="hint">变形时隐藏表情，选择「保留角色」可调整表情。</p>
    <p v-else-if="scene === 'sidebar'" class="hint">侧栏保留角色造型，休眠时静态闭眼。</p>
    <p v-else-if="state === 'notify'" class="hint">静态模式仍显示蓝点，读完对应回复后消失。</p>
    <div class="actions">
      <button type="button" :disabled="locked" @click="commit('reset')">恢复此状态</button>
      <button type="button" :disabled="locked" @click="commit('all')">恢复交互默认</button>
      <button type="button" :disabled="saving || !drafts[key]" @click="cancel">取消</button>
      <button type="button" data-variant="default" :disabled="locked || !drafts[key]" @click="commit('apply')">应用此状态</button>
    </div>
  </div>
</template>

<style scoped>
.interactions { padding: 14px clamp(12px, 3cqi, 20px); display: grid; gap: 10px; font-size: 12px; }
.tools, .actions, fieldset { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.tools > select { margin-right: auto; font-weight: 550; }
.comparison { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 8px; }
.interactions .comparison button {
  position: relative; display: grid; justify-items: center; grid-template-rows: 80px auto;
  padding: 9px 4px; border: 1px solid var(--line); border-radius: 10px; gap: 3px;
  background: color-mix(in srgb, var(--base) 40%, transparent);
}
.interactions .comparison button[aria-pressed=true] {
  border-color: var(--accent); background: color-mix(in srgb, var(--accent) 6%, var(--card));
  color: var(--accent); font-weight: 600;
}
.tick { position: absolute; right: 8px; top: 8px; }
.comparison :deep(.bot-live-avatar svg) { width: 100%; height: 100%; }
.face-picker .show-faces { color: var(--accent); padding: 0; }
.faces { display: grid; grid-template-columns: repeat(8, minmax(0,1fr)); gap: 3px; margin-top: 6px; }
.interactions .faces button { flex-direction: column; padding: 6px 2px; gap: 3px; }
.faces [aria-pressed=true] { color: var(--accent); border-color: var(--accent); }
.mini { display: block; position: relative; width: 36px; height: 36px; }
@container (max-width: 940px) { .faces { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.mini :deep(svg) { width: 100%; height: 100%; }
.hint { color: var(--dim); line-height: 1.55; }
fieldset { min-width: 0; border: 0; padding: 0; }
legend { font-weight: 600; margin-bottom: 7px; }
label { display: grid; gap: 4px; color: var(--dim); flex: 1 0 96px; }
select { min-width: 0; max-width: 100%; height: 29px; padding-inline: 7px; font: inherit; color: var(--ink); background-color: var(--card); border: 1px solid var(--line); border-radius: 6px; }
select:disabled { opacity: .62; }
.actions { justify-content: flex-end; border-top: 1px solid var(--line); padding-top: 9px; gap: 2px; }
.actions button:nth-child(2) { margin-right: auto; }
</style>

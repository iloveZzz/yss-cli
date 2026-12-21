<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import {
  Accessibility,
  ArrowLeft,
  Check,
  ChevronRight,
  Expand,
  LockKeyhole,
  Minus,
  Monitor,
  Moon,
  Palette,
  Plus,
  RotateCcw,
  Sun,
  Type,
  X,
} from '@lucide/vue'
import type { Appearance } from '@yss/protocol/appearance'
import BotInteractionSettings from './BotInteractionSettings.vue'
import BotPortrait from '@/components/bot-portrait/BotPortrait.vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { nodeSession } from '@/services/workbench-session-info'
import { fonts, entrances, themes, zooms } from './palettes'
import {
  activeTheme,
  dark,
  dismissFailure,
  entry,
  locked,
  notices,
  type Notice,
  pref,
  preview,
  readOnly,
  reconcile,
  saveAppearance,
  saving,
  savingScope,
  scale,
  selected,
  systemDark,
  transientZoom,
} from './appearance'
import { reduced, systemReduce } from './motion'
import Choice from './AppearanceChoice.vue'
import GrokSettings from './GrokSettings.vue'
import ThemePicker from './ThemePicker.vue'
import FontChoice from './FontChoice.vue'
import Example from './BotExample.vue'
import './settings.css'

const avatarStyles = [
  { id: 'plush', name: '毛绒' },
  { id: 'flat', name: '扁平' },
] as const
const modes = [
  { id: 'system', name: '跟随系统', icon: Monitor },
  { id: 'light', name: '浅色', icon: Sun },
  { id: 'dark', name: '深色', icon: Moon },
] as const
const panel = ref<HTMLElement>()
const dialog = ref(false)
const isBot = ref(false)
const thread = ref('私聊')
const idx = computed(() => zooms.findIndex((n) => n === scale.value))
const entryName = computed(() => entrances[entry.value])
const darkName = computed(() => (dark.value ? '深色' : '浅色'))
const directory = computed(() => nodeSession.value?.dataDir || '当前工作台')
const result = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
let previous: HTMLElement | undefined
function go(bot: boolean) {
  if (bot) previous = document.activeElement as HTMLElement
  isBot.value = bot
  nextTick(() => (bot ? document.getElementById('appearance-back')?.focus() : previous?.focus()))
}
function announce(message = '外观已保存') {
  clearTimeout(timer)
  result.value = message
  timer = setTimeout(() => {
    result.value = ''
  }, 1800)
}
async function save(set: Partial<Appearance>) {
  result.value = ''
  if (await saveAppearance({ set })) announce()
}
function zoom(value: number) {
  result.value = ''
  void saveAppearance({ zoom: value })
}
const labels: Record<Notice['scope'], string> = {
  theme: '主题',
  grokColor: '主题颜色',
  grokEffect: '主题效果',
  mode: '配色方案',
  ui: '界面与 Bot 正文',
  code: '代码字体',
  term: '终端与命令输出',
  motion: '减弱动态效果',
  avatarStyle: 'Bot 头像风格',
  interactions: 'Bot 交互',
  zoom: '界面缩放',
  reset: '恢复全部默认',
  load: '外观设置',
}
async function retry(failure: Notice) {
  if (!notices.value.includes(failure)) return
  if (failure.kind !== 'failed' || !failure.change) {
    if (await reconcile()) announce('已核对，正在显示最新设置')
    return
  }
  if ('reset' in failure.change) dialog.value = true
  else if (await saveAppearance(failure.change)) announce()
}
const interactionEpoch = ref(0)
async function reset() {
  dialog.value = false
  if (await saveAppearance({ reset: true })) { interactionEpoch.value++; announce() }
}
// A retry or reconciliation can remove its own button. Return to the field the
// notice belonged to, unless the user has moved elsewhere while it was pending.
function focusSetting(scope: string) {
  if (!panel.value || document.activeElement !== document.body) return
  if (isBot.value) {
    document.getElementById('appearance-back')?.focus()
    return
  }
  const field = panel.value.querySelector<HTMLElement>(
    `[data-setting="${scope}"] :is(.field, [aria-pressed="true"]):enabled`,
  )
  const fallback = panel.value.querySelector<HTMLElement>('.warning button:enabled, .zoom .field:enabled')
  if (scope === 'reset' && !locked.value) return focusRestore()
  const target = field ?? fallback
  target?.focus()
}
watch(notices, (items) => {
  const scope = document.activeElement?.closest<HTMLElement>('[data-notice]')?.dataset.notice
  if (scope && !items.some((item) => item.scope === scope)) nextTick(() => focusSetting(scope))
})

// Disabling a focused control during persistence drops focus to the body. Capture
// the trigger before Vue closes a teleported menu, without taking focus from a
// user who has already moved to another control during the request.
let returnTo: HTMLElement | null = null
watch(
  saving,
  (busy) => {
    if (busy) {
      const active = document.activeElement
      returnTo =
        panel.value?.querySelector<HTMLElement>('.field[data-state="open"]') ??
        (active?.closest('.appearance-panel.confirm')
          ? document.getElementById('restore-appearance')
          : active instanceof HTMLElement && panel.value?.contains(active)
            ? active
            : null)
      return
    }
    const button = returnTo
    returnTo = null
    nextTick(() => {
      if (document.activeElement !== document.body || !button) return
      if (!button.isConnected) {
        const notice = button.closest<HTMLElement>('[data-notice]')
        if (notice?.dataset.notice) focusSetting(notice.dataset.notice)
        return
      }
      const next = button.matches(':disabled')
        ? (button.closest('.zoom')?.querySelector<HTMLElement>('.field') ??
          panel.value?.querySelector<HTMLElement>('.warning button:enabled'))
        : button
      next?.focus({ preventScroll: true })
    })
  },
  { flush: 'sync' },
)
function focusCancel() {
  document.getElementById('cancel-reset')?.focus()
}
function focusRestore() {
  document.getElementById('restore-appearance')?.focus()
}
watch(readOnly, (value) => {
  if (value) dialog.value = false
})
useEventListener('keydown', (e) => {
  if (isBot.value && !dialog.value && !e.defaultPrevented && !e.isComposing && e.key === 'Escape') go(false)
})
onBeforeUnmount(() => {
  preview.value = null
  clearTimeout(timer)
})
</script>

<template>
  <div ref="panel" class="appearance-panel appearance-settings">
    <Teleport to="#appearance-actions" defer>
      <Button id="restore-appearance" variant="outline" :disabled="locked" @click="dialog = true"
        ><RotateCcw />恢复全部默认</Button
      >
    </Teleport>
    <div role="status" class="notice" v-if="readOnly">
      <LockKeyhole />当前为只读会话。可调整本入口缩放，共享外观仅可查看。
    </div>
    <div role="status" class="notice" v-if="transientZoom">缩放暂时无法保存，仅在当前窗口生效。</div>
    <div
      v-for="notice in notices"
      :key="notice.scope"
      :data-notice="notice.scope"
      role="alert"
      class="notice warning"
    >
      <span
        ><strong>{{ labels[notice.scope] }}</strong> · {{ notice.message }}</span
      >
      <Button
        variant="outline"
        :disabled="saving || (locked && notice.kind === 'failed' && notice.scope !== 'zoom')"
        @click="retry(notice)"
        >{{ notice.kind === 'unknown' ? '核对结果' : '重试' }}</Button
      >
      <button
        v-if="notice.kind === 'failed'"
        class="icon"
        aria-label="取消重试"
        @click="dismissFailure(notice)"
      >
        <X />
      </button>
    </div>
    <section v-show="!isBot">
      <div class="layout">
        <div class="paper settings">
          <h2><Palette />外观 <span class="note">共享配色、头像风格、字体和动效</span></h2>
          <div class="row" data-setting="mode">
            <div>
              <strong>配色方案</strong>
              <p>系统当前为{{ systemDark ? '深色' : '浅色' }}</p>
            </div>
            <div class="seg scheme" aria-label="配色方案">
              <button
                v-for="s in modes"
                :key="s.id"
                :disabled="locked"
                :aria-pressed="pref.mode === s.id"
                @click="save({ mode: s.id })"
              >
                <component :is="s.icon" />{{ s.name }}
              </button>
            </div>
          </div>
          <div class="row" data-setting="theme">
            <div>
              <strong>主题</strong>
              <p>同时应用于工作台和 Bot</p>
            </div>
            <ThemePicker
              :saved="selected"
              :locked="locked"
              @preview="preview = $event"
              @choose="save({ theme: themes[$event].id })"
            />
          </div>
          <GrokSettings
            v-if="pref.theme === 'grok'"
            :color="pref.grokColor"
            :effect="pref.grokEffect"
            :dark="dark"
            :locked="locked"
            @change="save"
          />
          <div class="row" data-setting="avatarStyle">
            <div>
              <strong id="avatar-style-label">Bot 头像风格</strong>
              <p id="avatar-style-hint" role="status">
                {{ savingScope === 'avatarStyle' ? '正在保存头像风格…' : '所有助手共享，保留各自的造型和配色' }}
              </p>
            </div>
            <div class="seg avatar-styles" role="group" aria-labelledby="avatar-style-label" aria-describedby="avatar-style-hint">
              <button
                v-for="option in avatarStyles"
                :key="option.id"
                type="button"
                :disabled="locked"
                :aria-pressed="pref.avatarStyle === option.id"
                @click="pref.avatarStyle !== option.id && save({ avatarStyle: option.id })"
              >
                <BotPortrait :avatar="{ shape: 'crop', color: 'teal' }" :variant="option.id" />
                {{ option.name }}
                <Check aria-hidden="true" />
              </button>
            </div>
          </div>
          <BotInteractionSettings :key="interactionEpoch" @saved="announce()" />
          <h2><Type />字体</h2>
          <div v-for="f in fonts" :key="f.key" :data-setting="f.key" class="row">
            <div>
              <strong>{{ f.name }}</strong>
              <p>{{ f.desc }}</p>
            </div>
            <FontChoice :item="f" :name="pref[f.key]" :locked="locked" @save="save({ [f.key]: $event })" />
          </div>
          <h2><Accessibility />缩放与动效</h2>
          <div class="row" data-setting="zoom">
            <div>
              <strong>界面缩放</strong>
              <p>当前工作台的{{ entry === 'dsh' ? ' DSH 面板' : entryName + '入口' }}共用</p>
            </div>
            <div class="zoom">
              <button
                class="icon"
                aria-label="缩小"
                :disabled="saving || idx === 0"
                @click="zoom(zooms[idx - 1])"
              >
                <Minus />
              </button>
              <Choice
                :value="scale + '%'"
                :options="zooms.map((n) => n + '%')"
                label="缩放比例"
                :disabled="saving"
                @change="zoom(parseInt($event))"
              />
              <button
                class="icon"
                aria-label="放大"
                :disabled="saving || idx === zooms.length - 1"
                @click="zoom(zooms[idx + 1])"
              >
                <Plus />
              </button>
              <button
                class="icon"
                aria-label="还原 100%"
                title="还原 100%"
                :disabled="saving || scale === 100"
                @click="zoom(100)"
              >
                <RotateCcw />
              </button>
            </div>
          </div>
          <div class="row" data-setting="motion">
            <div>
              <strong>减弱动态效果</strong>
              <p>{{ systemReduce ? '系统已要求减弱' : reduced ? '使用静态反馈' : '当前使用常规动效' }}</p>
            </div>
            <Choice
              :value="pref.motion === 'reduce' ? '始终减弱' : '跟随系统'"
              :options="['跟随系统', '始终减弱']"
              label="减弱动态效果"
              :disabled="locked"
              @change="save({ motion: $event === '始终减弱' ? 'reduce' : 'system' })"
            />
          </div>
        </div>
        <div class="paper live">
          <h2>
            实时预览
            <span class="note" role="status"
              >{{ preview !== null ? '预览 · ' : '' }}{{ activeTheme.name }} · {{ darkName }}</span
            ><button
              class="icon"
              title="展开 Bot 工作区示例"
              aria-label="展开 Bot 工作区示例"
              @click="go(true)"
            >
              <Expand />
            </button>
          </h2>
          <Example :full="false" :thread="thread" @thread="thread = $event" />
          <button class="jump" @click="go(true)">查看 Bot 长对话示例<ChevronRight /></button>
        </div>
      </div>
    </section>

    <section v-show="isBot" class="bot-page">
      <div class="page-top">
        <button class="back" id="appearance-back" @click="go(false)"><ArrowLeft />返回外观设置</button>
        <span class="note">对话示例 · 消息不会发送　{{ activeTheme.name }} · {{ scale }}%</span>
      </div>
      <div class="paper">
        <Example
          v-for="t in ['私聊', '频道']"
          v-show="t === thread"
          :key="t"
          :full="true"
          :thread="t"
          @thread="thread = $event"
        />
      </div>
    </section>
    <span role="status" class="sr-only">{{ result }}</span>
  </div>
  <Dialog v-model:open="dialog">
    <DialogContent
      @open-auto-focus.prevent="focusCancel"
      @close-auto-focus.prevent="focusRestore"
      class="appearance-panel confirm"
      :show-close-button="false"
    >
      <DialogTitle>恢复全部默认？</DialogTitle>
      <div class="reset-scope" tabindex="0" aria-label="恢复范围">
        <DialogDescription
          >「{{ directory }}」的所有入口将恢复 Grok 浅色主题（绿色、柔和）、三项默认字体和跟随系统的动效设置。Bot
          头像恢复毛绒和默认交互，保留各助手的空闲表情。</DialogDescription
        >
        <p>
          本工作台的{{ entryName }}入口（含已打开的同类窗口）将恢复为
          100%。其他类型入口的缩放和其他工作台不变。
        </p>
      </div>
      <div class="end">
        <Button id="cancel-reset" variant="outline" @click="dialog = false">取消</Button
        ><Button variant="default" :disabled="locked" @click="reset()">确认恢复</Button>
      </div>
    </DialogContent>
  </Dialog>
</template>

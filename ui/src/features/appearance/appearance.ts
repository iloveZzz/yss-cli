import { computed, shallowRef, watch } from 'vue'
import { useMediaQuery, useWindowSize } from '@vueuse/core'
import {
  appearanceResponse,
  defaultAppearance,
  type Appearance,
  type AppearanceChange,
  type AppearanceEntry,
  type AppearanceResponse,
} from '@yss/protocol/appearance'
import { isDesktopElectron } from '@/services/desktop-window'
import {
  apiRequest,
  ApiError,
  currentSessionToken,
  dshReadOnlyView,
  dshWorkbenchView,
  expired,
} from '@/services/workbench'
import { getRealtimeClient } from '@/services/realtime-client'
import { themes, family, grokColors } from './palettes'
import { reduced, reduceByChoice } from './motion'

type Scope = keyof Appearance | 'reset' | 'zoom' | 'load'
export type Notice = {
  scope: Scope
  kind: 'unavailable' | 'unknown' | 'failed'
  message: string
  change?: AppearanceChange
}

function scopeOf(change: AppearanceChange): Scope {
  if ('zoom' in change) return 'zoom'
  if ('interaction' in change) return 'interactions'
  if ('reset' in change) return 'reset'
  // The shared schema permits exactly one field per patch.
  return Object.keys(change.set)[0] as keyof Appearance
}
export const entry = computed<AppearanceEntry>(() =>
  dshWorkbenchView.value ? 'dsh' : isDesktopElectron ? 'desktop' : 'browser',
)
const saved = shallowRef<AppearanceResponse>()
export const notices = shallowRef<Notice[]>([])
const unresolved = computed(() => notices.value.filter((item) => item.kind === 'unknown'))

function showNotice(item: Notice) {
  notices.value = [...notices.value.filter((other) => other.scope !== item.scope), item]
}
function clearNotice(scope: Scope) {
  notices.value = notices.value.filter((item) => item.scope !== scope)
}
export const savingScope = shallowRef<Scope>()
export const saving = computed(() => savingScope.value !== undefined)
export const transientZoom = shallowRef<number>()
export const scale = computed(() => transientZoom.value ?? saved.value?.zoom ?? 100)
const viewport = useWindowSize()
export const layoutWidth = computed(() => (viewport.width.value * 100) / scale.value)
export const shortViewport = computed(() => (viewport.height.value * 100) / scale.value < 385)
export const pref = computed(() => saved.value?.shared ?? defaultAppearance)
export const botAvatarStyle = computed(() => pref.value.avatarStyle)
export const readOnly = computed(() => expired.value || dshReadOnlyView.value || !!saved.value?.readOnly)
export const locked = computed(
  () => readOnly.value || !saved.value || saving.value || unresolved.value.length > 0,
)
export const preview = shallowRef<number | null>(null)
export const selected = computed(() =>
  Math.max(
    0,
    themes.findIndex((t) => t.id === pref.value.theme),
  ),
)
export const activeTheme = computed(() => themes[preview.value ?? selected.value])
export const systemDark = useMediaQuery('(prefers-color-scheme: dark)')
export const dark = computed(
  () => pref.value.mode === 'dark' || (pref.value.mode === 'system' && systemDark.value),
)
// The picker and the mounted workspace must resolve the same saved accent, even during preview.
export function paletteFor(theme: (typeof themes)[number]) {
  const scheme = dark.value ? 'dark' : 'light'
  const [bg, ink, accent, base] = theme[scheme]
  return [bg, ink, theme.id === 'grok' ? grokColors[pref.value.grokColor][scheme] : accent, base]
}
const palette = computed(() => paletteFor(activeTheme.value))
export const appearanceKey = computed(() =>
  [activeTheme.value.id, dark.value, palette.value[2], pref.value.ui, pref.value.code, scale.value].join('/'),
)

let lastLayout = ''
function applyAppearance() {
  const root = document.documentElement
  const t = activeTheme.value
  const [bg, ink, accent, base] = palette.value
  const original = t.id === 'classic' && !dark.value
  const p = pref.value
  const factor = scale.value / 100
  // Grok adds padding inside replies, which can also rewrap the visible paragraph.
  const layout = [p.ui, p.code, p.term, factor, t.id === 'grok'].join('\n')
  if (lastLayout && lastLayout !== layout) window.dispatchEvent(new Event('yss:before-reflow'))
  lastLayout = layout
  reduceByChoice.value = p.motion === 'reduce'
  root.dataset.theme = t.id
  if (t.id === 'grok') root.dataset.grokEffect = p.grokEffect
  else delete root.dataset.grokEffect
  root.dataset.scheme = dark.value ? 'dark' : 'light'
  root.toggleAttribute('data-tinted', !original)
  root.toggleAttribute('data-reduced', reduced.value)
  root.toggleAttribute('data-custom-ui', !!p.ui)
  root.toggleAttribute('data-custom-code', !!p.code)
  root.toggleAttribute('data-custom-terminal', !!p.term)
  root.style.zoom = factor === 1 ? '' : String(factor)
  const values = {
    bg,
    ink,
    accent,
    base,
    sans: family('ui', p.ui),
    mono: family('code', p.code),
    terminal: family('term', p.term),
    scale: String(factor),
  }
  for (const [key, value] of Object.entries(values)) root.style.setProperty('--ap-' + key, value)
  const width = window.innerWidth / factor
  root.toggleAttribute('data-ap-short', shortViewport.value)
  root.toggleAttribute('data-ap-tiny', width < 420)
  root.toggleAttribute('data-ap-narrow', width < 720)
  root.toggleAttribute('data-ap-zoom', factor !== 1)
}

let initialized = false
let request: Promise<boolean> | undefined
function accept(data: unknown, token: string) {
  const state = appearanceResponse.parse(data)
  if (expired.value || currentSessionToken() !== token || state.entry !== entry.value) return false
  if (state.revision === saved.value?.revision && state.readOnly === saved.value?.readOnly) return true
  if (state.revision >= (saved.value?.revision ?? -1)) {
    if (state.zoom !== saved.value?.zoom) transientZoom.value = undefined
    saved.value = state
  }
  return true
}

function path(zoom = false) {
  return '/api/settings/appearance' + (zoom ? '/zoom' : '') + '?entry=' + entry.value
}
export function refreshAppearance() {
  if (request) return request
  const token = currentSessionToken()
  request = apiRequest(path(), { signal: AbortSignal.timeout(4500) })
    .then((data) => {
      const ok = accept(data, token)
      if (ok && notices.value.length) clearNotice('load')
      return ok
    })
    .catch(() => {
      if (!saved.value)
        showNotice({
          scope: 'load',
          kind: 'unavailable',
          message: '无法读取外观设置，暂用默认外观。请检查连接后重试。',
        })
      return false
    })
    .finally(() => {
      request = undefined
    })
  return request
}

export async function reconcile() {
  const pending = unresolved.value
  // A read already in progress may predate the interrupted submission.
  if (request) await request
  if (!(await refreshAppearance())) return false
  // A failure for a different setting, or a newer submission, still needs its own recovery action.
  notices.value = notices.value.filter((item) => !pending.includes(item))
  return true
}
export function dismissFailure(item: Notice) {
  if (item.kind === 'failed') clearNotice(item.scope)
}

export async function saveAppearance(change: AppearanceChange) {
  const zoom = 'zoom' in change
  if (saving.value || (!zoom && locked.value)) return false
  const scope = scopeOf(change)
  if (scope === 'avatarStyle' && 'set' in change && change.set.avatarStyle === botAvatarStyle.value) {
    clearNotice('avatarStyle')
    return true
  }
  if (zoom && unresolved.value.some((item) => item.scope === 'zoom' || item.scope === 'reset')) {
    if (!(await reconcile()) || saving.value) return false
  }
  if (!saved.value || !navigator.onLine || expired.value) {
    if (zoom) transientZoom.value = change.zoom
    else
      showNotice({
        scope,
        kind: 'failed',
        message: '工作台未连接，未提交外观设置。请恢复连接后重试。',
        change,
      })
    return false
  }
  const token = currentSessionToken()
  savingScope.value = scope
  // Keep a chosen preview painted until the server acknowledges or rejects it.
  if ('set' in change && change.set.theme) {
    const id = change.set.theme
    preview.value = themes.findIndex((t) => t.id === id)
  }
  try {
    const data = await apiRequest(path(zoom), {
      body: change,
      signal: AbortSignal.timeout(6000),
      trackIntent: false,
    })
    if (!accept(data, token)) return false
    if (zoom || 'reset' in change) transientZoom.value = undefined
    if ('reset' in change) notices.value = []
    else clearNotice(scope)
    return true
  } catch (error) {
    if (currentSessionToken() !== token) return false
    const definite =
      error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408
    if (zoom && definite) transientZoom.value = change.zoom
    showNotice(
      definite
        ? { scope, kind: 'failed', message: error.message || '外观未保存，已保留原设置。', change }
        : { scope, kind: 'unknown', message: '保存结果待核对。请先读取最新设置，再继续修改。', change },
    )
    if (definite) void refreshAppearance()
    return false
  } finally {
    savingScope.value = undefined
    preview.value = null
  }
}

export async function initializeAppearance() {
  if (initialized) return
  initialized = true
  watch([pref, activeTheme, dark, scale, reduced], applyAppearance, { immediate: true, flush: 'sync' })
  watch(readOnly, (value) => {
    if (value) preview.value = null
  })
  window.addEventListener('resize', applyAppearance)
  if (expired.value) return
  let timer: number | undefined
  function sync() {
    if (expired.value || timer !== undefined) return
    timer = window.setTimeout(async () => {
      timer = undefined
      if (request) await request
      if (unresolved.value.length) await reconcile()
      else await refreshAppearance()
    }, 70)
  }
  window.addEventListener('focus', sync)
  window.addEventListener('online', sync)
  window.addEventListener('pageshow', sync)
  getRealtimeClient().subscribe('directory', (event) => {
    if (event.type === 'resync' || !event.aggregateId || event.aggregateId === 'appearance') sync()
  })
  // Reconcile missed notifications after WS disconnect or sleep.
  window.setInterval(() => {
    if (!document.hidden) sync()
  }, 15000)
  await refreshAppearance()
}

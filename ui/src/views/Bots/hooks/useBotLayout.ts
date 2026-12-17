import { computed, reactive, type Ref } from 'vue'

export const botPaneLimits = {
  nav: { min: 200, max: 420, default: 320 },
  matter: { min: 300, max: 480, default: 356 },
  settings: { min: 280, max: 520, default: 380 },
  canvas: { min: 380, max: 920, default: 560 },
} as const

type Pane = keyof typeof botPaneLimits

export interface BotLayoutPreferences {
  // Only store explicit pixel widths. Omitted sides follow the usable window.
  navWidth?: number
  settingsWidth?: number
  matterWidth: number
  canvasWidth: number
  navCollapsed: boolean
  navManual?: boolean
  settingsCollapsed: boolean
}

const STORAGE_KEY = 'yss.bots.layout.v1'

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

function savedWidth(pane: 'nav' | 'settings', value: unknown, legacy: boolean) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return
  // Older layouts persisted both defaults even when only toggling a pane.
  if (legacy && (pane === 'nav' ? value === 260 || value === 310 : value === 340)) return
  const { min, max, default: fallback } = botPaneLimits[pane]
  return clamp(value, min, max, fallback)
}

function readStoredLayout(): BotLayoutPreferences {
  const defaults: BotLayoutPreferences = {
    matterWidth: botPaneLimits.matter.default,
    canvasWidth: botPaneLimits.canvas.default,
    navCollapsed: false,
    settingsCollapsed: false,
  }
  if (typeof window === 'undefined') return defaults
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as (Partial<BotLayoutPreferences> & { adaptiveWidths?: boolean }) | null
    if (!parsed || typeof parsed !== 'object') return defaults
    const legacy = parsed.adaptiveWidths !== true
    return {
      navWidth: savedWidth('nav', parsed.navWidth, legacy),
      settingsWidth: savedWidth('settings', parsed.settingsWidth, legacy),
      matterWidth: clamp(Number(parsed.matterWidth), botPaneLimits.matter.min, botPaneLimits.matter.max, defaults.matterWidth),
      canvasWidth: clamp(Number(parsed.canvasWidth), botPaneLimits.canvas.min, botPaneLimits.canvas.max, defaults.canvasWidth),
      navCollapsed: parsed.navCollapsed === true,
      navManual: parsed.navManual === true || parsed.navCollapsed === true,
      settingsCollapsed: parsed.settingsCollapsed === true,
    }
  } catch {
    return defaults
  }
}

export function useBotLayout(windowWidth: Readonly<Ref<number>>) {
  const state = reactive<BotLayoutPreferences>(readStoredLayout())
  const layout = computed(() => {
    // Above 1280px give the sides 20px and 30px per extra 160px.
    // Keep the previous overview threshold on smaller windows.
    const extra = windowWidth.value - 1280
    const { nav, settings } = botPaneLimits
    return {
      ...state,
      navWidth: state.navWidth ?? clamp(nav.default + extra / 8, 310, nav.max, nav.default),
      settingsWidth: state.settingsWidth ?? clamp(settings.default + extra * 3 / 16, settings.default, settings.max, settings.default),
    }
  })

  function persist() {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state, adaptiveWidths: true }))
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }

  function saveWidth(pane: Pane, width: number) {
    const limits = botPaneLimits[pane]
    state[`${pane}Width`] = clamp(width, limits.min, limits.max, limits.default)
    persist()
  }

  function resetWidth(pane: Pane) {
    if (pane === 'nav' || pane === 'settings') delete state[`${pane}Width`]
    else state[`${pane}Width`] = botPaneLimits[pane].default
    persist()
  }

  function setNavCollapsed(collapsed: boolean) {
    state.navManual = true
    state.navCollapsed = collapsed
    persist()
  }

  function setSettingsCollapsed(collapsed: boolean) {
    state.settingsCollapsed = collapsed
    persist()
  }

  return { layout, saveWidth, resetWidth, setNavCollapsed, setSettingsCollapsed }
}

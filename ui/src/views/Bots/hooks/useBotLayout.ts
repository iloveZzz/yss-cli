import { reactive } from 'vue'

export const botPaneLimits = {
  nav: { min: 200, max: 420, default: 260 },
  matter: { min: 300, max: 480, default: 356 },
  settings: { min: 280, max: 520, default: 340 },
  canvas: { min: 380, max: 920, default: 560 },
} as const

export interface BotLayoutPreferences {
  navWidth: number
  settingsWidth: number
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

function readStoredLayout(): BotLayoutPreferences {
  const defaults: BotLayoutPreferences = {
    navWidth: botPaneLimits.nav.default,
    settingsWidth: botPaneLimits.settings.default,
    matterWidth: botPaneLimits.matter.default,
    canvasWidth: botPaneLimits.canvas.default,
    navCollapsed: false,
    settingsCollapsed: false,
  }
  if (typeof window === 'undefined') return defaults
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<BotLayoutPreferences> | null
    if (!parsed || typeof parsed !== 'object') return defaults
    return {
      navWidth: clamp(Number(parsed.navWidth), botPaneLimits.nav.min, botPaneLimits.nav.max, defaults.navWidth),
      settingsWidth: clamp(Number(parsed.settingsWidth), botPaneLimits.settings.min, botPaneLimits.settings.max, defaults.settingsWidth),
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

export function useBotLayout() {
  const state = reactive<BotLayoutPreferences>(readStoredLayout())

  function persist() {
    if (typeof window === 'undefined') return
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        navWidth: state.navWidth,
        settingsWidth: state.settingsWidth,
        matterWidth: state.matterWidth,
        canvasWidth: state.canvasWidth,
        navCollapsed: state.navCollapsed,
        navManual: state.navManual,
        settingsCollapsed: state.settingsCollapsed,
      }))
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }

  function saveWidth(pane: keyof typeof botPaneLimits, width: number) {
    const limits = botPaneLimits[pane]
    state[`${pane}Width`] = clamp(width, limits.min, limits.max, limits.default)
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

  return { layout: state, saveWidth, setNavCollapsed, setSettingsCollapsed }
}

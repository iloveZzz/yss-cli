import { reactive } from 'vue'

export const botPaneLimits = {
  nav: { min: 200, max: 420, default: 260 },
  settings: { min: 280, max: 520, default: 340 },
  canvas: { min: 380, max: 920, default: 560 },
} as const

export interface BotLayoutPreferences {
  navWidth: number
  settingsWidth: number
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
        canvasWidth: state.canvasWidth,
        navCollapsed: state.navCollapsed,
        navManual: state.navManual,
        settingsCollapsed: state.settingsCollapsed,
      }))
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }

  function recordNavWidth(size: number) {
    if (!Number.isFinite(size)) return
    const next = Math.round(size)
    if (next < botPaneLimits.nav.min || next > botPaneLimits.nav.max) return
    state.navWidth = next
  }

  function recordSettingsWidth(size: number) {
    if (!Number.isFinite(size)) return
    const next = Math.round(size)
    if (next < botPaneLimits.settings.min || next > botPaneLimits.settings.max) return
    state.settingsWidth = next
  }

  function recordCanvasWidth(size: number) {
    if (!Number.isFinite(size)) return
    const next = Math.round(size)
    if (next < botPaneLimits.canvas.min || next > botPaneLimits.canvas.max) return
    state.canvasWidth = next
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

  function resetNavWidth() {
    state.navWidth = botPaneLimits.nav.default
    persist()
    return state.navWidth
  }

  function resetSettingsWidth() {
    state.settingsWidth = botPaneLimits.settings.default
    persist()
    return state.settingsWidth
  }

  function resetCanvasWidth() {
    state.canvasWidth = botPaneLimits.canvas.default
    persist()
    return state.canvasWidth
  }

  return {
    layout: state,
    persist,
    recordNavWidth,
    recordSettingsWidth,
    recordCanvasWidth,
    setNavCollapsed,
    setSettingsCollapsed,
    resetNavWidth,
    resetSettingsWidth,
    resetCanvasWidth,
  }
}

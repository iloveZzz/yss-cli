import { computed, nextTick, onBeforeUnmount, onMounted, reactive, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import type { BotCanvasSnapshot, BotConversationView } from '@/services/workbench-bots'
import { explicitlyRequestsCanvas } from '@/features/assistant-conversation'
import type { AssistantVisualHost, CanvasOpenRequest, DiagramInspectTarget } from '@/features/assistant-conversation'

export type RightPaneMode = 'closed' | 'settings' | 'canvas' | 'diagram' | 'browser' | 'skill'

interface PerConversationCanvasState {
  activeLogicalId: string
  activeVersion: number | null
  manuallyClosed: boolean
  unreadLogicalIds: Set<string>
  lastCanvasOpen: boolean
  lastBrowserOpen: boolean
  browserManuallyClosed: boolean
}

export interface CanvasPaneHandle {
  hasOpenMenu(): boolean
  closeOpenMenu(): boolean
  focusHeader(): void
}

export interface DiagramPaneHandle {
  focusHeader(): void
}

export interface UseBotVisualizationOptions {
  selected: Ref<string>
  view: Ref<BotConversationView | undefined>
  wideSettings: Ref<boolean>
  canWriteSession: ComputedRef<boolean>
  settingsHasUnsavedChanges: ComputedRef<boolean>
  hasSettingsOwner: ComputedRef<boolean>
  getLayoutSettingsCollapsed: () => boolean
  setLayoutSettingsCollapsed: (collapsed: boolean) => void
  getCanvasPane: () => CanvasPaneHandle | null
  getDiagramPane: () => DiagramPaneHandle | null
  isFocusInsideVisualPane: () => boolean
}

export function useBotVisualization(options: UseBotVisualizationOptions) {
  const rightPaneMode = shallowRef<RightPaneMode>(
    options.wideSettings.value && !options.getLayoutSettingsCollapsed() ? 'settings' : 'closed',
  )
  const visualFullscreen = shallowRef(false)
  const diagramTarget = shallowRef<DiagramInspectTarget | null>(null)
  const modeBeforeDiagram = shallowRef<'closed' | 'settings' | 'canvas' | 'browser' | 'skill'>('closed')
  const newVersionToast = shallowRef<{ logicalId: string; title: string; version: number } | null>(null)
  const liveCanvasesByConv = reactive<Record<string, BotCanvasSnapshot[]>>({})
  const convStates = reactive<Record<string, PerConversationCanvasState>>({})
  const knownReadyIdsByConv = new Map<string, Set<string>>()

  let lastCanvasTriggerEl: HTMLElement | null = null
  let toastTimer: ReturnType<typeof setTimeout> | undefined
  let savedBodyOverflow: string | null = null

  function ensureConvState(convId: string): PerConversationCanvasState {
    if (!convStates[convId]) {
      convStates[convId] = {
        activeLogicalId: '',
        activeVersion: null,
        manuallyClosed: false,
        unreadLogicalIds: new Set<string>(),
        lastCanvasOpen: false,
        lastBrowserOpen: false,
        browserManuallyClosed: false,
      }
    }
    return convStates[convId]
  }

  const currentConvId = computed(() => options.view.value?.conversation.id ?? options.selected.value ?? '')

  const allSnapshots = computed<BotCanvasSnapshot[]>(() => {
    const convId = currentConvId.value
    const persisted = options.view.value?.canvases ?? []
    const live = (convId ? liveCanvasesByConv[convId] : undefined) ?? []
    if (!live.length) return persisted
    const persistedKeys = new Set(persisted.map(s => `${s.roundId}:${s.indexInRound}`))
    const remainingLive = live.filter(s => !persistedKeys.has(`${s.roundId}:${s.indexInRound}`))
    return [...persisted, ...remainingLive]
  })

  const readySnapshots = computed(() =>
    allSnapshots.value.filter(s => s.status === 'ready' && s.version !== null && (typeof s.html === 'string' || typeof s.report === 'string')),
  )

  const latestVersionByLogical = computed<Record<string, number>>(() => {
    const map: Record<string, number> = {}
    for (const snap of readySnapshots.value) {
      if (snap.version === null) continue
      const cur = map[snap.logicalId] ?? 0
      if (snap.version > cur) map[snap.logicalId] = snap.version
    }
    return map
  })

  const validLogicalCanvasCount = computed(() => Object.keys(latestVersionByLogical.value).length)

  const currentConvState = computed<PerConversationCanvasState>(() => {
    const id = currentConvId.value || '__none__'
    return ensureConvState(id)
  })

  const activeLogicalId = computed(() => {
    const state = currentConvState.value
    if (state.activeLogicalId && latestVersionByLogical.value[state.activeLogicalId] !== undefined) {
      return state.activeLogicalId
    }
    const lastReady = readySnapshots.value[readySnapshots.value.length - 1]
    return lastReady?.logicalId ?? ''
  })

  const activeVersion = computed(() => {
    const state = currentConvState.value
    const logicalId = activeLogicalId.value
    if (!logicalId) return null
    if (state.activeVersion !== null && readySnapshots.value.some(s => s.logicalId === logicalId && s.version === state.activeVersion)) {
      return state.activeVersion
    }
    return latestVersionByLogical.value[logicalId] ?? null
  })

  const unreadLogicalIds = computed(() => currentConvState.value.unreadLogicalIds)
  const hasUnreadCanvasUpdates = computed(() => currentConvState.value.unreadLogicalIds.size > 0)

  const settingsOpen = computed({
    get: () => rightPaneMode.value === 'settings',
    set: (open: boolean) => { toggleSettingsPane(open) },
  })

  const showDesktopSettings = computed(() =>
    Boolean(options.wideSettings.value && rightPaneMode.value === 'settings' && options.hasSettingsOwner.value),
  )

  const showDesktopVisualPane = computed(() =>
    Boolean(
      options.wideSettings.value
      && ((rightPaneMode.value === 'canvas' && validLogicalCanvasCount.value > 0)
        || (rightPaneMode.value === 'diagram' && diagramTarget.value)
        || ((rightPaneMode.value === 'browser' || rightPaneMode.value === 'skill') && Boolean(currentConvId.value))),
    ),
  )

  const showMobileVisualDrawer = computed(() =>
    Boolean(
      !options.wideSettings.value
      && ((rightPaneMode.value === 'canvas' && validLogicalCanvasCount.value > 0)
        || (rightPaneMode.value === 'diagram' && diagramTarget.value)
        || ((rightPaneMode.value === 'browser' || rightPaneMode.value === 'skill') && Boolean(currentConvId.value))),
    ),
  )

  function showToast(logicalId: string, title: string, version: number) {
    newVersionToast.value = { logicalId, title, version }
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { newVersionToast.value = null }, 6000)
  }

  function dismissToast() {
    newVersionToast.value = null
    clearTimeout(toastTimer)
  }

  function toggleSettingsPane(next?: boolean) {
    const target = typeof next === 'boolean' ? next : rightPaneMode.value !== 'settings'
    visualFullscreen.value = false
    if (target) {
      // Switching to settings does NOT set canvas manuallyClosed (RQ-VIZ-02).
      rightPaneMode.value = 'settings'
      if (options.wideSettings.value) options.setLayoutSettingsCollapsed(false)
    } else if (rightPaneMode.value === 'settings') {
      rightPaneMode.value = 'closed'
      if (options.wideSettings.value) options.setLayoutSettingsCollapsed(true)
    }
  }

  function openCanvas(request: CanvasOpenRequest) {
    const convId = currentConvId.value
    if (!convId) return
    if (request.liveSnapshot) {
      const list = liveCanvasesByConv[convId] ?? []
      const filtered = list.filter(item => item.id !== request.liveSnapshot!.id)
      liveCanvasesByConv[convId] = [...filtered, request.liveSnapshot]
    }
    const state = ensureConvState(convId)
    // Manual reopen lifts manual-close suppression (RQ-VIZ-02).
    state.manuallyClosed = false
    state.activeLogicalId = request.logicalId
    state.activeVersion = request.version ?? latestVersionByLogical.value[request.logicalId] ?? null
    state.unreadLogicalIds.delete(request.logicalId)
    state.lastCanvasOpen = true
    if (request.triggerEl) lastCanvasTriggerEl = request.triggerEl
    dismissToast()
    rightPaneMode.value = 'canvas'
    void nextTick(() => {
      options.getCanvasPane()?.focusHeader()
    })
  }

  function toggleCanvasFromTopbar(triggerEl?: HTMLElement | null) {
    if (rightPaneMode.value === 'canvas') {
      closeCanvas(true)
      return
    }
    const logicalId = activeLogicalId.value
    if (!logicalId) return
    openCanvas({
      logicalId,
      version: activeVersion.value,
      triggerEl: triggerEl ?? null,
    })
  }

  function selectCanvas(logicalId: string, version: number | null) {
    const convId = currentConvId.value
    if (!convId) return
    const state = ensureConvState(convId)
    state.activeLogicalId = logicalId
    state.activeVersion = version ?? latestVersionByLogical.value[logicalId] ?? null
    state.unreadLogicalIds.delete(logicalId)
    if (newVersionToast.value?.logicalId === logicalId) dismissToast()
  }

  function closeCanvas(userInitiated = true) {
    const convId = currentConvId.value
    if (convId) {
      const state = ensureConvState(convId)
      state.lastCanvasOpen = false
      // Only explicitly closing the canvas container sets the manual-close suppression flag (RQ-VIZ-02).
      if (userInitiated && options.wideSettings.value) {
        state.manuallyClosed = true
      }
    }
    visualFullscreen.value = false
    rightPaneMode.value = 'closed'
    const trigger = lastCanvasTriggerEl
    lastCanvasTriggerEl = null
    if (trigger?.isConnected) {
      void nextTick(() => trigger.focus({ preventScroll: true }))
    }
  }

  function openDiagram(target: DiagramInspectTarget) {
    if (rightPaneMode.value !== 'diagram') {
      modeBeforeDiagram.value = rightPaneMode.value
    }
    diagramTarget.value = target
    rightPaneMode.value = 'diagram'
    void nextTick(() => {
      options.getDiagramPane()?.focusHeader()
    })
  }

  function openBrowserPane(autoTriggered = false) {
    const convId = currentConvId.value
    if (!convId) return
    const state = ensureConvState(convId)
    if (autoTriggered && (state.browserManuallyClosed || rightPaneMode.value !== 'closed')) return
    if (!autoTriggered) state.browserManuallyClosed = false
    state.lastBrowserOpen = true
    rightPaneMode.value = 'browser'
  }

  function closeBrowserPane(userInitiated = true) {
    const convId = currentConvId.value
    if (convId) {
      const state = ensureConvState(convId)
      state.lastBrowserOpen = false
      if (userInitiated) state.browserManuallyClosed = true
    }
    visualFullscreen.value = false
    if (rightPaneMode.value === 'browser') rightPaneMode.value = 'closed'
  }

  function toggleBrowserPane() {
    if (rightPaneMode.value === 'browser') closeBrowserPane(true)
    else openBrowserPane(false)
  }

  function resetBrowserManualSuppression(convId?: string) {
    const id = convId ?? currentConvId.value
    if (!id) return
    ensureConvState(id).browserManuallyClosed = false
  }

  function closeDiagram() {
    const trigger = diagramTarget.value?.triggerEl
    visualFullscreen.value = false
    // Closing diagram restores previous canvas/browser cleanly and NEVER sets close suppression (RQ-VIZ-02).
    const restore = modeBeforeDiagram.value
    diagramTarget.value = null
    if (restore === 'browser' && currentConvId.value) {
      rightPaneMode.value = 'browser'
    } else if (restore === 'canvas' && validLogicalCanvasCount.value > 0) {
      rightPaneMode.value = 'canvas'
    } else if (restore === 'settings' && options.wideSettings.value && options.hasSettingsOwner.value) {
      rightPaneMode.value = 'settings'
    } else {
      rightPaneMode.value = 'closed'
    }
    if (trigger?.isConnected) {
      void nextTick(() => trigger.focus({ preventScroll: true }))
    }
  }

  function toggleFullscreen() {
    if (rightPaneMode.value !== 'canvas' && rightPaneMode.value !== 'diagram' && rightPaneMode.value !== 'browser' && rightPaneMode.value !== 'skill') return
    visualFullscreen.value = !visualFullscreen.value
  }

  // Handle conversation switch: preserve per-conversation canvas state cleanly without leaking across sessions (FR-06.4 / AC-09).
  watch(currentConvId, (nextId, prevId) => {
    if (nextId === prevId) return
    visualFullscreen.value = false
    dismissToast()
    if (rightPaneMode.value === 'diagram') {
      diagramTarget.value = null
      rightPaneMode.value = 'closed'
    }
    if (prevId && convStates[prevId]) {
      convStates[prevId].lastCanvasOpen = rightPaneMode.value === 'canvas'
      convStates[prevId].lastBrowserOpen = rightPaneMode.value === 'browser'
    }
    if (!nextId) {
      if (rightPaneMode.value === 'canvas' || rightPaneMode.value === 'browser') rightPaneMode.value = 'closed'
      return
    }
    const nextState = ensureConvState(nextId)
    if (rightPaneMode.value === 'canvas') {
      if (!nextState.lastCanvasOpen || !options.wideSettings.value) {
        rightPaneMode.value = nextState.lastBrowserOpen && options.wideSettings.value ? 'browser' : 'closed'
      }
    } else if (rightPaneMode.value === 'browser') {
      if (!nextState.lastBrowserOpen || !options.wideSettings.value) {
        rightPaneMode.value = nextState.lastCanvasOpen && validLogicalCanvasCount.value > 0 && options.wideSettings.value ? 'canvas' : 'closed'
      }
    } else if (options.wideSettings.value && rightPaneMode.value === 'closed') {
      if (nextState.lastBrowserOpen) {
        rightPaneMode.value = 'browser'
      } else if (nextState.lastCanvasOpen && validLogicalCanvasCount.value > 0) {
        rightPaneMode.value = 'canvas'
      }
    }
  })

  // Handle viewport breakpoint crossing (`>= 1280px` vs `< 1280px`).
  watch(options.wideSettings, (wide) => {
    visualFullscreen.value = false
    if (!wide) {
      // Never leave desktop settings/canvas/browser auto-expanded when dropping below 1280px.
      if (rightPaneMode.value === 'settings' || rightPaneMode.value === 'canvas' || rightPaneMode.value === 'browser') {
        rightPaneMode.value = 'closed'
      }
    } else if (rightPaneMode.value === 'closed') {
      const convId = currentConvId.value
      const state = convId ? convStates[convId] : undefined
      if (state?.lastBrowserOpen) {
        rightPaneMode.value = 'browser'
      } else if (state?.lastCanvasOpen && validLogicalCanvasCount.value > 0) {
        rightPaneMode.value = 'canvas'
      } else if (!options.getLayoutSettingsCollapsed() && options.hasSettingsOwner.value) {
        rightPaneMode.value = 'settings'
      }
    }
  })

  // 5-condition gentle auto-open & non-intrusive update watcher (FR-05.2 / OQ-VIZ-07 / RQ-VIZ-02 / AC-08 / AC-09).
  watch(
    () => {
      const convView = options.view.value
      if (!convView) return null
      return {
        convId: convView.conversation.id,
        ready: (convView.canvases ?? []).filter(s => s.status === 'ready' && s.version !== null),
        rounds: convView.rounds,
      }
    },
    (snapshot) => {
      if (!snapshot) return
      const { convId, ready, rounds } = snapshot
      const state = ensureConvState(convId)

      // Prune resolved live canvases once persisted records arrive.
      if (liveCanvasesByConv[convId]?.length) {
        const persistedKeys = new Set((options.view.value?.canvases ?? []).map(s => `${s.roundId}:${s.indexInRound}`))
        liveCanvasesByConv[convId] = liveCanvasesByConv[convId].filter(s => !persistedKeys.has(`${s.roundId}:${s.indexInRound}`))
      }

      const known = knownReadyIdsByConv.get(convId)
      if (!known) {
        // First hydration for this conversation: record existing historical snapshots silently (never auto-open historical canvases).
        knownReadyIdsByConv.set(convId, new Set(ready.map(s => s.id)))
        if (ready.length && !state.activeLogicalId) {
          const last = ready[ready.length - 1]
          state.activeLogicalId = last.logicalId
          state.activeVersion = last.version
        }
        return
      }

      const newlyReady = ready.filter(s => !known.has(s.id))
      for (const s of newlyReady) known.add(s.id)
      if (!newlyReady.length) return

      // Single-round multi-canvas focuses the LAST valid canvas settled (FR-05.2).
      const target = newlyReady[newlyReady.length - 1]
      const targetRound = rounds.find(r => r.id === target.roundId)
      // Explicit canvas request in this turn lifts manual-close suppression (RQ-VIZ-02).
      if (targetRound && explicitlyRequestsCanvas(targetRound.bot.prompt)) {
        state.manuallyClosed = false
      }

      // Check if we are staying on the producing conversation right now.
      if (convId !== options.selected.value) return

      // Case A: Canvas is already open.
      if (rightPaneMode.value === 'canvas') {
        const prevMaxForActive = ready
          .filter(s => s.logicalId === state.activeLogicalId && !newlyReady.some(n => n.id === s.id))
          .reduce((max, s) => Math.max(max, s.version ?? 0), 0)
        const wasOnLatestOfTarget = state.activeLogicalId === target.logicalId
          && (state.activeVersion === null || state.activeVersion >= prevMaxForActive)

        if (wasOnLatestOfTarget) {
          // Smoothly refresh to vN without stealing focus!
          state.activeLogicalId = target.logicalId
          state.activeVersion = target.version
          showToast(target.logicalId, target.title, target.version ?? 1)
        } else {
          // User is inspecting another canvas or older v1: do NOT interrupt, just light badge + toast (FR-05.2 / AC-09).
          for (const item of newlyReady) state.unreadLogicalIds.add(item.logicalId)
          showToast(target.logicalId, target.title, target.version ?? 1)
        }
        return
      }

      // Case B: Currently inspecting a chart/mermaid diagram -> do NOT force-switch!
      if (rightPaneMode.value === 'diagram') {
        for (const item of newlyReady) state.unreadLogicalIds.add(item.logicalId)
        showToast(target.logicalId, target.title, target.version ?? 1)
        return
      }

      // Case C: Right slot is closed or in settings -> evaluate all 5 gentle auto-open conditions (FR-05.2 / AC-08):
      // 1. Same conversation (verified above)
      // 2. Wide desktop split (>= 1280px)
      // 3. Active writable session (non-archived, non-invalidated, non-stalled, non-DSH-readonly)
      // 4. Right settings has no unsaved edits
      // 5. Not manually closed in this conversation
      const canAutoOpen = options.wideSettings.value
        && options.canWriteSession.value
        && !options.settingsHasUnsavedChanges.value
        && !state.manuallyClosed

      if (canAutoOpen) {
        state.activeLogicalId = target.logicalId
        state.activeVersion = target.version
        state.lastCanvasOpen = true
        state.unreadLogicalIds.delete(target.logicalId)
        rightPaneMode.value = 'canvas'
        // IMPORTANT: NEVER steal composer/reading focus during gentle auto-open!
      } else {
        for (const item of newlyReady) state.unreadLogicalIds.add(item.logicalId)
      }
    },
    { immediate: true },
  )

  // Lock background page scroll while mobile/narrow fullscreen drawer is open (FR-05.3 / AC-08).
  watch(showMobileVisualDrawer, (open) => {
    if (typeof document === 'undefined') return
    if (open) {
      if (savedBodyOverflow === null) savedBodyOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    } else if (savedBodyOverflow !== null) {
      document.body.style.overflow = savedBodyOverflow
      savedBodyOverflow = null
    }
  })

  // 4-layer Escape handler (FR-08 / AC-13):
  // 1. Close open dropdown menu inside canvas header
  // 2. Exit fullscreen
  // 3. Close diagram viewer (restoring previous canvas cleanly)
  // 4. Close canvas drawer (< 1280px) or collapse desktop canvas if focus is inside visual pane
  function onWindowKeydown(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    if (rightPaneMode.value === 'browser' || rightPaneMode.value === 'skill') {
      if (!visualFullscreen.value) return
      const activeEl = document.activeElement
      const inInput = activeEl instanceof HTMLElement && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.isContentEditable)
      if (inInput) return
      event.preventDefault()
      event.stopPropagation()
      visualFullscreen.value = false
      return
    }
    if (rightPaneMode.value !== 'canvas' && rightPaneMode.value !== 'diagram') return

    if (rightPaneMode.value === 'canvas' && options.getCanvasPane()?.closeOpenMenu()) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (visualFullscreen.value) {
      event.preventDefault()
      event.stopPropagation()
      visualFullscreen.value = false
      return
    }
    if (rightPaneMode.value === 'diagram') {
      event.preventDefault()
      event.stopPropagation()
      closeDiagram()
      return
    }
    if (rightPaneMode.value === 'canvas' && (!options.wideSettings.value || options.isFocusInsideVisualPane())) {
      event.preventDefault()
      event.stopPropagation()
      closeCanvas(true)
    }
  }

  onMounted(() => {
    window.addEventListener('keydown', onWindowKeydown)
  })

  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onWindowKeydown)
    clearTimeout(toastTimer)
    if (savedBodyOverflow !== null && typeof document !== 'undefined') {
      document.body.style.overflow = savedBodyOverflow
      savedBodyOverflow = null
    }
  })

  const visualHost: AssistantVisualHost = {
    openDiagram,
    openCanvas,
  }

  return {
    rightPaneMode,
    settingsOpen,
    visualFullscreen,
    diagramTarget,
    modeBeforeDiagram,
    newVersionToast,
    allSnapshots,
    readySnapshots,
    latestVersionByLogical,
    validLogicalCanvasCount,
    activeLogicalId,
    activeVersion,
    unreadLogicalIds,
    hasUnreadCanvasUpdates,
    showDesktopSettings,
    showDesktopVisualPane,
    showMobileVisualDrawer,
    visualHost,
    toggleSettingsPane,
    toggleCanvasFromTopbar,
    openCanvas,
    selectCanvas,
    closeCanvas,
    openDiagram,
    closeDiagram,
    openBrowserPane,
    closeBrowserPane,
    toggleBrowserPane,
    resetBrowserManualSuppression,
    toggleFullscreen,
    dismissToast,
  }
}

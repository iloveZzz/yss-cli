/* global yssCuaGuide */
(() => {
  const el = id => document.getElementById(id)

  const stepPill = el('step-pill')
  const modePill = el('mode-pill')
  const closeBtn = el('close-btn')
  const tabScreen = el('tab-screen')
  const tabAx = el('tab-ax')
  const dotScreen = el('dot-screen')
  const dotAx = el('dot-ax')
  const guideActive = el('guide-active')
  const guideDone = el('guide-done')
  const stepHeading = el('step-heading')
  const stepSubtitle = el('step-subtitle')
  const dragCard = el('drag-card')
  const appName = el('app-name')
  const appFilename = el('app-filename')
  const dragHintText = el('drag-hint-text')
  const dragUnavailable = el('drag-unavailable')
  const liveDot = el('live-dot')
  const liveText = el('live-text')
  const refreshBtn = el('refresh-btn')
  const noticeBox = el('notice-box')
  const errorBox = el('error-box')
  const relaunchBox = el('relaunch-box')
  const relaunchBtn = el('relaunch-btn')
  const openSettingsBtn = el('open-settings-btn')
  const revealFinderBtn = el('reveal-finder-btn')
  const bundleIdCode = el('bundle-id-code')
  const resetStep1 = el('reset-step-1')
  const resetStep2 = el('reset-step-2')
  const resetArmBtn = el('reset-arm-btn')
  const resetConfirmBtn = el('reset-confirm-btn')
  const resetCancelBtn = el('reset-cancel-btn')
  const doneDesc = el('done-desc')
  const doneCloseBtn = el('done-close-btn')

  let currentState = null

  function render(state) {
    currentState = state
    if (!state) return

    modePill.textContent =
      state.mode === 'embedded' ? `嵌入模式 · ${state.ownerLabel}` : `独立模式 · ${state.ownerLabel}`

    tabScreen.className = 'step-tab' + (state.screenRecordingGranted ? ' granted' : state.activeStep === 'screen_recording' ? ' active' : '')
    tabAx.className = 'step-tab' + (state.accessibilityGranted ? ' granted' : state.activeStep === 'accessibility' ? ' active' : '')
    dotScreen.textContent = state.screenRecordingGranted ? '✓' : '1'
    dotAx.textContent = state.accessibilityGranted ? '✓' : '2'

    if (state.allGranted || state.activeStep === 'done') {
      stepPill.textContent = '已完成'
      guideActive.classList.add('hidden')
      guideDone.classList.remove('hidden')
      doneDesc.textContent = `「屏幕录制」与「辅助功能」均已授予给 ${state.ownerLabel}，现在可以正常使用 Computer Use。`
      return
    }

    guideActive.classList.remove('hidden')
    guideDone.classList.add('hidden')

    const isScreen = state.activeStep === 'screen_recording'
    const permName = isScreen ? '屏幕录制' : '辅助功能'
    const permGranted = isScreen ? state.screenRecordingGranted : state.accessibilityGranted
    stepPill.textContent = `第 ${state.stepIndex}/${state.totalSteps} 步`
    stepHeading.textContent = `拖入应用以授予「${permName}」`
    stepSubtitle.textContent = isScreen
      ? `让 YSSBot 看到应用窗口。按住下方「${state.ownerLabel}」卡片，直接拖进系统设置「屏幕录制」列表并开启开关。`
      : `让 YSSBot 点击和输入。按住下方「${state.ownerLabel}」卡片，直接拖进系统设置「辅助功能」列表并开启开关。`

    appName.textContent = state.ownerLabel
    appFilename.textContent = state.appFileName
    dragHintText.textContent = `← 按住拖入系统设置「${permName}」列表松手`
    bundleIdCode.textContent = state.bundleId

    if (state.canNativeDrag) {
      dragCard.classList.remove('disabled')
      dragCard.setAttribute('draggable', 'true')
      dragUnavailable.classList.add('hidden')
    } else {
      dragCard.classList.add('disabled')
      dragCard.setAttribute('draggable', 'false')
      dragUnavailable.textContent = state.dragUnavailableReason || '暂无法直接拖出，请使用下方「在访达中显示」。'
      dragUnavailable.classList.remove('hidden')
    }

    if (permGranted) {
      liveDot.classList.add('granted')
      liveText.textContent = `「${permName}」已授权`
    } else {
      liveDot.classList.remove('granted')
      liveText.textContent = state.checking ? '正在检测授权状态…' : `等待「${permName}」授权（每 1.5 秒自动静默复检）`
    }

    if (state.notice) {
      noticeBox.textContent = state.notice
      noticeBox.classList.remove('hidden')
    } else {
      noticeBox.classList.add('hidden')
    }

    if (state.error) {
      errorBox.textContent = state.error
      errorBox.classList.remove('hidden')
    } else {
      errorBox.classList.add('hidden')
    }

    // Show one-click relaunch button on Screen Recording step in embedded mode
    if (isScreen && state.mode === 'embedded' && !state.screenRecordingGranted) {
      relaunchBox.classList.remove('hidden')
    } else {
      relaunchBox.classList.add('hidden')
    }
  }

  dragCard.addEventListener('dragstart', event => {
    event.preventDefault()
    if (currentState && currentState.canNativeDrag) {
      yssCuaGuide.startDrag()
    }
  })

  tabScreen.addEventListener('click', () => {
    void yssCuaGuide.action({ action: 'select_step', permission: 'screen_recording' })
  })

  tabAx.addEventListener('click', () => {
    void yssCuaGuide.action({ action: 'select_step', permission: 'accessibility' })
  })

  openSettingsBtn.addEventListener('click', () => {
    const perm = currentState && currentState.activeStep === 'accessibility' ? 'accessibility' : 'screen_recording'
    void yssCuaGuide.action({ action: 'open_settings', permission: perm })
  })

  revealFinderBtn.addEventListener('click', () => {
    void yssCuaGuide.action({ action: 'reveal_in_finder' })
  })

  refreshBtn.addEventListener('click', () => {
    void yssCuaGuide.action({ action: 'refresh' })
  })

  relaunchBtn.addEventListener('click', () => {
    relaunchBtn.disabled = true
    relaunchBtn.textContent = '正在重启工作台…'
    void yssCuaGuide.action({ action: 'relaunch' })
  })

  resetArmBtn.addEventListener('click', () => {
    resetStep1.classList.add('hidden')
    resetStep2.classList.remove('hidden')
  })

  resetCancelBtn.addEventListener('click', () => {
    resetStep2.classList.add('hidden')
    resetStep1.classList.remove('hidden')
  })

  resetConfirmBtn.addEventListener('click', async () => {
    resetConfirmBtn.disabled = true
    resetConfirmBtn.textContent = '正在清理…'
    try {
      await yssCuaGuide.action({ action: 'reset_tcc', permission: 'all' })
    } finally {
      resetConfirmBtn.disabled = false
      resetConfirmBtn.textContent = '确认清理并重开设置'
      resetStep2.classList.add('hidden')
      resetStep1.classList.remove('hidden')
    }
  })

  closeBtn.addEventListener('click', () => {
    void yssCuaGuide.action({ action: 'dismiss' })
  })

  doneCloseBtn.addEventListener('click', () => {
    void yssCuaGuide.action({ action: 'dismiss' })
  })

  yssCuaGuide.onUpdate(render)
  void yssCuaGuide.getState().then(render)
})()

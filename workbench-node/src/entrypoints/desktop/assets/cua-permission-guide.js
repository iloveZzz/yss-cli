/* global yssCuaGuide */
(() => {
  const el = id => document.getElementById(id)
  let current
  let confirmation

  function step(id, number, granted, active) {
    const item = el(id)
    item.classList.toggle('complete', granted)
    if (active) item.setAttribute('aria-current', 'step')
    else item.removeAttribute('aria-current')
    item.firstElementChild.textContent = granted ? '✓' : number
  }

  function cancelReset() {
    confirmation = undefined
    el('arm').hidden = false
    el('confirm').hidden = true
  }

  function render(state) {
    const screen = state.activeStep === 'screen_recording'
    const done = state.activeStep === 'done' && !state.blocked
    const embedded = state.mode === 'embedded'
    const changed = current?.activeStep !== state.activeStep || current?.appPath !== state.appPath ||
      current?.blocked !== state.blocked || current?.canReset !== state.canReset
    current = state
    el('mode').textContent = state.mode === 'unavailable' ? '桌面控制权限' :
      embedded ? '桌面控制 · 嵌入模式' : '桌面控制 · 独立模式'
    step('screen', '1', state.permissions?.screenRecording === 'granted', screen && !state.blocked)
    step('ax', '2', state.permissions?.accessibility === 'granted', !screen && !done && !state.blocked)
    el('done').hidden = !done
    el('waiting').hidden = !state.blocked
    el('active').hidden = done || state.blocked
    if (changed) {
      cancelReset()
      el('help').open = false
      el('active').classList.remove('enter')
      requestAnimationFrame(() => el('active').classList.add('enter'))
    }
    if (state.blocked) {
      el('waiting').classList.toggle('failed', !!state.error)
      el('waiting-title').textContent = state.restarting ? '正在重启嵌入式服务' :
        state.error ? '暂时无法确认权限' : '正在核实授权应用'
      el('waiting-text').textContent = state.error || '正在获取应用与权限状态…'
      el('retry').hidden = !state.error
      el('retry').disabled = state.checking
      return
    }
    if (done) {
      el('result').textContent = state.ready ? `「${state.ownerLabel}」已就绪，可以使用桌面控制。` :
        `「${state.ownerLabel}」已获授权。正在等待驱动就绪。${state.error || ''}`
      return
    }

    const label = screen ? '屏幕录制' : '辅助功能'
    const owner = state.ownerLabel
    el('heading').textContent = `开启${label}`
    el('instruction').textContent = `在系统设置中开启「${owner}」。` +
      (state.canNativeDrag ? '若未列出，请将下方应用拖入列表。' : '若未列出，请从访达拖入应用。')
    el('name').textContent = owner
    el('filename').textContent = state.appFileName
    el('card').title = state.appPath
    el('card').draggable = state.canNativeDrag
    el('gesture').hidden = !state.canNativeDrag
    el('icon').hidden = !state.icon
    if (state.icon && el('icon').src !== state.icon) el('icon').src = state.icon
    el('restart-hint').textContent = screen ?
      `若系统提示重启「${owner}」，请选择「退出并重新打开」。` :
      `允许「${owner}」代你点击和输入。`
    el('status').textContent = `等待${label}授权 · 自动检查`
    el('refresh').disabled = state.checking
    el('finder').disabled = el('settings').disabled = state.checking
    el('reset').disabled = state.checking || !state.canReset
    el('error').hidden = !state.error
    el('error').textContent = state.error || ''
    el('relaunch').hidden = !screen || !state.canRelaunch
    el('arm').disabled = !state.canReset
    el('path').textContent = `${state.appPath} · ${state.bundleId}`
  }

  async function action(name, payload = {}) {
    try {
      await yssCuaGuide.action({ action: name, ...payload })
    } catch (error) {
      el('error').textContent = error.message
      el('error').hidden = false
    }
  }

  el('card').addEventListener('dragstart', event => {
    event.preventDefault()
    if (current?.canNativeDrag) yssCuaGuide.startDrag()
  })
  for (const [id, cmd] of Object.entries({
    close: 'dismiss', finish: 'dismiss', refresh: 'refresh', retry: 'refresh',
    settings: 'open_settings', finder: 'reveal_in_finder', relaunch: 'relaunch',
  })) {
    el(id).addEventListener('click', () => void action(cmd))
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') void action('dismiss')
  })
  el('arm').addEventListener('click', () => {
    confirmation = { permission: current.activeStep, bundleId: current.bundleId }
    el('confirm-text').textContent = `确认清理「${current.ownerLabel}」的${current.activeStep === 'screen_recording' ? '屏幕录制' : '辅助功能'}权限？`
    el('arm').hidden = true
    el('confirm').hidden = false
  })
  el('cancel').addEventListener('click', cancelReset)
  el('reset').addEventListener('click', async () => {
    if (!confirmation) return
    el('reset').disabled = true
    await action('reset_tcc', confirmation)
    el('reset').disabled = false
    cancelReset()
  })
  yssCuaGuide.onUpdate(render)
  void yssCuaGuide.getState().then(state => { if (!current) render(state) })
})()

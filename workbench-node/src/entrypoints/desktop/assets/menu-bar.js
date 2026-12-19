'use strict'

const invoke = window.__TAURI__?.core?.invoke
const electronPanel = window.yssMenuBar
const byId = id => document.getElementById(id)
const refreshButton = byId('refresh')
const actionButtons = Array.from(document.querySelectorAll('button[data-action]'))
const clockFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const numberFormat = new Intl.NumberFormat('zh-CN')
let presented = false
let refreshing = false
let refreshPending = false
let opening = false
let refreshTimer

function showConnection(state, title, description) {
  byId('connection').dataset.state = state
  byId('connection-title').textContent = title
  byId('connection-description').textContent = description
}

function validCount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function showCounts(counts, fields, prefix = '') {
  const available = fields.every(field => validCount(counts?.[field]))
  for (const field of fields) {
    const element = byId(prefix + field)
    element.textContent = available ? numberFormat.format(counts[field]) : '—'
  }
  return available
}

function showOverview(projects, mergeRequests, ai) {
  const projectCounts = validCount(projects?.total) ? projects : null
  const projectsAvailable = showCounts(projectCounts, ['active', 'inactive'], 'project-')
  byId('project-total').textContent = projectsAvailable ? `登记 ${numberFormat.format(projects.total)}` : '暂不可用'
  const linksAvailable = showCounts(mergeRequests, ['github', 'gitlab'], 'merge-')
  byId('merge-status').textContent = linksAvailable ? '本机已关联' : '暂不可用'
  const aiAvailable = ai && validCount(ai.attentionCount) && validCount(ai.runningCount) && validCount(ai.hardBlockerCount)
  byId('ai-attention').textContent = aiAvailable ? numberFormat.format(ai.attentionCount) : '—'
  byId('ai-running').textContent = aiAvailable ? numberFormat.format(ai.runningCount) : '—'
  byId('ai-blocker').textContent = aiAvailable ? numberFormat.format(ai.hardBlockerCount) : '—'
  byId('ai-attention-btn').disabled = !aiAvailable
  byId('ai-running-btn').disabled = !aiAvailable
  byId('ai-blocker-btn').disabled = !aiAvailable || ai.hardBlockerCount === 0
  byId('ai-blocker-btn').dataset.urgent = aiAvailable && ai.hardBlockerCount > 0 ? 'true' : 'false'
  let aiStatusText = '暂不可用'
  if (aiAvailable) {
    aiStatusText = ai.hardBlockerCount > 0 ? `${numberFormat.format(ai.hardBlockerCount)} 项高危阻断` : '本机实时态'
  }
  byId('ai-status').textContent = aiStatusText
}

function showSnapshot(snapshot) {
  const connected = ['owned', 'resident', 'external'].includes(snapshot.connection)
  if (connected) {
    showConnection('connected', '服务已连接', snapshot.message ||
      (snapshot.connection === 'resident' ? '常驻已生效 · 普通任务可继续' : snapshot.connection === 'owned' ? '随桌面运行' : '连接到外部工作台服务'))
  } else {
    showConnection('unavailable', '服务未连接', snapshot.message || '可在桌面设置中重新连接。')
  }
  const version = byId('service-version')
  version.hidden = !connected || !snapshot.serviceVersion
  version.textContent = version.hidden ? '' : '服务 ' + snapshot.serviceVersion
  byId('specs').disabled = !connected
  showOverview(connected ? snapshot.projects : null, connected ? snapshot.mergeRequests : null, connected ? snapshot.ai : null)
  byId('updated').textContent = '更新于 ' + clockFormat.format(new Date())
}

function updateVisibility() {
  const visible = electronPanel ? !document.hidden : window.__YSS_MENU_BAR_VISIBLE__ === true
  if (visible === presented) return
  presented = visible
  if (presented) {
    if (electronPanel && document.activeElement === document.body) refreshButton.focus({ preventScroll: true })
    if (refreshing) refreshPending = true
    else void refresh()
  } else {
    clearTimeout(refreshTimer)
    refreshPending = false
  }
}

async function refresh(manual = false) {
  if (!presented || refreshing) return
  clearTimeout(refreshTimer)
  refreshing = true
  refreshButton.setAttribute('aria-disabled', 'true')
  byId('specs').setAttribute('aria-busy', 'true')
  if (manual) byId('announcement').textContent = ''
  try {
    const snapshot = electronPanel ? await electronPanel.snapshot(manual) : await invoke('menubar_snapshot')
    if (!presented) return
    showSnapshot(snapshot)
    if (manual) byId('announcement').textContent = '状态已更新'
  } catch {
    showConnection('unavailable', '暂时无法读取状态', '请刷新重试，或打开桌面设置查看连接。')
    byId('service-version').hidden = true
    byId('specs').disabled = true
    showOverview(null, null, null)
    byId('updated').textContent = '更新失败'
    if (manual) byId('announcement').textContent = '状态更新失败'
  } finally {
    byId('specs').setAttribute('aria-busy', 'false')
    refreshButton.removeAttribute('aria-disabled')
    refreshing = false
    if (refreshPending) {
      refreshPending = false
      void refresh()
    } else if (presented) {
      refreshTimer = setTimeout(refresh, 3000)
    }
  }
}

async function runAction(action) {
  if (opening && action !== 'dismiss') return
  const error = byId('action-error')
  error.hidden = true
  if (action !== 'dismiss') {
    opening = true
    for (const button of actionButtons) button.setAttribute('aria-disabled', 'true')
  }
  try {
    if (electronPanel) await electronPanel.action(action)
    else await invoke('menubar_action', { action })
  } catch (failure) {
    if (action === 'dismiss') {
      error.textContent = '无法关闭菜单栏面板，请点按菜单栏图标。'
    } else if ((action === 'specs' || action === 'bots' || action === 'workbenchHome') && typeof failure === 'string' && failure.trim()) {
      error.textContent = failure
    } else if ((action === 'specs' || action === 'bots' || action === 'workbenchHome') && electronPanel) {
      error.textContent = '无法打开工作台页面，请检查连接后重试。'
    } else {
      error.textContent = '无法打开窗口，请稍后重试。'
    }
    error.hidden = false
    if (action === 'specs' || action === 'bots' || action === 'workbenchHome') void refresh()
  } finally {
    if (action !== 'dismiss') {
      opening = false
      for (const button of actionButtons) button.removeAttribute('aria-disabled')
    }
  }
}

refreshButton.addEventListener('click', () => void refresh(true))
for (const button of actionButtons) {
  button.addEventListener('click', () => {
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') return
    void runAction(button.dataset.action)
  })
}
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  event.preventDefault()
  void runAction('dismiss')
})
window.addEventListener('yss:menu-bar-visibility', updateVisibility)
if (electronPanel) document.addEventListener('visibilitychange', updateVisibility)
updateVisibility()

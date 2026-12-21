import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'

export interface CdpRefEntry {
  ref: string
  backendDOMNodeId: number
  axNodeId: string
  role: string
  name?: string
  value?: string
  secure?: boolean
}

export interface CdpPendingDialog {
  dialog_id: string
  type: string
  message: string
  default_prompt?: string
}

export interface CdpTabSession {
  attached: boolean
  detachedByDevTools: boolean
  cdpInputDispatching: boolean
  snapshotGen: number
  pendingDialog: CdpPendingDialog | null
  refs: Map<string, CdpRefEntry>
  axChildren: Map<string, string[]>
  listenersBound: boolean
}

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option',
  'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'slider', 'spinbutton', 'treeitem', 'disclosuretriangle', 'popupbutton',
])

const CONTENT_ROLES = new Set([
  'heading', 'dialog', 'alert', 'alertdialog', 'status', 'statictext',
  'inlinetextbox', 'labeltext', 'cell', 'columnheader', 'rowheader', 'paragraph',
  'listitem', 'caption', 'img', 'banner', 'navigation', 'main', 'region',
])

export class EmbeddedCdpEngine {
  private readonly sessions = new WeakMap<WebContents, CdpTabSession>()

  getOrCreateSession(wc: WebContents): CdpTabSession {
    let s = this.sessions.get(wc)
    if (!s) {
      s = {
        attached: false,
        detachedByDevTools: false,
        cdpInputDispatching: false,
        snapshotGen: 0,
        pendingDialog: null,
        refs: new Map(),
        axChildren: new Map(),
        listenersBound: false,
      }
      this.sessions.set(wc, s)
    }
    return s
  }

  isDispatchingCdpInput(wc: WebContents): boolean {
    return this.sessions.get(wc)?.cdpInputDispatching === true
  }

  hasDevToolsConflict(wc: WebContents): boolean {
    return this.sessions.get(wc)?.detachedByDevTools === true
  }

  clearDevToolsConflict(wc: WebContents): void {
    const s = this.sessions.get(wc)
    if (s) s.detachedByDevTools = false
  }

  detachSilently(wc: WebContents): void {
    if (wc.isDestroyed()) return
    const s = this.sessions.get(wc)
    try {
      if (wc.debugger.isAttached()) wc.debugger.detach()
    } catch {
      // ignore
    }
    if (s) {
      s.attached = false
      s.refs.clear()
      s.pendingDialog = null
    }
  }

  async ensureAttached(
    wc: WebContents,
    opts: { inHandoff?: boolean } = {},
  ): Promise<{ ok: true; session: CdpTabSession } | { ok: false; errorCode: string; error: string }> {
    if (wc.isDestroyed()) {
      return { ok: false, errorCode: 'TAB_CLOSED', error: '目标内置浏览器标签页已关闭。' }
    }
    if (opts.inHandoff) {
      return { ok: false, errorCode: 'HANDOFF_BLIND_MODE', error: '人工接管挂起期间禁止附着调试通道。' }
    }
    const s = this.getOrCreateSession(wc)
    if (!s.listenersBound) {
      s.listenersBound = true
      wc.debugger.on('detach', (_event, reason) => {
        s.attached = false
        if (reason === 'replaced_by_devtools' || reason === 'target_closed') {
          if (reason === 'replaced_by_devtools') s.detachedByDevTools = true
        }
      })
      wc.debugger.on('message', (_event, method, params) => {
        if (method === 'Page.javascriptDialogOpening') {
          const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>
          s.pendingDialog = {
            dialog_id: `dlg-${randomUUID().slice(0, 8)}`,
            type: typeof p.type === 'string' ? p.type : 'alert',
            message: typeof p.message === 'string' ? p.message : '',
            ...(typeof p.defaultPrompt === 'string' ? { default_prompt: p.defaultPrompt } : {}),
          }
        } else if (method === 'Page.javascriptDialogClosed') {
          s.pendingDialog = null
        }
      })
    }

    if (wc.debugger.isAttached()) {
      s.attached = true
      s.detachedByDevTools = false
      return { ok: true, session: s }
    }

    try {
      wc.debugger.attach('1.3')
      s.attached = true
      s.detachedByDevTools = false
      await Promise.all([
        wc.debugger.sendCommand('Page.enable').catch(() => undefined),
        wc.debugger.sendCommand('DOM.enable').catch(() => undefined),
        wc.debugger.sendCommand('Accessibility.enable').catch(() => undefined),
        wc.debugger.sendCommand('Runtime.enable').catch(() => undefined),
      ])
      return { ok: true, session: s }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const isConflict = /already attached|devtools|debugger/i.test(msg) || wc.isDevToolsOpened()
      if (isConflict) {
        s.detachedByDevTools = true
        return {
          ok: false,
          errorCode: 'DEVTOOLS_ATTACH_CONFLICT',
          error: '当前标签调试通道被开发者工具占用，请先关闭 DevTools 后重试。',
        }
      }
      return { ok: false, errorCode: 'CDP_ATTACH_FAILED', error: `无法附着内置浏览器调试通道：${msg}` }
    }
  }

  private async send<T = Record<string, unknown>>(
    wc: WebContents,
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = 12_000,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        wc.debugger.sendCommand(method, params) as Promise<T>,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`)), timeoutMs)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private async withCdpInput<T>(wc: WebContents, fn: () => Promise<T>): Promise<T> {
    const s = this.getOrCreateSession(wc)
    s.cdpInputDispatching = true
    try {
      return await fn()
    } finally {
      s.cdpInputDispatching = false
    }
  }

  async captureViewportScreenshot(wc: WebContents, lightweight = false): Promise<{ ok: true; dataBase64: string; mimeType: string } | { ok: false; errorCode: string; error: string }> {
    const att = await this.ensureAttached(wc)
    if (!att.ok) return att
    try {
      const res = await this.send<{ data?: string }>(wc, 'Page.captureScreenshot', { format: 'png', fromSurface: true }, lightweight ? 650 : 4_000)
      if (res?.data) return { ok: true, dataBase64: res.data, mimeType: 'image/png' }
    } catch {
      // Hidden / uncomposited background views may time out Page.captureScreenshot; fall back to bounded capturePage
    }
    if (lightweight) return { ok: false, errorCode: 'ECHO_TIMEOUT', error: '本机回显超时' }
    try {
      let timer: ReturnType<typeof setTimeout> | undefined
      const img = await Promise.race([
        wc.capturePage(),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1_200) }),
      ]).finally(() => { if (timer) clearTimeout(timer) })
      if (img && !img.isEmpty()) {
        return { ok: true, dataBase64: img.toPNG().toString('base64'), mimeType: 'image/png' }
      }
      return { ok: false, errorCode: 'SCREENSHOT_EMPTY', error: '未能采集内置浏览器画面（当前视图可能处于折叠或后台不可见状态）。' }
    } catch (err) {
      return { ok: false, errorCode: 'SCREENSHOT_FAILED', error: err instanceof Error ? err.message : String(err) }
    }
  }

  async captureSemanticSnapshot(
    wc: WebContents,
    opts: {
      targetId: string
      tabId: string
      tabs: Array<Record<string, unknown>>
      query?: string
      scopeRef?: string
      includeScreenshot?: boolean
      includeSnapshot?: boolean
    },
  ): Promise<{ ok: true; structured: Record<string, unknown>; screenshotBase64?: string } | { ok: false; errorCode: string; error: string }> {
    const att = await this.ensureAttached(wc)
    if (!att.ok) return att
    const session = att.session

    let screenshotBase64: string | undefined
    if (opts.includeScreenshot) {
      const shot = await this.captureViewportScreenshot(wc)
      if (shot.ok) screenshotBase64 = shot.dataBase64
    }

    const pageUrl = wc.getURL() || 'about:blank'
    const pageTitle = wc.getTitle() || ''
    if (opts.includeSnapshot === false) {
      return {
        ok: true,
        structured: {
          target_id: opts.targetId,
          tab_id: opts.tabId,
          active_tab_id: opts.tabId,
          url: pageUrl,
          title: pageTitle,
          page: { url: pageUrl, title: pageTitle },
          tabs: opts.tabs,
          ...(session.pendingDialog ? { dialog: session.pendingDialog } : {}),
        },
        screenshotBase64,
      }
    }

    // Collect AX tree for main frame + same-origin iframes (HR-D1)
    type RawAxNode = {
      nodeId?: string
      ignored?: boolean
      role?: { value?: string }
      name?: { value?: string }
      value?: { value?: unknown }
      backendDOMNodeId?: number
      childIds?: string[]
      properties?: Array<{ name?: string; value?: { value?: unknown } }>
    }

    const allNodes: RawAxNode[] = []
    try {
      const mainTree = await this.send<{ nodes?: RawAxNode[] }>(wc, 'Accessibility.getFullAXTree', { depth: 18 })
      if (Array.isArray(mainTree?.nodes)) allNodes.push(...mainTree.nodes)

      const frameTreeRes = await this.send<{ frameTree?: { frame?: { id?: string; url?: string }; childFrames?: Array<{ frame?: { id?: string; url?: string } }> } }>(wc, 'Page.getFrameTree').catch(() => null)
      const mainOrigin = (() => { try { return new URL(pageUrl).origin } catch { return '' } })()
      const children = frameTreeRes?.frameTree?.childFrames ?? []
      for (const child of children.slice(0, 6)) {
        const fid = child?.frame?.id
        const furl = child?.frame?.url
        if (!fid || !furl || !mainOrigin) continue
        try {
          if (new URL(furl).origin !== mainOrigin) continue
        } catch {
          continue
        }
        const subTree = await this.send<{ nodes?: RawAxNode[] }>(wc, 'Accessibility.getFullAXTree', { frameId: fid, depth: 12 }).catch(() => null)
        if (Array.isArray(subTree?.nodes)) {
          for (const n of subTree.nodes) {
            allNodes.push({ ...n, nodeId: `${fid}:${n.nodeId ?? ''}` })
          }
        }
      }
    } catch (err) {
      return {
        ok: false,
        errorCode: this.hasDevToolsConflict(wc) ? 'DEVTOOLS_ATTACH_CONFLICT' : 'AX_TREE_FAILED',
        error: err instanceof Error ? err.message : String(err),
      }
    }

    // Rebuild ref table for this snapshot (build fresh child map first so scopeRef resolves against fresh AXTree)
    session.snapshotGen += 1
    const snapId = `p${session.snapshotGen}`
    const nextRefs = new Map<string, CdpRefEntry>()
    const nextChildren = new Map<string, string[]>()
    for (const node of allNodes) {
      if (node.nodeId && Array.isArray(node.childIds)) {
        nextChildren.set(node.nodeId, node.childIds)
      }
    }

    // Resolve table rows and dialog boundaries within this AX snapshot only.
    const parents = new Map<string,string>()
    const nodes = new Map(allNodes.map(node => [node.nodeId, node]))
    for (const [id, children] of nextChildren) for (const child of children) parents.set(child, id)
    const groupFor = (id: string) => {
      const group: { rowId?: string; dialogId?: string } = {}
      for (let depth = 0; id && depth < 32; depth++, id = parents.get(id) ?? '') {
        const role = nodes.get(id)?.role?.value?.toLowerCase()
        if (role === 'row') group.rowId ??= id
        if (role === 'dialog' || role === 'alertdialog') group.dialogId ??= id
      }
      return group
    }
    // Build scope filter if scopeRef is provided (match fresh AX node by stable backendDOMNodeId)
    let allowedAxIds: Set<string> | null = null
    if (opts.scopeRef) {
      const targetEntry = session.refs.get(opts.scopeRef)
      if (!targetEntry) return {ok:false, errorCode:'STALE_REF', error:'局部范围已失效，请重新观测。'}
      if (targetEntry) {
        const freshRoot = allNodes.find(n => typeof n.backendDOMNodeId === 'number' && n.backendDOMNodeId === targetEntry.backendDOMNodeId)
        if (!freshRoot?.nodeId) return {ok:false, errorCode:'STALE_REF', error:'局部范围已移除。'}
        const startId = freshRoot.nodeId
        allowedAxIds = new Set<string>()
        const queue = [startId]
        while (queue.length > 0) {
          const cur = queue.shift()!
          if (allowedAxIds.has(cur)) continue
          allowedAxIds.add(cur)
          for (const cid of nextChildren.get(cur) ?? []) queue.push(cid)
        }
      }
    }

    const queryTokens = (opts.query ?? '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
    const matchesQuery = (role: string, name: string, val: string): boolean => {
      if (queryTokens.length === 0) return true
      const hay = `${role} ${name} ${val}`.toLowerCase()
      return queryTokens.every(tok => hay.includes(tok))
    }

    const actionRefs: Array<Record<string, unknown>> = []
    const contentRefs: Array<Record<string, unknown>> = []
    let refSeq = 0

    // Inspect password inputs via DOM attributes for reliable secure detection
    const passwordBackendIds = new Set<number>()
    const candidateTextboxes: RawAxNode[] = []
    for (const node of allNodes) {
      if (node.ignored) continue
      const role = (node.role?.value ?? '').toLowerCase()
      if ((role === 'textbox' || role === 'searchbox') && typeof node.backendDOMNodeId === 'number') {
        candidateTextboxes.push(node)
      }
    }
    for (const tb of candidateTextboxes.slice(0, 200)) {
      if (typeof tb.backendDOMNodeId !== 'number') continue
      const described = await this.send<{ node?: { attributes?: string[] } }>(wc, 'DOM.describeNode', {
        backendNodeId: tb.backendDOMNodeId,
      }).catch(() => null)
      const attrs = described?.node?.attributes ?? []
      for (let i = 0; i < attrs.length - 1; i += 2) {
        const k = attrs[i]?.toLowerCase()
        const v = attrs[i + 1]?.toLowerCase()
        if (k === 'type' && v === 'password') passwordBackendIds.add(tb.backendDOMNodeId)
        if (k === 'autocomplete' && (v === 'current-password' || v === 'new-password' || v === 'one-time-code')) {
          passwordBackendIds.add(tb.backendDOMNodeId)
        }
      }
    }

    for (const node of allNodes) {
      if (node.ignored) continue
      const axId = node.nodeId ?? ''
      if (allowedAxIds && !allowedAxIds.has(axId)) continue
      const role = (node.role?.value ?? '').trim().toLowerCase()
      if (!role || role === 'none' || role === 'presentation') continue
      const name = typeof node.name?.value === 'string' ? node.name.value.trim() : ''
      const value = node.value?.value !== undefined && node.value?.value !== null ? String(node.value.value) : ''
      const states: Record<string, unknown> = {}
      let isProtected = false
      for (const prop of node.properties ?? []) {
        const pname = prop.name ?? ''
        const pval = prop.value?.value
        if (pname === 'disabled' && pval === true) states.disabled = true
        if (pname === 'focused' && pval === true) states.focused = true
        if (pname === 'selected' && pval === true) states.selected = true
        if (pname === 'checked' && (pval === true || pval === 'true')) states.checked = true
        if (pname === 'expanded' && typeof pval === 'boolean') states.expanded = pval
        if (pname === 'required' && pval === true) states.required = true
        if (pname === 'readonly' && pval === true) states.readonly = true
        if ((pname === 'protected' || pname === 'password') && pval === true) {
          isProtected = true
          states.password = true
        }
      }
      if (typeof node.backendDOMNodeId === 'number' && passwordBackendIds.has(node.backendDOMNodeId)) {
        isProtected = true
        states.password = true
      }

      if (INTERACTIVE_ROLES.has(role) && typeof node.backendDOMNodeId === 'number') {
        if (!matchesQuery(role, name, value)) continue
        const ref = `${snapId}:${refSeq++}`
        nextRefs.set(ref, {
          ref,
          backendDOMNodeId: node.backendDOMNodeId,
          axNodeId: axId,
          role,
          name: name || undefined,
          value: isProtected ? undefined : (value || undefined),
          secure: isProtected,
        })
        actionRefs.push({
          ...groupFor(axId),
          ref,
          role,
          ...(name ? { name } : {}),
          ...(value && !isProtected ? { value } : {}),
          ...(Object.keys(states).length > 0 ? { states } : {}),
          ...(isProtected ? { secure: true, is_secure: true } : {}),
        })
        if (actionRefs.length >= 260) break
      } else if (CONTENT_ROLES.has(role) && (name || value)) {
        if (!matchesQuery(role, name, value)) continue
        const ref = typeof node.backendDOMNodeId === 'number' ? `${snapId}:${refSeq++}` : undefined
        if (ref && typeof node.backendDOMNodeId === 'number') {
          nextRefs.set(ref, {
            ref,
            backendDOMNodeId: node.backendDOMNodeId,
            axNodeId: axId,
            role,
            name: name || undefined,
          })
        }
        contentRefs.push({
          ...groupFor(axId),
          ...(ref ? { ref } : {}),
          role,
          ...(name ? { name } : {}),
          ...(value && !isProtected ? { value } : {}),
        })
        if (contentRefs.length >= 2000) break
      }
    }

    session.refs = nextRefs
    session.axChildren = nextChildren

    // Check degraded condition: pure canvas or sparse empty AX tree
    let degraded = false
    if (actionRefs.length === 0 && contentRefs.length <= 1) {
      const domCheck = await this.send<{ result?: { value?: { canvases: number; textLen: number } } }>(wc, 'Runtime.evaluate', {
        expression: '({ canvases: document.querySelectorAll("canvas").length, textLen: (document.body?.innerText || "").trim().length })',
        returnByValue: true,
      }).catch(() => null)
      const val = domCheck?.result?.value
      if ((val?.canvases ?? 0) > 0 || (val?.textLen ?? 0) < 4) {
        degraded = true
      }
    }

    return {
      ok: true,
      structured: {
        snapshot: snapId,
        target_id: opts.targetId,
        tab_id: opts.tabId,
        active_tab_id: opts.tabId,
        url: pageUrl,
        title: pageTitle,
        page: { url: pageUrl, title: pageTitle },
        tabs: opts.tabs,
        busy: allNodes.some(n => !n.ignored && n.properties?.some(p => p.name === 'busy' && p.value?.value === true)),
        truncated: actionRefs.length >= 260 || contentRefs.length >= 2000,
        refs: actionRefs,
        content_refs: contentRefs,
        ...(session.pendingDialog ? { dialog: session.pendingDialog } : {}),
        ...(degraded ? { degraded: true } : {}),
      },
      screenshotBase64,
    }
  }

  private async resolveNodeCenter(
    wc: WebContents,
    ref: string,
  ): Promise<{ ok: true; x: number; y: number; entry: CdpRefEntry } | { ok: false; errorCode: string; error: string }> {
    const s = this.getOrCreateSession(wc)
    const entry = s.refs.get(ref)
    if (!entry) {
      return { ok: false, errorCode: 'STALE_REF', error: `元素令牌 ${ref} 已过期或不存在，请重新调用 cua_get_browser_state 获取新鲜 ref。` }
    }
    try {
      await this.send(wc, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: entry.backendDOMNodeId }).catch(() => undefined)
      const box = await this.send<{ model?: { content?: number[]; border?: number[] } }>(wc, 'DOM.getBoxModel', {
        backendNodeId: entry.backendDOMNodeId,
      })
      const quad = box?.model?.border ?? box?.model?.content
      if (!Array.isArray(quad) || quad.length < 8) {
        return { ok: false, errorCode: 'ELEMENT_NOT_VISIBLE', error: `元素 ${ref} 当前不可见或尺寸为空。` }
      }
      const x = Math.round((quad[0] + quad[2] + quad[4] + quad[6]) / 4)
      const y = Math.round((quad[1] + quad[3] + quad[5] + quad[7]) / 4)
      return { ok: true, x, y, entry }
    } catch (err) {
      return { ok: false, errorCode: 'ELEMENT_NOT_FOUND', error: err instanceof Error ? err.message : String(err) }
    }
  }

  async performClick(
    wc: WebContents,
    args: { ref?: string; x?: number; y?: number; button?: 'left' | 'right'; clickCount?: number },
  ): Promise<{ ok: true; x: number; y: number } | { ok: false; errorCode: string; error: string }> {
    const att = await this.ensureAttached(wc)
    if (!att.ok) return att
    let x = typeof args.x === 'number' ? args.x : NaN
    let y = typeof args.y === 'number' ? args.y : NaN
    if (args.ref) {
      const resolved = await this.resolveNodeCenter(wc, args.ref)
      if (!resolved.ok) return resolved
      x = resolved.x
      y = resolved.y
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { ok: false, errorCode: 'INVALID_ARGS', error: '请提供有效的 ref 或视口坐标 x/y。' }
    }
    const button = args.button ?? 'left'
    const clickCount = args.clickCount ?? 1
    await this.withCdpInput(wc, async () => {
      await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
      for (let c = 1; c <= clickCount; c += 1) {
        await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: c })
        await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: c })
      }
    })
    return { ok: true, x, y }
  }

  async performType(
    wc: WebContents,
    args: { ref: string; text: string; replace?: boolean; clear?: boolean },
  ): Promise<{ ok: true } | { ok: false; errorCode: string; error: string }> {
    const att = await this.ensureAttached(wc)
    if (!att.ok) return att
    const resolved = await this.resolveNodeCenter(wc, args.ref)
    if (!resolved.ok) return resolved
    if (resolved.entry.secure) {
      return {
        ok: false,
        errorCode: 'SECURE_TEXT_FIELD_BLOCKED',
        error: '硬红线拦截：目标输入框属于密码或敏感凭据字段，严禁自动填入凭据。',
      }
    }
    await this.withCdpInput(wc, async () => {
      await this.send(wc, 'DOM.focus', { backendNodeId: resolved.entry.backendDOMNodeId }).catch(() => undefined)
      await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: resolved.x, y: resolved.y, button: 'left', clickCount: 1 })
      await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: resolved.x, y: resolved.y, button: 'left', clickCount: 1 })
      if (args.replace || args.clear) {
        const mod = process.platform === 'darwin' ? 4 : 2 // Meta on macOS, Ctrl elsewhere
        await this.send(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: mod })
        await this.send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: mod })
        await this.send(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
        await this.send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
      }
      const pressEnter = args.text.endsWith('\n')
      const body = pressEnter ? args.text.slice(0, -1) : args.text
      if (body) {
        await this.send(wc, 'Input.insertText', { text: body })
      }
      if (pressEnter) {
        await this.send(wc, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
        await this.send(wc, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
      }
    })
    return { ok: true }
  }

  async performSelect(
    wc: WebContents,
    args: { ref: string; value?: string; label?: string },
  ): Promise<{ ok: true; selectedValue: string; selectedLabel: string } | { ok: false; errorCode: string; error: string }> {
    const att = await this.ensureAttached(wc)
    if (!att.ok) return att
    const entry = att.session.refs.get(args.ref)
    if (!entry) {
      return { ok: false, errorCode: 'STALE_REF', error: `元素令牌 ${args.ref} 已过期或不存在。` }
    }
    const resolved = await this.send<{ object?: { objectId?: string } }>(wc, 'DOM.resolveNode', {
      backendNodeId: entry.backendDOMNodeId,
    }).catch(() => null)
    const objectId = resolved?.object?.objectId
    if (!objectId) return { ok: false, errorCode: 'ELEMENT_NOT_FOUND', error: `无法解析下拉框元素 ${args.ref}。` }
    const callRes = await this.send<{ result?: { value?: { ok: boolean; value?: string; label?: string; error?: string } } }>(
      wc,
      'Runtime.callFunctionOn',
      {
        objectId,
        arguments: [{ value: args.value ?? null }, { value: args.label ?? null }],
        returnByValue: true,
        functionDeclaration: `function(targetVal, targetLabel) {
          if (this.tagName !== 'SELECT') return { ok: false, error: '目标元素不是原生 <select> 下拉框。' };
          const opts = Array.from(this.options || []);
          const idx = opts.findIndex(o => (targetVal !== null && o.value === targetVal) || (targetLabel !== null && o.text.trim() === targetLabel.trim()));
          if (idx < 0) return { ok: false, error: '未找到匹配的下拉选项。' };
          this.selectedIndex = idx;
          this.dispatchEvent(new Event('input', { bubbles: true }));
          this.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, value: opts[idx].value, label: opts[idx].text.trim() };
        }`,
      },
    )
    const out = callRes?.result?.value
    if (!out?.ok) {
      return { ok: false, errorCode: 'SELECT_FAILED', error: out?.error ?? '选择下拉框选项失败。' }
    }
    return { ok: true, selectedValue: out.value ?? '', selectedLabel: out.label ?? '' }
  }

  async performPointer(
    wc: WebContents,
    args: {
      action: 'hover' | 'right_click' | 'double_click' | 'scroll' | 'drag'
      ref?: string
      x?: number
      y?: number
      delta_x?: number
      delta_y?: number
      destination_ref?: string
      to_x?: number
      to_y?: number
    },
  ): Promise<{ ok: true } | { ok: false; errorCode: string; error: string }> {
    if (args.action === 'right_click') {
      const r = await this.performClick(wc, { ref: args.ref, x: args.x, y: args.y, button: 'right', clickCount: 1 })
      return r.ok ? { ok: true } : r
    }
    if (args.action === 'double_click') {
      const r = await this.performClick(wc, { ref: args.ref, x: args.x, y: args.y, button: 'left', clickCount: 2 })
      return r.ok ? { ok: true } : r
    }
    const att = await this.ensureAttached(wc)
    if (!att.ok) return att
    let x = typeof args.x === 'number' ? args.x : 400
    let y = typeof args.y === 'number' ? args.y : 300
    if (args.ref) {
      const res = await this.resolveNodeCenter(wc, args.ref)
      if (!res.ok) return res
      x = res.x
      y = res.y
    }
    await this.withCdpInput(wc, async () => {
      if (args.action === 'hover') {
        await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
      } else if (args.action === 'scroll') {
        await this.send(wc, 'Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x,
          y,
          deltaX: typeof args.delta_x === 'number' ? args.delta_x : 0,
          deltaY: typeof args.delta_y === 'number' ? args.delta_y : 360,
        })
      } else if (args.action === 'drag') {
        let toX = typeof args.to_x === 'number' ? args.to_x : x
        let toY = typeof args.to_y === 'number' ? args.to_y : y
        if (args.destination_ref) {
          const dest = await this.resolveNodeCenter(wc, args.destination_ref)
          if (dest.ok) {
            toX = dest.x
            toY = dest.y
          }
        }
        await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' })
        await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
        await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: toX, y: toY, button: 'left' })
        await this.send(wc, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: toX, y: toY, button: 'left', clickCount: 1 })
      }
    })
    return { ok: true }
  }

  async performSetInputFiles(
    wc: WebContents,
    args: { ref: string; files: string[] },
  ): Promise<{ ok: true; count: number } | { ok: false; errorCode: string; error: string }> {
    const att = await this.ensureAttached(wc)
    if (!att.ok) return att
    const entry = att.session.refs.get(args.ref)
    if (!entry) {
      return { ok: false, errorCode: 'STALE_REF', error: `文件上传控件令牌 ${args.ref} 已过期或不存在。` }
    }
    try {
      await this.send(wc, 'DOM.setFileInputFiles', {
        backendNodeId: entry.backendDOMNodeId,
        files: args.files,
      })
      return { ok: true, count: args.files.length }
    } catch (err) {
      return { ok: false, errorCode: 'SET_INPUT_FILES_FAILED', error: err instanceof Error ? err.message : String(err) }
    }
  }

  async handleDialog(
    wc: WebContents,
    args: { action: 'inspect' | 'accept' | 'dismiss'; dialog_id?: string; prompt_text?: string },
  ): Promise<{ ok: true; dialog: CdpPendingDialog | null; handled?: boolean } | { ok: false; errorCode: string; error: string }> {
    const att = await this.ensureAttached(wc)
    if (!att.ok) return att
    const cur = att.session.pendingDialog
    if (args.action === 'inspect') {
      return { ok: true, dialog: cur }
    }
    if (!cur) {
      return { ok: false, errorCode: 'NO_ACTIVE_DIALOG', error: '当前页面没有待处理的原生弹窗。' }
    }
    if (args.dialog_id && args.dialog_id !== cur.dialog_id) {
      return { ok: false, errorCode: 'DIALOG_ID_MISMATCH', error: `弹窗 ID 不匹配（当前为 ${cur.dialog_id}）。` }
    }
    await this.send(wc, 'Page.handleJavaScriptDialog', {
      accept: args.action === 'accept',
      ...(args.prompt_text !== undefined ? { promptText: args.prompt_text } : {}),
    })
    att.session.pendingDialog = null
    return { ok: true, dialog: null, handled: true }
  }
}

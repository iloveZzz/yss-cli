import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { DshToolbarAction } from '@yss/protocol/dsh-toolbar'

export interface ToolbarButton extends DshToolbarAction {
  hint?: string
  select(): void
}

const nativeFocusGroup = 'focusGroup' in HTMLElement.prototype

function controls(element: HTMLElement, selector: string) {
  return [...element.querySelectorAll<HTMLButtonElement>(selector)].filter(button => button.getClientRects().length)
}

function moveFocus(event: KeyboardEvent<HTMLElement>, buttons: HTMLButtonElement[], previous: string, next: string) {
  const index = buttons.findIndex(button => button === event.target)
  if (index < 0) return
  const offset = event.key === previous ? -1 : event.key === next ? 1 : 0
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : offset ? (index + offset + buttons.length) % buttons.length : index
  if (offset || event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    buttons[target]?.focus()
  }
}

export function WorkbenchToolbar({ page, blocked, back, actions, readOnly }: {
  readOnly?: boolean
  page?: string
  blocked: boolean
  back?: () => void
  actions: ToolbarButton[]
}) {
  const bar = useRef<HTMLElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const [compact, setCompact] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const primary = actions.find(action => action.primary) ?? actions[0]
  const secondary = actions.filter(action => action !== primary)
  const overflow = compact && secondary.length > 0

  useLayoutEffect(() => {
    const row = bar.current
    if (!row) return
    const measure = () => setCompact(row.clientWidth < 540)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(row)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const popup = menu.current
    if (popup?.matches(':popover-open')) popup.hidePopover()
    if (!overflow) setMenuOpen(false)
  }, [page, overflow, blocked])
  useLayoutEffect(() => {
    if (!nativeFocusGroup && bar.current) setTabStop(bar.current)
  })

  function setTabStop(element: HTMLElement) {
    const buttons = controls(element, '[data-yss-toolbar-button]')
    const current = buttons.find(button => button === active.current) ?? buttons[0]
    for (const button of buttons) button.tabIndex = button === current ? 0 : -1
  }

  function closeMenu() {
    if (menu.current?.matches(':popover-open')) menu.current.hidePopover()
  }

  function actionButton(action: ToolbarButton, inMenu = false) {
    return <button
      key={action.id}
      type="button"
      role={inMenu ? 'menuitem' : undefined}
      tabIndex={inMenu ? -1 : undefined}
      data-yss-toolbar-button={!inMenu ? '' : undefined}
      data-primary={action.primary && !inMenu ? '' : undefined}
      aria-disabled={blocked || action.disabled || undefined}
      aria-description={action.hint}
      title={action.hint ?? action.label}
      onClick={() => {
        if (blocked || action.disabled) return
        if (inMenu) {
          closeMenu()
          more.current?.focus()
        }
        action.select()
      }}
    >{action.label}</button>
  }

  return <>
    <header ref={bar} className="yss-pane-toolbar" data-window-drag=""
      role="toolbar" aria-label="工作台页面操作" {...{ focusgroup: 'toolbar wrap' }}
      onFocus={event => {
        if (!nativeFocusGroup && event.target instanceof HTMLButtonElement) {
          active.current = event.target
          setTabStop(event.currentTarget)
        }
      }}
      onKeyDown={event => {
        if (nativeFocusGroup) return
        const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
        moveFocus(event, controls(event.currentTarget, '[data-yss-toolbar-button]'),
          rtl ? 'ArrowRight' : 'ArrowLeft', rtl ? 'ArrowLeft' : 'ArrowRight')
      }}>
      {readOnly !== undefined && <span className="yss-access" role="status"
        title={readOnly ? '在 YSS 桌面「本机设置 → 本机与诊断」授权，再重新连接' : '任务仅使用 DeepSeek Harness'}>
        {readOnly ? 'DSH · 仅查阅' : 'DSH · 已授权'}
      </span>}
      {back && <div role="group" aria-label="页面导航">
        <button type="button" data-yss-toolbar-button="" aria-label="返回工作台上一页" aria-disabled={blocked || undefined}
          onClick={() => { if (!blocked) back() }}>← 返回</button>
      </div>}
      {back && primary && <span className="yss-toolbar-divider" role="separator" aria-orientation="vertical" />}
      {primary && <div className="yss-toolbar-actions" role="group" aria-label="当前页操作">
        {!overflow && secondary.map(action => actionButton(action))}
        {actionButton(primary)}
        {overflow && <button ref={more} type="button" data-yss-toolbar-button="" className="yss-toolbar-more"
          popoverTarget={menuId} aria-haspopup="menu" aria-expanded={menuOpen} aria-label="更多操作"
          aria-disabled={blocked || undefined} onClick={event => { if (blocked) event.preventDefault() }} title="更多操作">⋯</button>}
      </div>}
    </header>
    {overflow && <div ref={menu} id={menuId} popover="auto" role="menu" aria-label="更多操作" className="yss-toolbar-menu"
      onToggle={event => {
        const open = event.newState === 'open'
        setMenuOpen(open)
        const trigger = more.current
        if (!open || !trigger) return
        const bounds = trigger.getBoundingClientRect()
        event.currentTarget.style.top = (bounds.bottom + 4) + 'px'
        event.currentTarget.style.right = Math.max(8, window.innerWidth - bounds.right) + 'px'
        event.currentTarget.querySelector('button')?.focus()
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          closeMenu()
          more.current?.focus()
        } else if (event.key === 'Tab') {
          closeMenu()
          more.current?.focus()
        } else {
          moveFocus(event, controls(event.currentTarget, '[role="menuitem"]'), 'ArrowUp', 'ArrowDown')
        }
      }}>
      {secondary.map(action => actionButton(action, true))}
    </div>}
  </>
}

export const toolbarStyles = `
.yss-pane-toolbar {
  display:flex; align-items:center; gap:8px; flex:none; min-inline-size:0;
  min-block-size:var(--dsh-frame-top-clearance,42px);
  padding:3px 16px 3px max(16px,var(--dsh-frame-leading-clearance,0px));
  border-block-end:1px solid var(--dsw-alias-border-default,#80808030);
}
.yss-access {
  font-size:12px; font-weight:500; white-space:nowrap; opacity:.78; min-inline-size:0;
  overflow:hidden; text-overflow:ellipsis; app-region:no-drag;
}
.yss-toolbar-actions {
  display:flex; align-items:center; justify-content:flex-end; gap:6px;
  min-inline-size:0; margin-inline-start:auto;
}
.yss-toolbar-divider { block-size:18px; flex:none; border-inline-start:1px solid var(--dsw-alias-border-default,#80808030); }
.yss-pane-toolbar button,.yss-toolbar-menu button {
  min-block-size:32px; min-inline-size:32px; padding:4px 10px; border:1px solid transparent;
  border-radius:6px; background:transparent; color:inherit; font:inherit; cursor:pointer; app-region:no-drag;
  white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
}
.yss-pane-toolbar button[aria-disabled=true],.yss-toolbar-menu button[aria-disabled=true] {
  opacity:.58; cursor:default;
}
.yss-pane-toolbar button[data-primary] {
  background:#335ccf; color:#fff; font-weight:600;
}
@media (hover:hover) {
  .yss-pane-toolbar button:not([aria-disabled=true]):hover,.yss-toolbar-menu button:not([aria-disabled=true]):hover {
    background:var(--dsw-alias-interactive-bg-hover,#80808022);
  }
  .yss-pane-toolbar button[data-primary]:not([aria-disabled=true]):hover { background:#294eb9; }
}
.yss-pane-toolbar .yss-toolbar-more { flex:none; font-size:18px; padding-inline:6px; }
.yss-toolbar-menu {
  position:fixed; inset:auto; margin:0; padding:4px; max-width:calc(100vw - 16px);
  background:var(--dsw-alias-surface-primary,#f3f3f4); color:var(--dsw-alias-label-primary,#25272b);
  border:1px solid var(--dsw-alias-border-default,#80808050); border-radius:8px;
  box-shadow:0 8px 22px #0002; app-region:no-drag;
}
.yss-toolbar-menu:popover-open { display:grid; }
.yss-toolbar-menu button { text-align:start; }
@media (forced-colors:active) {
  .yss-pane-toolbar button[data-primary] { background:Highlight; color:HighlightText; border-color:ButtonText; }
  .yss-pane-toolbar button:focus-visible,.yss-toolbar-menu button:focus-visible { outline-color:Highlight; }
}
`

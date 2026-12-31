import { randomUUID } from 'node:crypto'
import { session, WebContentsView, type BrowserWindow, type WebContents } from 'electron'
import type { ExperienceAccess, ExperienceDestination } from '../../protocol/experience.js'

export const protectedView={
  sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false,webSecurity:true,
  allowRunningInsecureContent:false,devTools:false,disableDialogs:true,spellcheck:false,
}

export function restrictedSession() {
  const ses=session.fromPartition('yss-experience-'+randomUUID(),{cache:false})
  ses.setPermissionRequestHandler((_wc,_permission,answer)=>answer(false))
  ses.setPermissionCheckHandler(()=>false)
  ses.setDevicePermissionHandler(()=>false)
  ses.on('will-download',e=>e.preventDefault())
  return ses
}

export function localPage(origin:string,raw:string) {
  const page=URL.parse(raw)
  return !!page && page.origin===origin && !page.username && !page.password && raw.length<8192
}

// Only open a known, read-only business control. Never interpret content
// from the spec, the service or the repository as an Electron command.
async function revealEntry(contents:WebContents,kind:ExperienceDestination['reveal']) {
  if (!kind) return true
  const label=kind==='focus'?'关注联系人':kind==='unbound'?'未关联联系人的好友':'通知'
  const code='('+String(function(label:string) {
    return new Promise<boolean>(resolve=>{
      let clicked=false
      function ready() {
        const notification=label==='通知'
        const selector=notification?'[aria-label="通知列表"]':'input[aria-label="在当前预览列表中搜索"]'
        if (document.querySelector(selector)) { finish(true); return }
        if (clicked) return
        const button=notification?document.querySelector<HTMLButtonElement>('button[aria-label="通知"]'):
          Array.from(document.querySelectorAll<HTMLButtonElement>('button[data-slot="wb-trigger"]'))
            .find(b=>b.querySelector('.wb-stat-label')?.textContent?.trim()===label)
        if (button && !button.disabled && button.getClientRects().length) {
          clicked=true
          button.click()
        }
      }
      const observer=new MutationObserver(ready)
      const timeout=setTimeout(()=>finish(false),18000)
      function finish(open:boolean) { clearTimeout(timeout);observer.disconnect();resolve(open) }
      observer.observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled','aria-busy']})
      ready()
    })
  })+')('+JSON.stringify(label)+')'
  return await contents.executeJavaScriptInIsolatedWorld(1521,[{code}])===true
}

export const barHeight=82

export function openBusinessPage(win:BrowserWindow,access:ExperienceAccess,other:boolean,changed:()=>void) {
  const {origin,grant}=access
  const partition=restrictedSession()
  const view=new WebContentsView({webPreferences:{...protectedView,session:partition}})
  const page=view.webContents
  const permitted=(raw:string)=>localPage(origin,raw)
  let closed=false
  partition.webRequest.onBeforeRequest((d,reply)=>{
    reply({cancel:closed || !permitted(d.url) || d.resourceType==='subFrame'})
  })
  partition.webRequest.onBeforeSendHeaders((d,reply)=>{
    if (closed || !permitted(d.url)) return reply({cancel:true})
    const headers=d.requestHeaders
    for (const key of Object.keys(headers))
      if (/^(?:x-yss-.*|authorization|proxy-authorization|cookie|referer)$/i.test(key)) delete headers[key]
    headers['X-Yss-Experience']=grant
    if (other) headers['X-Yss-Staff']='other'
    reply({requestHeaders:headers})
  })
  page.setWindowOpenHandler(()=>({action:'deny'}))
  page.on('will-navigate',(e,url)=>{if (!permitted(url)) e.preventDefault()})
  page.on('will-redirect',(e,url)=>{if (!permitted(url)) e.preventDefault()})
  page.on('will-attach-webview',e=>e.preventDefault())
  page.on('will-prevent-unload',e=>e.preventDefault())
  page.on('did-navigate',changed)
  page.on('did-navigate-in-page',changed)
  page.on('render-process-gone',()=>{if (!closed && !win.isDestroyed()) win.destroy()})
  win.contentView.addChildView(view)
  const layout=()=>{
    if (closed || win.isDestroyed()) return
    const [width,height]=win.getContentSize()
    view.setBounds({x:0,y:barHeight,width,height:Math.max(0,height-barHeight)})
  }
  layout()
  win.on('resize',layout)
  return {
    other,
    show:(visible:boolean)=>{if (!closed) view.setVisible(visible)},
    url:()=>closed || page.isDestroyed()?'':page.getURL(),
    async load(url?:string) {
      const path=url??origin+access.destination.path
      if (!permitted(path)) throw new Error('体验页面已失效')
      await page.loadURL(path)
      if (closed || !permitted(page.getURL())) return false
      page.focus()
      return url ? true : revealEntry(page,access.destination.reveal)
    },
    close() {
      if (closed) return
      closed=true
      win.off('resize',layout)
      if (!win.isDestroyed()) win.contentView.removeChildView(view)
      if (!page.isDestroyed()) page.close({waitForBeforeUnload:false})
      partition.webRequest.onBeforeSendHeaders(null)
      partition.webRequest.onBeforeRequest((_d,cb)=>cb({cancel:true}))
      void partition.closeAllConnections().catch(()=>{})
      void partition.clearStorageData().catch(()=>{})
    },
  }
}

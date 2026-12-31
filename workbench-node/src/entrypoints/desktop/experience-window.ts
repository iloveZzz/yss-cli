import { BrowserWindow, screen } from 'electron'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { call } from '../../client.js'
import type { SessionInfo } from '../../protocol.js'
import type { ExperienceAccess } from '../../protocol/experience.js'
import { localPage, openBusinessPage, protectedView, restrictedSession } from './experience-page.js'

const toolbar='data:text/html;charset=utf-8,'+encodeURIComponent(`<!doctype html><html lang="zh-CN">
<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
*{box-sizing:border-box}body{margin:0;font:13px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;color:#242624;background:white}
header{height:82px;padding:10px 18px;border-bottom:1px solid #dadeda}
nav{display:flex;gap:9px;align-items:center}
strong{font-size:14px;max-width:26%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-right:4px}
input{min-width:0;flex:1;height:30px;padding:0 10px;font:12px ui-monospace,monospace;background:#f5f6f5;color:#515853;border:0;border-radius:6px}
button{font:inherit;font-weight:500;color:inherit;background:transparent;cursor:pointer;padding:4px 11px;border-radius:6px;border:1px solid #d7ddd9;min-height:31px}
button:hover{background:#f2f5f3}button:disabled{opacity:.58;cursor:default}button:focus-visible,input:focus-visible{outline:2px solid #0d794b;outline-offset:2px}
#back{color:white;background:#0b7448;border-color:#0b7448}#back:hover{background:#075634}
p{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#45514a;margin:8px 0 0}p.warn{color:#95490e}
@media(prefers-color-scheme:dark){body{background:#202422;color:#f0f5f2}header,button{border-color:#4a534f}p{color:#cad9d2}p.warn{color:#ffbb84}input,button:hover{background:#303733;color:white}}
</style>
<header><nav aria-label="本机体验"><strong>正在打开体验</strong><input readonly aria-label="当前业务页面网址">
<button id="home">回到起点</button><button id="fresh">新页打开</button><button id="staff" hidden>切换员工</button><button id="back">返回验收</button></nav>
<p role="status">正在载入业务页面…</p></header></html>`)

const shape=z.object({
  id:z.uuid(),number:z.int().positive(),origin:z.string().regex(/^http:\/\/127\.0\.0\.1:\d{4,5}$/),
  grant:z.string().regex(/^[a-f0-9]{64}$/),alternate:z.boolean(),expires:z.string(),updated:z.boolean().optional(),
  destination:z.object({path:z.string().regex(/^\/(?:#\/)?(?![\/#])[a-zA-Z0-9_./-]*$/),title:z.string().max(160),
    hint:z.string().max(500),reveal:z.enum(['focus','notifications','unbound']).optional()}),
})
const attach=async(session:SessionInfo,id:string)=>{
  const out=shape.safeParse(await call(session,'/api/acceptance-board/experience',{action:'attach',id},12000))
  if (!out.success || out.data.id!==id || !(Date.parse(out.data.expires)>Date.now()) ||
      !localPage(out.data.origin,out.data.origin+out.data.destination.path)) return
  return out.data
}

type WindowEvent='opened'|'returned'|'failed'
function createWindow(main:BrowserWindow,access:ExperienceAccess,refresh:()=>Promise<ExperienceAccess|undefined>,
  report:(event:WindowEvent)=>void) {
  const {width,height}=screen.getDisplayMatching(main.getBounds()).workAreaSize
  const title='任务 #'+access.number+' · '+access.destination.title
  const partition=restrictedSession()
  partition.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('data:text/html')}))
  const win=new BrowserWindow({width:Math.min(width,1420),height:Math.min(height,960),
    minWidth:900,minHeight:610,show:false,title:title+' · 独立体验',autoHideMenuBar:true,parent:main,
    webPreferences:{...protectedView,session:partition,preload:fileURLToPath(new URL('./experience-bar-preload.cjs',import.meta.url))}})
  const bar=win.webContents
  bar.on('will-navigate',e=>e.preventDefault())
  bar.setWindowOpenHandler(()=>({action:'deny'}))
  bar.on('page-title-updated',e=>e.preventDefault())
  type Page=ReturnType<typeof openBusinessPage>
  let original:Page|undefined,secondary:Page|undefined
  let busy=false,problem='',closed=false,checking=false
  let updated=access.updated
  const current=()=>secondary??original
  const time=new Date(access.expires).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})
  function update() {
    if (closed || bar.isDestroyed()) return
    const url=current()?.url()??''
    const taskHint=current()?.other?'当前为员工乙，页面只展示这个账号可见的数据。':access.destination.hint
    const hint=problem || (busy?'正在打开业务页面…':(updated?'工程已更新，返回验收可体验新版。':'')+taskHint)
    bar.send('experience:state',{title,url:localPage(access.origin,url)?url:'',alternate:access.alternate,secondary:!!secondary,
      busy,other:!!current()?.other,warn:!!problem || !!updated,hint:hint+'　·　独立测试数据，'+time+' 前可重复打开'})
  }
  async function show(action:'home'|'staff'|'fresh') {
    if (closed || busy) return
    busy=true
    problem=''
    update()
    try {
      const other=!!current()?.other
      if (action==='fresh') {
        if (secondary) {
          secondary.close()
          secondary=undefined
          original?.show(true)
        } else if (original && localPage(access.origin,original.url())) {
          const link=original.url()
          original.show(false)
          secondary=openBusinessPage(win,access,other,update)
          await secondary.load(link)
        }
        return
      }
      secondary?.close()
      secondary=undefined
      original?.close()
      original=openBusinessPage(win,access,action==='staff'?!other:other,update)
      if (!await original.load()) problem='未能自动展开「'+access.destination.title+'」，请在当前页面打开，或点「回到起点」重试。'
    } catch {
      problem='业务页面加载失败。请点「回到起点」重试，或返回验收重新准备。'
    } finally { busy=false;update() }
  }
  bar.ipc.on('experience:toolbar',(event,action:unknown)=>{
    if (closed || event.senderFrame!==bar.mainFrame || bar.getURL()!==toolbar) return
    if (action==='back') {
      report('returned')
      win.close()
      if (!main.isDestroyed()) {main.show();main.focus()}
    } else if (action==='home' || action==='fresh' || action==='staff' && access.alternate) void show(action)
  })
  const timer=setInterval(async()=>{
    if (closed || checking) return
    checking=true
    try {
      const fresh=await refresh()
      if (closed) return
      if (!fresh || fresh.origin!==access.origin || fresh.grant!==access.grant) win.destroy()
      else if (fresh.updated!==updated) {updated=fresh.updated;update()}
    } catch { if (!closed) win.destroy() }
    finally {checking=false}
  },3500)
  const destroy=()=>{if (!closed) win.destroy()}
  main.once('closed',destroy)
  win.once('closed',()=>{
    closed=true
    clearInterval(timer)
    main.off('closed',destroy)
    original?.close()
    secondary?.close()
  })
  const ready=win.loadURL(toolbar).then(async()=>{
    if (closed) return false
    win.show()
    win.focus()
    await show('home')
    return !closed && !!original?.url()
  }).catch(()=>{destroy();return false})
  return {win,ready}
}

export function registerExperienceWindow(main:BrowserWindow,authorize:(frame:Electron.WebFrameMain|null)=>Promise<SessionInfo>) {
  const live=new Map<string,ReturnType<typeof createWindow>>()
  main.webContents.ipc.handle('yss:desktop-experience',async (event,raw:unknown)=>{
    if (typeof raw!=='string' || !z.uuid().safeParse(raw).success) return false
    const frame=event.senderFrame
    const session=await authorize(frame)
    const refresh=async()=>{
      const fresh=await authorize(frame)
      if (session.instanceId!==fresh.instanceId) return
      return attach(fresh,raw)
    }
    const access=await attach(session,raw)
    if (!access || (await authorize(frame)).instanceId!==session.instanceId) return false
    const current=live.get(raw)
    if (current && !current.win.isDestroyed()) {
      if (current.win.isMinimized()) current.win.restore()
      current.win.show()
      current.win.focus()
      return current.ready
    }
    const report=(event:WindowEvent)=>{
      void call(session,'/api/acceptance-board/experience',{action:'window',id:raw,event},5000).catch(()=>undefined)
    }
    const item=createWindow(main,access,refresh,report)
    void item.ready.then(opened=>report(opened?'opened':'failed'))
    live.set(raw,item)
    item.win.once('closed',()=>live.delete(raw))
    return item.ready
  })
}

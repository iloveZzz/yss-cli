import { chromium, type Page } from 'playwright-core'
import { z } from 'zod'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { type Bundle, hash, unavailable } from './application-build.js'
import { startApplication } from './application-host.js'

const short=z.string().min(1).max(220)
const selector=short.refine(s=>!s.includes('>>') && !s.includes('=javascript:') && !/[\0\r\n]/.test(s))
const httpPath=short.regex(/^\/api\/[a-zA-Z0-9_/.-]+$/)
const httpStatus=z.int().min(100).max(599)
const field=short.regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/)
const step=z.union([
  z.tuple([z.enum(['reload','fits','restart'])]),
  z.tuple([z.enum(['click','focus','visible','focused','enabled','disabled']),selector]),
  z.tuple([z.literal('press'),z.enum(['Enter','Space','Escape','Tab','ArrowLeft','ArrowRight'])]),
  z.tuple([z.literal('tab'),z.int().min(0).max(2)]),
  z.tuple([z.literal('width'),z.int().min(300).max(1600)]),
  z.tuple([z.literal('text'),selector,z.string().max(280)]),
  z.tuple([z.literal('count'),selector,z.int().min(0).max(10000)]),
  z.tuple([z.literal('writes'),z.int().min(0).max(1000)]),
  z.tuple([z.literal('fault'),z.enum(['read','lose-response','off']),httpPath]),
  z.tuple([z.literal('request'),httpPath,field,short,z.enum(['GET','POST','DELETE','PUT']),z.string().max(1024),z.array(httpStatus).min(1).max(4)]),
  // Exclusive create, ownership, unauthorized delete, release, stale replay.
  z.tuple([z.literal('race'),httpPath,field,short,short,z.string().min(2).max(512),field,field,z.int().min(1).max(50)]),
])
const schema=z.array(z.object({
  item:short, name:short, steps:z.array(step).min(1).max(96),
  failurePath:short.optional(),
}).strict()).min(1).max(96)
export type Recipe=z.infer<typeof schema>
export function parseRecipe(raw:unknown,ids:string[]) {
  const parsed=schema.safeParse(raw)
  if (!parsed.success || !scanManagedContent('test-steps',JSON.stringify(raw)).clean)
    unavailable('缺少有效的独立浏览器步骤，请测试成员补齐本次检查，未执行未知脚本。')
  const rows=parsed.data
  if (ids.some(id=>!rows.some(c=>c.item===id)) || rows.some(c=>!ids.includes(c.item)) ||
      new Set(rows.map(c=>hash([c.item,c.name]))).size!==rows.length ||
      rows.reduce((n,c)=>n+c.steps.length,0)>640 ||
      rows.some(c=>!c.steps.some(([op])=>['click','press','reload','request','race','restart','fault','tab','width'].includes(op)) ||
        !c.steps.some(([op])=>['visible','focused','enabled','disabled','text','count','writes','fits','request','race'].includes(op))))
    unavailable('独立步骤需要逐条匹配本版条款，并包含真实操作及可观察的预期。')
  return rows
}
type Instance=Awaited<ReturnType<typeof startApplication>>
class Mismatch extends Error {}
function expect(ok:boolean,detail:string) { if (!ok) throw new Mismatch(detail) }
async function race(app:Instance,args:Extract<Recipe[number]['steps'][number],['race',...unknown[]]>,signal:AbortSignal) {
  const [,path,header,a,b,payload,key,owner,n]=args
  const input=JSON.parse(payload)
  if (!input || Array.isArray(input) || typeof input!=='object' || !Object.keys(input).length || a===b)
    unavailable('并发测试需要两个不同身份与相同的业务输入。')
  const call=async (i:number,actor:string,method='GET',suffix='')=>
    app.invoke(i,path+suffix,method,{[header.toLowerCase()]:actor},method==='POST'?Buffer.from(payload):undefined)
  let last=''
  for (let i=0;i<n;i++) {
    signal.throwIfAborted()
    const actors=i%2?[b,a]:[a,b]
    const r=await Promise.all(actors.map((s,k)=>call(k,s,'POST')))
    const codes=r.map(v=>v.status).sort().join('/')
    expect(codes==='201/409','第 '+(i+1)+' 轮并发提交返回 '+codes)
    const k=r.findIndex(v=>v.status===201)
    const winner=actors[k],other=actors[1-k],id=JSON.parse(r[k].body.toString())[key]
    expect(typeof id==='string' && !!id && id!==last,'新记录标识缺失或重用')
    const records=async(actor:string)=>{
      const row=await call(1-k,actor)
      expect(row.status===200,'无法读取提交后的记录')
      return (JSON.parse(row.body.toString()) as Record<string,unknown>[]).filter(v=>
        Object.keys(input).every(name=>input[name]===v[name]))
    }
    const found=await records(winner)
    expect(found.length===1 && found[0][owner]===winner && found[0][key]===id,'存储与成功提交者不一致')
    expect(!(await records(other))[0]?.[key],'另一身份可见私有标识')
    const del=(who:string,value:string)=>call(0,who,'DELETE','/'+encodeURIComponent(value))
    if (last) expect((await del(other,last)).status===404,'旧请求作用于重订记录')
    expect((await del(other,id)).status===403 && (await records(winner))[0]?.[key]===id,'他人取消未被拒绝或原记录已变化')
    expect((await del(winner,id)).status===200,'本人未能释放记录')
    last=id
  }
  return '双进程 '+n+' 轮共 '+n*2+' 次 HTTP 提交，每轮一份 201、一份 409，归属、越权拒绝、重订和过期请求核对通过'
}
function locate(page:Page,s:string) {
  if (s.startsWith('@')) return page.getByRole('button',{name:s.slice(1),exact:true})
  if (s.startsWith('~')) return page.getByText(s.slice(1),{exact:true}).first()
  return page.locator('css='+s)
}

export async function observe(bundle:Bundle,recipe:Recipe,signal:AbortSignal) {
  signal.throwIfAborted()
  const browser=await chromium.launch({channel:'chrome',chromiumSandbox:true,headless:true,timeout:15000,
    args:['--disable-background-networking','--disable-extensions','--disable-sync','--disable-quic','--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']})
  const abort=()=>{void browser.close().catch(()=>{})}
  signal.addEventListener('abort',abort,{once:true})
  const results:{item:string;check:string;observation:string;result:'pass'|'fail';failurePath?:string}[]=[]
  try {
    for (const test of recipe) {
      signal.throwIfAborted()
      const app=await startApplication(bundle,signal,bundle.server.length?2:1)
      try {
        const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,viewport:{width:1340,height:900}})
        context.setDefaultTimeout(3800)
        const pages:Page[]=[]
        let writes=0,fault='',routePath='',lost=0
        const actions:string[]=[]
        const errors:string[]=[]
        await context.routeWebSocket('**/*',socket=>socket.close())
        await context.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url())
          if (url.origin!==app.origin || req.isNavigationRequest() && !['/','/index.html',new URL(app.url).pathname].includes(url.pathname))
            return route.abort()
          if (!['GET','HEAD'].includes(req.method())) writes++
          if (url.pathname===routePath) {
            if (fault==='read' && req.method()==='GET') return route.abort()
            if (fault==='lose-response' && req.method()==='POST') {
              const response=await route.fetch({maxRedirects:0,maxRetries:0})
              if (response.status()===201) lost++
              return route.abort()
            }
          }
          await route.continue()
        })
        const open=async()=>{
          const page=await context.newPage()
          page.on('pageerror',()=>errors.push('页面脚本异常'))
          await page.goto(app.url)
          pages.push(page)
          return page
        }
        let page=await open()
        let failed='',index=0
        try {
          for (const s of test.steps) {
            index++
            signal.throwIfAborted()
            const op=s[0]
            if (op==='tab') { while (pages.length<=s[1]) await open();page=pages[s[1]];await page.bringToFront() }
            else if (op==='press') await page.keyboard.press(s[1])
            else if (op==='reload') await page.reload()
            else if (op==='restart') { await app.restart();await page.reload();actions.push('服务已重启') }
            else if (op==='width') await page.setViewportSize({width:s[1],height:844})
            else if (op==='fits') expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'页面横向溢出')
            else if (op==='fault') { fault=s[1];routePath=s[2] }
            else if (op==='writes') {
              await page.waitForTimeout(300)
              expect(writes===s[1] && (fault!=='lose-response' || lost===1),'观察到写入 '+writes+' 次，成功后截断 '+lost+' 次')
              actions.push('写入 '+writes+' 次，成功后截断 '+lost+' 次')
            } else if (op==='race') actions.push(await race(app,s,signal))
            else if (op==='request') {
              const r=await app.invoke(0,s[1],s[4],{[s[2].toLowerCase()]:s[3]},s[5]?Buffer.from(s[5]):undefined)
              expect(s[6].includes(r.status),'HTTP 返回 '+r.status)
              actions.push(s[4]+' '+r.status)
            } else {
              const el=locate(page,String(s[1]))
              if (op==='click') await el.click()
              else if (op==='focus') await el.focus()
              else if (op==='visible') {await el.waitFor({state:'visible'}); actions.push(s[1]+' 可见')}
              else {
                const expected=op==='text'||op==='count'?s[2]:true
                let value:unknown
                for (let i=0;i<20;i++) {
                  if (op==='count') value=await el.count()
                  else if (op==='text') value=(await el.innerText()).trim()
                  else if (op==='focused') value=await el.evaluate(e=>e===document.activeElement)
                  else value=op==='enabled'?await el.isEnabled():await el.isDisabled()
                  if (value===expected) break
                  await page.waitForTimeout(65)
                }
                expect(value===expected,op+' '+s[1]+' 预期 '+expected+'，实际 '+String(value).slice(0,120))
                actions.push(op+' '+s[1]+'='+value)
              }
            }
          }
          expect(!errors.length,'发生页面脚本异常')
        } catch(e) {
          if (!(e instanceof Mismatch)) throw e
          failed='第 '+index+' 步 '+e.message
        } finally {await context.close()}
        signal.throwIfAborted()
        results.push({item:test.item,check:'联调 · '+test.name,
          observation:(failed || '完成 '+index+' 步')+' · '+actions.join('，'),result:failed?'fail':'pass',
          ...(failed && test.failurePath ? {failurePath:test.failurePath}:{})})
      } finally {await app.stop()}
    }
    return {results,version:browser.version()}
  } finally { signal.removeEventListener('abort',abort);await browser.close() }
}

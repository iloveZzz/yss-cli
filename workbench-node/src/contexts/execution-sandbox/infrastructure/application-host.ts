import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { type Bundle, environment, restore, spawnApp, temp, unavailable } from './application-build.js'

type Reply={status:number;body:Buffer;type:string}
const maxBody=2*1024*1024
const mime:Record<string,string>={html:'text/html',css:'text/css',js:'text/javascript',mjs:'text/javascript',png:'image/png',
  svg:'image/svg+xml',jpg:'image/jpeg',webp:'image/webp',ico:'image/x-icon',woff:'font/woff',woff2:'font/woff2'}
function send(res:ServerResponse,status:number,data:Buffer|string,type='text/plain; charset=utf-8') {
  if (res.destroyed || res.headersSent) return
  res.writeHead(status,{
    'content-type':type,'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff',
    'cross-origin-resource-policy':'same-origin','cross-origin-opener-policy':'same-origin',
    'content-security-policy':"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'; img-src 'self' data:; worker-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
  })
  res.end(data)
}
// Redirect Node's HTTP listen call to a private, per-process Unix socket. The
// kernel denies all IP connections, even if a project overrides this adapter.
const adapter = [
  "const http=require('node:http')",
  "const parent=process.ppid;setInterval(()=>{if(process.ppid!==parent||parent===1)process.exit(1)},1000).unref()",
  "const listen=http.Server.prototype.listen",
  "http.Server.prototype.listen=function(...args){const cb=args.at(-1);return listen.call(this,process.env.YSS_SOCKET,...(typeof cb==='function'?[cb]:[]))}",
].join('\n')

export async function startApplication(bundle:Bundle,signal:AbortSignal,replicas=1) {
  signal.throwIfAborted()
  if (bundle.environment!==environment()) unavailable('本机运行环境与受测版不一致。')
  const root=temp(), code=join(root,'code')
  const secret=randomBytes(24).toString('hex')
  const cookie='yss_'+randomBytes(8).toString('hex')+'='+secret
  const files=new Map(bundle.web.map(f=>['/'+f.path,Buffer.from(f.content,'base64')]))
  const sockets:string[]=[]
  const workers=new Set<ReturnType<typeof spawnApp>>()
  const controller=new AbortController()
  const lifetime=AbortSignal.any([signal,controller.signal])
  let stopping:Promise<void>|undefined,origin='',host='',restarting=false
  let resolve!:()=>void
  const closed=new Promise<void>(r=>{resolve=r})
  const invoke=(i:number,path:string,method:string,headers:IncomingHttpHeaders={},data?:Buffer) => new Promise<Reply>((resolve,reject)=>{
    if (!sockets[i] || !/^\/api\/[^\s\\#]*$/.test(path)) return reject(Error('invalid request'))
    const outgoing:Record<string,string>={host,origin,'content-type':'application/json'}
    for (const [key,value] of Object.entries(headers)) if (/^x-[a-z0-9-]+$/.test(key) && typeof value==='string') outgoing[key]=value
    const req=request({socketPath:sockets[i],method,path,headers:outgoing,agent:false,signal:lifetime},response=>{
      const chunks:Buffer[]=[]
      let size=0
      response.on('data',(chunk:Buffer)=>{
        if ((size+=chunk.length)>maxBody) response.destroy(Error('oversized'))
        else chunks.push(chunk)
      })
      response.on('error',reject)
      response.on('end',()=>resolve({status:response.statusCode??500,body:Buffer.concat(chunks),type:'application/json'}))
    })
    req.setTimeout(4500,()=>req.destroy(Error('timeout')))
    req.on('error',reject)
    req.end(data)
  })
  const server=createServer(async (req,res)=>{
    const path=req.url??'',method=req.method??'GET'
    try {
      if (!host || req.headers.host!==host || (req.headers.origin && req.headers.origin!==origin))
        return send(res,403,'禁止跨来源访问')
      if (path==='/__open/'+secret && method==='GET') {
        res.setHeader('set-cookie',cookie+'; HttpOnly; Path=/; SameSite=Strict')
        // A link opened from the workbench has a different port. A server
        // redirect would keep that request's original cross-site fetch context.
        if (req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site']))
          return send(res,200,"<!doctype html><meta charset=utf-8><title>正在打开受测版</title><script>location.replace('/')</script>",'text/html; charset=utf-8')
        res.setHeader('location','/')
        return send(res,303,'')
      }
      if (!req.headers.cookie?.split(/;\s*/).includes(cookie) ||
          req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site']))
        return send(res,403,'请从交付回执打开')
      if (path.startsWith('/api/')) {
        if (!sockets.length || !['GET','POST','PUT','DELETE','PATCH'].includes(method) ||
            method!=='GET' && req.headers.origin!==origin) return send(res,403,'请求被拒绝')
        const chunks:Buffer[]=[]
        let size=0
        for await (const chunk of req) {
          if ((size+=chunk.length)>maxBody) return send(res,413,'请求过大')
          chunks.push(chunk)
        }
        const result=await invoke(0,path,method,req.headers,Buffer.concat(chunks))
        return send(res,result.status,result.body,result.type)
      }
      const key=path==='/'?'/index.html':path.split('?')[0]
      const bytes=files.get(key), type=mime[key.split('.').at(-1)!]
      if (method!=='GET' || !bytes || !type) return send(res,404,'无此资源')
      send(res,200,bytes,type)
    } catch { send(res,503,'服务暂不可用') }
  })
  server.requestTimeout=10000
  server.headersTimeout=6000
  server.maxConnections=32
  const drain=async()=>{
    const active=[...workers]
    workers.clear()
    active.forEach(p=>p.kill())
    await Promise.all(active.map(p=>p.done))
    sockets.length=0
  }
  const stop=()=>stopping??=Promise.resolve().then(async()=>{
    controller.abort()
    signal.removeEventListener('abort',abort)
    const complete=new Promise<void>(r=>server.close(()=>r()))
    server.closeAllConnections()
    await Promise.all([complete,drain()])
    rmSync(root,{recursive:true,force:true})
  }).finally(resolve)
  const abort=()=>{void stop().catch(()=>{})}
  signal.addEventListener('abort',abort,{once:true})
  async function boot() {
    if (!bundle.server.length) return
    lifetime.throwIfAborted()
    for (let i=0;i<replicas;i++) {
      const socket=join(root,'node'+i+'.sock')
      rmSync(socket,{force:true})
      sockets.push(socket)
      const worker=spawnApp(root,code,['--require',join(root,'listen.cjs'),'server.mjs',host.split(':')[1],
        join(root,'web'),join(root,'sample.sqlite')],lifetime,socket)
      workers.add(worker)
      void worker.done.then(()=>{ if (!restarting && workers.has(worker)) abort() })
      let ready=false
      for (let tries=0;tries<70 && !lifetime.aborted;tries++) {
        try {
          const result=await invoke(i,'/api/__yss_ready','GET')
          if (result.status<500) { ready=true;break }
        } catch { /* socket not listening yet */ }
        await pause(60)
      }
      if (!ready) unavailable('临时服务未就绪，请核对 Node 入口、数据库及隔离权限。')
    }
  }
  const restart=async()=>{
    restarting=true
    try {await drain();await boot()} finally {restarting=false}
  }
  try {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const addr=server.address()
    if (!addr || typeof addr==='string') unavailable('本地体验端口不可用。')
    host='127.0.0.1:'+addr.port
    origin='http://'+host
    if (bundle.server.length) {
      mkdirSync(code,{mode:0o700})
      restore(code,bundle.server)
      restore(join(root,'web'),bundle.web)
      writeFileSync(join(root,'listen.cjs'),adapter,{mode:0o400})
      await boot()
    }
    lifetime.throwIfAborted()
    const check=await fetch(origin+'/',{headers:{cookie},signal:AbortSignal.any([lifetime,AbortSignal.timeout(3000)])})
    if (!check.ok || !Buffer.from(await check.arrayBuffer()).equals(files.get('/index.html')!)) unavailable('页面就绪探测失败。')
    return {origin,url:origin+'/__open/'+secret,invoke,restart,stop,closed}
  } catch (e) { await stop();throw e }
}

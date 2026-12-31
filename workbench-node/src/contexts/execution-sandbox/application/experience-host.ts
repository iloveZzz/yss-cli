import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { WebAsset } from './experience-web.js'
import { ServiceProblem } from './service-profile.js'

export type ExperienceApi={port:number;channel?:string;loseReply?:boolean;routes?:{method:string;path:string}[]}
const unavailable='业务服务暂时不可用，请重新开始体验。'
const access='x-yss-experience'
const policy="default-src 'none'; base-uri 'self'; object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; form-action 'self'"

async function bytes(stream:IncomingMessage,limit:number) {
  const chunks:Buffer[]=[]
  let length=0
  for await (const part of stream) {
    if ((length+=part.length)>limit) throw new ServiceProblem(unavailable)
    chunks.push(part)
  }
  if (!stream.complete) throw new ServiceProblem(unavailable)
  return Buffer.concat(chunks)
}

// Per-run synthetic staff identities never enter the UI, the Electron
// renderer, its storage, a URL, a work record or a project checkout.
async function testStaff(channel:string,other:boolean) {
  const name=join(channel,other?'other':'identity')
  if (await realpath(name)!==name) throw new ServiceProblem(unavailable)
  const fd=await open(name,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const info=await fd.stat()
    if (!info.isFile() || info.nlink!==1 || info.size>16384) throw new ServiceProblem(unavailable)
    const value=await fd.readFile('utf8')
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) throw new ServiceProblem(unavailable)
    return 'Bearer '+value
  } finally {await fd.close()}
}

export async function contactApi(api:ExperienceApi,signal:AbortSignal,path:string,method:string,
  body?:Buffer,headers:IncomingMessage['headers']={},other=false) {
  const allow:Record<string,string>={accept:'application/json, text/plain'}
  for (const name of ['idempotency-key','if-match','content-type','x-requested-with','x-scrm-activity','accept-language']) {
    const value=headers[name]
    if (typeof value==='string' && value.length<=512) allow[name]=value
  }
  if (body) {
    allow['content-type']??='application/json'
    allow['content-length']=String(body.length)
  }
  if (api.channel) allow.authorization=await testStaff(api.channel,other)
  const response=await new Promise<IncomingMessage>((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',port:api.port,method,path,headers:allow,agent:false,
      signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])},resolve)
    req.once('error',reject)
    req.end(body)
  })
  const status=response.statusCode??503
  const data=await bytes(response,12*1024*1024)
  const type=response.headers['content-type']?.split(';')[0].toLowerCase()
  const mime=type && /^(?:application\/(?:json|[\w.-]+\+json)|text\/plain|image\/(?:png|jpeg|webp|gif))$/.test(type)
    ? type : 'application/octet-stream'
  return {status,data,mime}
}

function routeAllowed(routes:ExperienceApi['routes'],method:string,path:string) {
  if (!routes) return false
  const pieces=path.split('/')
  return routes.some(route=>route.method===method && route.path.split('/').length===pieces.length &&
    route.path.split('/').every((s,i)=>s===pieces[i] || !!pieces[i] && (s.startsWith(':') || s.startsWith('{'))))
}

function respond(res:ServerResponse,status:number,body:Buffer|string='',type='text/plain; charset=utf-8') {
  res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer','Content-Security-Policy':policy,'Cross-Origin-Resource-Policy':'same-origin',
    'X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()'})
  res.end(body)
}

// A different port alone is not a session boundary. Only the temporary
// desktop partition can add the per-run header. Never forward cookies,
// redirects, host credentials, the access header or response headers.
export async function hostExperience(files:Map<string,WebAsset>,page:string,api:ExperienceApi|undefined,
  signal:AbortSignal,active:()=>boolean) {
  const grant=randomBytes(32).toString('hex')
  let origin='',host='',interrupted=false
  const server=createServer(async (req,res)=>{
    try {
      const method=req.method??'',path=req.url??''
      const {headers}=req
      if (signal.aborted || !host || headers.host!==host || headers[access]!==grant || !active() ||
          headers.origin && headers.origin!==origin || headers['sec-fetch-site'] && !['none','same-origin'].includes(headers['sec-fetch-site']) ||
          path.length>8192 || !/^\/(?!\/)/.test(path) || /[#\\\x00-\x1f]/.test(path)) return respond(res,403,'请从工作台重新打开体验。')
      const file=decodeURIComponent(path.split('?')[0])
      if (file.includes('..') || file.includes('//') || /[\\\x00-\x1f]/.test(file)) return respond(res,400)
      const apiPath=file.startsWith('/api/') || routeAllowed(api?.routes,method,file)
      if (apiPath) {
        if (!api || !/^(?:GET|POST|PATCH|PUT|DELETE)$/.test(method) || method!=='GET' && headers.origin!==origin ||
            !/^\/[\w.-]+(?:\/[\w.-]+)*\/?$/.test(file) || file!==path.split('?')[0] ||
            /^\/api\/(?:auth|admin|sessions?|login|logout|oauth2|keys|management)(?:\/|$)/i.test(file) ||
            api.routes && !routeAllowed(api.routes,method,file)) return respond(res,403)
        const body=method==='GET'?undefined:await bytes(req,4*1024*1024)
        const other=!!api.channel && headers['x-yss-staff']==='other'
        const {status,data,mime}=await contactApi(api,signal,path,method,body,headers,other)
        if (!active()) return respond(res,410)
        if (api.loseReply && !other && !interrupted && method==='POST' && file==='/api/notifications/read' &&
            status===200 && mime==='application/json' && JSON.parse(data.toString('utf8')).success===true) {
          // Interrupt exactly one response, only after a real successful
          // commit. The app's own retry still hits the original service.
          interrupted=true
          // Send the headers before cutting the response short. Chromium
          // may transparently replay a reused socket lost before headers.
          res.writeHead(200,{'Content-Type':mime,'Content-Length':data.length,'Connection':'close','Cache-Control':'no-store'})
          res.flushHeaders()
          res.socket?.end()
          return
        }
        return respond(res,status,data,mime)
      }
      if (!['GET','HEAD'].includes(method)) return respond(res,405)
      const asset=files.get(file)??((file==='/' || headers['sec-fetch-dest']==='document' &&
        !/\.[a-z0-9]+$/i.test(file)) ? files.get('/'+page) : undefined)
      if (!asset) return respond(res,404,'当前体验未包含该资源。')
      return respond(res,200,method==='GET'?asset.bytes:'',asset.type)
    } catch { if (!res.headersSent) respond(res,503,unavailable); else res.destroy() }
  })
  server.requestTimeout=30000
  server.headersTimeout=7000
  server.maxConnections=64
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  host='127.0.0.1:'+(server.address() as AddressInfo).port
  origin='http://'+host
  const close=()=>{
    server.close()
    server.closeAllConnections()
  }
  if (signal.aborted) {close();signal.throwIfAborted()}
  signal.addEventListener('abort',close,{once:true})
  return {origin,grant,close}
}

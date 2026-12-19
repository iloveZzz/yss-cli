import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { sha256, WorkbenchError } from '../../../protocol.js'
import { scanManagedContent } from '../../../kernel/security/sanitize.js'
import { buildVerifierSeatbeltPolicy } from './verifier-seatbelt.js'
import type { VerificationInputs } from './verification-inputs.js'

export function unavailable(message:string):never { throw new WorkbenchError('CONFLICT',message,409) }
export const hash = (input:unknown) => sha256(JSON.stringify(input))
export type Source = {projectId:string; path:string; head:string}
type File = {path:string; content:string; executable:boolean}
export type Bundle = {web:File[]; server:File[]; inputs:string; environment:string; sources:string[]}
export const nodePath = () => process.versions.electron ? '/usr/local/bin/node' : process.execPath
const executable = () => realpathSync(nodePath())
const safe = (path:string) => path.length < 512 && path.split('/').every(p =>
  /^[^./\\:\x00-\x1f][^/\\:\x00-\x1f]*$/.test(p) && !/^(node_modules|secrets?|private|credentials?|dist|test|tests|docs)$/i.test(p))
const webResource = /\.(?:js|mjs|html|css|svg|png|webp|ico|jpg|woff2?)$/i
const inputFile = /^(?:index\.html|(?:package|tsconfig)\.json|pnpm-lock\.yaml|vite\.config\.[a-z]+|(?:src\/|public\/).+|[^/]+\.(?:css|m?js|svg|png))$/
const allowed = (path:string) => safe(path) && inputFile.test(path) && !/^(verify|combine|.*\.test)\.m?js$/.test(path)
// Candidate-only tests are part of the approved snapshot and already executed
// by its verifier. Never expose their source through the preview server.
const testOnly = (path:string) => /^(?:tests?\/)?[\w-][\w.-]*\.(?:test|spec)\.[cm]?[jt]s$/.test(path)
const limit = 24*1024*1024
function tree(project:Source) {
  if (!/^[0-9a-f]{40,64}$/.test(project.head)) unavailable('请先建立可核对的工程基线。')
  const git = (args:string[],input?:string) => execFileSync('/usr/bin/git',args,{
    input,cwd:project.path,timeout:8000,maxBuffer:limit,stdio:['pipe','pipe','pipe'],
    env:{LANG:'C',PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_OPTIONAL_LOCKS:'0',
      GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0'},
  })
  const entries=git(['ls-tree','-rz',project.head,'--','.']).toString().split('\0').flatMap(row=>{
    if (!row) return []
    const [mode,type,id] = row.slice(0,row.indexOf('\t')).split(' ')
    const path = row.slice(row.indexOf('\t')+1)
    if (!allowed(path)) return []
    if (type !== 'blob' || !['100644','100755'].includes(mode)) unavailable('应用文件包含链接或子模块。')
    return [{path,id,executable:mode==='100755'}]
  })
  return {entries,git}
}

export function discoverApplication(projects:Source[],reviewPath:string,spec:string) {
  const trees=projects.map(p=>({project:p,paths:tree(p).entries.map(e=>e.path)}))
  const pages=trees.filter(t=>t.paths.includes('index.html'))
  if (!pages.length) return
  const servers=trees.filter(t=>t.paths.includes('server.mjs'))
  if (pages.length!==1 || servers.length>1) unavailable('有多个应用入口，需明确本次验收的页面和服务。')
  const web=pages[0]
  const vite=web.paths.some(p=>p.startsWith('vite.config.'))
  // A static tree supplies browser assets verbatim. In a shared source root
  // there is no trustworthy boundary between client and server modules.
  if (!vite && web===servers[0])
    unavailable('同一目录含页面和服务端源码，请提供独立的前端构建或分开的静态工程。')
  if (vite && !web.paths.includes('pnpm-lock.yaml')) unavailable('缺少本版前端依赖锁，未启动构建。')
  let recipe:string|undefined
  if (/^[a-f0-9]{64}$/.test(spec)) {
    const file=join(realpathSync(reviewPath),'.yss','acceptance',spec+'.json')
    if (existsSync(file)) {
      if (realpathSync(file)!==file || !lstatSync(file).isFile() || lstatSync(file).size>128*1024)
        unavailable('独立验收步骤必须是本工程内的普通文件。')
      recipe=readFileSync(file,'utf8')
    }
  }
  const installed=join(realpathSync(web.project.path),'node_modules','.pnpm','lock.yaml')
  const prepare=vite && (!existsSync(installed) || realpathSync(installed)!==installed)
  const name=(vite?(prepare?'使用本机 pnpm 缓存离线构建（禁用安装脚本）':'离线构建'):'静态页面')+(servers.length?'、本机双进程与临时库':'')+'、独立浏览器实测及受测版体验'+(recipe?'（预设步骤）':'')
  const digest=hash(['app-v1',projects.map(p=>[p.projectId,p.head]),spec,name,recipe,executable(),process.version])
  return {name,digest,web:web.project.projectId,server:servers[0]?.project.projectId,vite,recipe,prepare}
}
export type AppPlan = NonNullable<ReturnType<typeof discoverApplication>>

function snapshot(project:Source,inputs:VerificationInputs) {
  const ref=inputs.manifest?.candidates.find(r=>r.projectId===project.projectId)
  if (!ref || project.head!==ref.baseline) unavailable('应用基线与候选不同，无法组装。')
  const {entries,git}=tree(project)
  const files=new Map<string,File>()
  if (entries.length>2048) unavailable('应用输入超出本次隔离容量。')
  const bytes=git(['cat-file','--batch'],entries.map(e=>e.id+'\n').join(''))
  let offset=0
  for (const e of entries) {
    const end=bytes.indexOf(10,offset)
    const [id,type,length]=bytes.subarray(offset,end).toString().split(' ')
    if (id!==e.id || type!=='blob' || !/^\d+$/.test(length)) unavailable('应用文件原件不一致。')
    const data=bytes.subarray(end+1,end+1+Number(length))
    offset=end+2+data.length
    if (data.length!==Number(length)) unavailable('应用原件读取不完整。')
    if (!/\.(png|webp|jpg|ico|woff2?)$/.test(e.path) && !scanManagedContent(e.path,data.toString()).clean)
      unavailable('基线包含不可共享的应用内容。')
    files.set(e.path,{path:e.path,content:data.toString('base64'),executable:e.executable})
  }
  for (const c of ref.changes) {
    if (testOnly(c.path)) continue
    if (!allowed(c.path)) unavailable('候选含未纳入受控应用构建的路径，请核对范围。')
    if (c.deleted) { files.delete(c.path); continue }
    const item=inputs.files.find(v=>v.projectId===ref.projectId && v.path===c.path)
    if (!item || sha256(item.text)!==item.digest) unavailable('受测文件缺失或已变更。')
    files.set(c.path,{path:c.path,content:Buffer.from(item.text).toString('base64'),executable:c.executable})
  }
  return [...files.values()]
}
export function restore(dir:string,files:File[]) {
  for (const f of files) {
    if (!safe(f.path)) unavailable('应用制品路径不安全。')
    const file=join(dir,f.path)
    mkdirSync(dirname(file),{recursive:true,mode:0o700})
    writeFileSync(file,Buffer.from(f.content,'base64'),{flag:'wx',mode:f.executable?0o700:0o600})
  }
}
export function spawnApp(root:string,cwd:string,args:string[],signal:AbortSignal,socket?:string,original?:string,cache?:string) {
  if (process.platform!=='darwin' || !existsSync('/usr/bin/sandbox-exec')) unavailable('本机缺少受限联调环境。')
  signal.throwIfAborted()
  const node=executable()
  const {policy,defines}=buildVerifierSeatbeltPolicy({
    worktreeReal:root,mainCheckoutReal:original??join(root,'.blocked'),commonGitDirReal:join(root,'.git'),
    ephemeralHomeReal:root,ephemeralTmpReal:root,readOnlyCacheDirs:cache?[cache]:[],runtimeToolDirs:[dirname(node)],
  })
  const rules=socket ? '\n(allow network-bind network-inbound (local unix-socket (literal (param "APP_SOCKET"))))\n'+
    '(deny file-write* (subpath (param "APP_CODE")))\n(deny process-fork)' : ''
  if (socket) defines.push('-D','APP_SOCKET='+socket,'-D','APP_CODE='+cwd)
  const child=spawn('/usr/bin/sandbox-exec',[...defines,'-p',policy+rules,node,...args],{
    cwd,detached:true,stdio:['ignore','pipe','pipe'],env:{...(socket && {YSS_SOCKET:socket}),HOME:root,TMPDIR:root,PATH:dirname(node)+':/usr/bin:/bin',LANG:'en_US.UTF-8'},
  })
  let detail=''
  const collect=(data:Buffer)=>{ detail=(detail+data).slice(-2048) }
  child.stdout.on('data',collect)
  child.stderr.on('data',collect)
  function kill() {
    if (child.pid) { try { process.kill(-child.pid,'SIGKILL') } catch { /* already reaped */ } }
  }
  const done=once(child,'close').then(([code])=>code as number|null,()=>null)
    .finally(()=>{ signal.removeEventListener('abort',kill); kill() })
  signal.addEventListener('abort',kill,{once:true})
  return {done,kill,detail:()=>detail}
}
export function temp() {
  return realpathSync(mkdtempSync(join(process.platform==='darwin'?'/private/tmp':tmpdir(),'yss-app-')))
}
function output(path:string) {
  if (!lstatSync(path).isDirectory()) unavailable('未生成真实页面目录。')
  let size=0
  const out:File[]=[]
  function visit(prefix:string) {
    for (const p of readdirSync(join(path,prefix)).sort()) {
      const name=prefix+p
      const file=join(path,name)
      const info=lstatSync(file)
      if (!safe(name) || info.isSymbolicLink()) unavailable('产物含越界文件或链接。')
      if (info.isDirectory()) { visit(name+'/');continue }
      if (!info.isFile() || info.nlink!==1 || (size+=info.size)>limit || out.length>=2048)
        unavailable('产物含特殊文件或超出本机容量。')
      if (webResource.test(name)) out.push({path:name,content:readFileSync(file).toString('base64'),executable:false})
    }
  }
  visit('')
  return out
}
let runtime:{key:string;digest:string}|undefined
export function environment() {
  const path=executable(), info=lstatSync(path)
  const key=hash([path,info.ino,info.size,info.mtimeMs,process.arch,process.platform])
  if (runtime?.key!==key) runtime={key,digest:createHash('sha256').update(readFileSync(path)).digest('hex')}
  return runtime.digest
}
export async function buildApplication(plan:AppPlan,projects:Source[],inputs:VerificationInputs,signal:AbortSignal):Promise<Bundle> {
  const sets=new Map(projects.map(p=>[p.projectId,snapshot(p,inputs)]))
  const page=sets.get(plan.web)!
  let web=page.filter(f=>webResource.test(f.path) && !testOnly(f.path) && !['server.mjs','service.mjs','seed.mjs'].includes(f.path))
  const server=plan.server ? sets.get(plan.server)!.filter(f=>/\.(m?js|json)$/.test(f.path)) : []
  const sources=[hash(inputs.manifest),...Array.from(sets.values(),v=>hash(v))]
  if (plan.vite) {
    const root=temp()
    try {
      const original=realpathSync(projects.find(p=>p.projectId===plan.web)!.path)
      restore(root,page)
      const cache=join(original,'node_modules')
      const lock=join(cache,'.pnpm','lock.yaml')
      const locked=readFileSync(join(root,'pnpm-lock.yaml'))
      if (!plan.prepare) {
        if (!existsSync(lock) || realpathSync(lock)!==lock || !readFileSync(lock).equals(locked))
          unavailable('工程目录的依赖与受测锁文件不匹配，需核对缓存使用范围。')
        let size=0,entries=0
        cpSync(cache,join(root,'node_modules'),{recursive:true,verbatimSymlinks:true,filter:p=>{
          signal.throwIfAborted()
          if (p.includes('/.vite-temp') || p.includes('/.cache/') || p.endsWith('/.cache')) return false
          const stat=lstatSync(p)
          if (stat.isSymbolicLink()) {
            if (!realpathSync(p).startsWith(cache+'/')) unavailable('依赖缓存链接超出本工程。')
          } else if (!stat.isFile() && !stat.isDirectory()) unavailable('缓存含特殊文件。')
          if ((size+=stat.size)>768*1024*1024 || ++entries>85000) unavailable('本机缓存超过本次隔离容量。')
          return true
        }})
      } else {
        // Only the host-installed package manager can read the offline store.
        // The build, browser, and application never inherit this permission.
        const manager=['/usr/local/lib/node_modules/pnpm/bin/pnpm.cjs','/opt/homebrew/lib/node_modules/pnpm/bin/pnpm.cjs']
          .find(p=>existsSync(p) && /^\/(?:usr\/local|opt\/homebrew)\//.test(realpathSync(p)))
        const store=join(homedir(),'Library','pnpm','store','v10')
        if (!manager || !existsSync(store) || realpathSync(store)!==store || !lstatSync(store).isDirectory())
          unavailable('尚无匹配的本机 pnpm 和依赖缓存，未联网安装。')
        const install=spawnApp(root,root,[manager,'install','--offline','--ignore-scripts','--frozen-lockfile',
          '--config.manage-package-manager-versions=false','--config.ignore-pnpmfile=true','--package-import-method=copy',
          '--store-dir',dirname(store)],AbortSignal.any([signal,AbortSignal.timeout(60000)]),undefined,original,store)
        if (await install.done!==0 || !readFileSync(join(root,'pnpm-lock.yaml')).equals(locked))
          unavailable('本机离线缓存未能补齐锁定依赖，未执行安装脚本或联网。')
      }
      sources.push(sha256(locked))
      const proc=spawnApp(root,root,['node_modules/vite/bin/vite.js','build'],AbortSignal.any([signal,AbortSignal.timeout(90000)]),undefined,original)
      if (await proc.done!==0) unavailable('离线构建未完成，请核对本版依赖和入口。')
      signal.throwIfAborted()
      web=output(join(root,'dist'))
    } finally { rmSync(root,{recursive:true,force:true}) }
  }
  if (!web.some(f=>f.path==='index.html') || plan.server && !server.some(f=>f.path==='server.mjs'))
    unavailable('实际构建缺少页面或服务入口。')
  return {web,server,inputs:inputs.digest,environment:environment(),sources}
}

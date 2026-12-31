import { constants } from 'node:fs'
import { lstat, open, readdir, realpath, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { runHomeCommand } from './home-command.js'
import { checkout, type Source } from './scenario-copy.js'
import { ServiceProblem } from './service-profile.js'

export type WebAsset={type:string;bytes:Buffer}
export type ExperienceWeb={project:string;vite:boolean;page:string;path:string}
export type ExperienceJob={signal:AbortSignal;check:()=>Promise<void>}

const types:Record<string,string>={
  html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',mjs:'text/javascript; charset=utf-8',
  css:'text/css; charset=utf-8',json:'application/json',svg:'image/svg+xml',ico:'image/x-icon',
  jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',png:'image/png',avif:'image/avif',
  woff:'font/woff',woff2:'font/woff2',ttf:'font/ttf',otf:'font/otf',wasm:'application/wasm',
  bcmap:'application/octet-stream',webmanifest:'application/manifest+json',
}
const missing='当前前端没有生成可打开的页面。请在工程更新后重试。'
const webFiles=/^(?:(?:src|public|vendor|tooling|scripts)\/|(?:package\.json|tsconfig[^/]*\.json|(?:vite|postcss|tailwind)\.config\.[cm]?[jt]s|[^/]+\.(?:html|[cm]?[jt]sx?|css|vue|svg|png|ico|woff2?))$)/
const staticFiles=/^(?:[\p{L}\p{N}_-]+\/)*[^/]+\.(?:html|m?js|css|woff2?|svg|png|jpeg|jpg|ico|webp)$/u
const skip=/(?:^|\/)(?:[^/]+\.map|\.{1,2}[^/]*|secrets?|private|credentials?|node_modules|tests?|fixtures?|mocks?|docs|__[^/]*__)(?:\/|$)|\.(?:spec|test|min\.map)\./i

export function pageInput(web:ExperienceWeb,file:string) {
  return !skip.test(file) && (web.vite?webFiles.test(file):staticFiles.test(file) &&
    !/(?:^|\/)(?:api|backend|services?|server|bin|scripts|tools|tooling|vendor)(?:\.|\/)/i.test(file))
}

// Read only a bounded set of regular files from the completed offline build.
// The HTTP listener never maps a client-supplied path to the filesystem.
async function assets(root:string,page:string,signal:AbortSignal) {
  const files=new Map<string,WebAsset>()
  let left=128*1024*1024, budget=10000
  async function visit(dir:string,depth:number) {
    const current=join(root,dir,'.')
    if (depth>15 || await realpath(current)!==current) throw new ServiceProblem(missing)
    for (const f of await readdir(current,{withFileTypes:true})) {
      signal.throwIfAborted()
      if (--budget<0) throw new ServiceProblem(missing)
      const name=dir+f.name
      if (skip.test(name) || /[\\%?#\0-\x1f]/.test(name)) continue
      if (f.isDirectory()) { await visit(name+'/',depth+1);continue }
      const ext=f.name.split('.').at(-1)?.toLowerCase()
      if (!f.isFile() || !ext || !Object.hasOwn(types,ext) || ext==='html' && name!==page) continue
      const path=join(root,name)
      if (await realpath(path)!==path) throw new ServiceProblem(missing)
      const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      try {
        const stat=await fd.stat()
        if (!stat.isFile() || stat.nlink!==1 || stat.size>32*1024*1024 || (left-=stat.size)<0) throw new ServiceProblem(missing)
        files.set('/'+name,{bytes:await fd.readFile(),type:types[ext]})
      } finally { await fd.close() }
    }
  }
  await visit('',0)
  if (!files.get('/'+page)?.bytes.length) throw new ServiceProblem(missing)
  return files
}

export async function buildExperienceWeb(source:Source,dir:string,web:ExperienceWeb,job:ExperienceJob) {
  const {signal,check}=job
  const files=new Set([...source.files].filter(f=>pageInput(web,f)))
  await checkout({root:source.root,files},dir,/./,signal)
  await check()
  if (!web.vite) return assets(dir,web.page,signal)
  const modules=join(source.root,'node_modules')
  const vite=await realpath(join(modules,'vite/bin/vite.js')).catch(()=>'')
  if (!vite.startsWith(modules+'/') || await realpath(modules)!==modules || !(await lstat(vite)).isFile())
    throw new ServiceProblem('前端依赖尚未就绪，工作台会在下次启动时重新检测。')
  await symlink(modules,join(dir,'node_modules'))
  const result=await runHomeCommand(dir,['node','node_modules/vite/bin/vite.js','build','--configLoader','runner',
    '--outDir','workbench-site','--logLevel','warn'],signal,check,
  {testRunner:true,timeoutMs:150000,serviceFixture:{readOnly:[modules],env:{},ports:[]}})
  signal.throwIfAborted()
  if (result.reason || result.code!==0 || result.signal)
    throw new ServiceProblem('当前工作区的前端构建未完成。工程或依赖恢复后，可重新开始体验。')
  return assets(join(dir,'workbench-site'),web.page,signal)
}

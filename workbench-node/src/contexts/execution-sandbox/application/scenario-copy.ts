import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ServiceProblem } from './service-profile.js'

export type Source = {root:string; files:Set<string>}

export const frontend=/^(?:(?:src|tooling|vendor|tests)\/|(?:index\.html|package\.json|(?:tsconfig[^/]*\.json)|(?:vite|vitest)\.config\.[cm]?[jt]s)$)/
export const backend=/^(?:(?:[\w.-]+\/)*(?:src\/|pom\.xml$)|mvnw$|\.mvn\/(?:wrapper\/maven-wrapper\.properties|jvm\.config|maven\.config)$)/
const unavailable='工程文件暂时无法复制，工作台会重新核对。'

// Only materialize the inventory inspected for this claim. Neither Maven nor
// Vitest is run in a user checkout. No Git metadata, ignored secrets or build
// outputs are included. Never follow a newly substituted path.
export async function checkout(source:Source, target:string, allowed:RegExp, signal:AbortSignal) {
  const files=[...source.files].filter(file=>allowed.test(file))
  if (files.length>30000 || !files.length) throw new ServiceProblem(unavailable)
  let left=512*1024*1024
  const dirs=new Set<string>()
  for (let i=0;i<files.length;i+=12) {
    signal.throwIfAborted()
    await Promise.all(files.slice(i,i+12).map(async file=>{
      if (file.split('/').some(p=>!p||p==='.'||p==='..') || file.includes('\\')) throw new ServiceProblem(unavailable)
      const src=join(source.root,file)
      const info=await lstat(src).catch(err=>{ if(err.code!=='ENOENT') throw err })
      if (!info) return
      if (!info.isFile() || (left-=info.size)<0 || info.size>24*1024*1024 || await realpath(src)!==src)
        throw new ServiceProblem(unavailable)
      const dest=join(target,file)
      const dir=dirname(dest)
      if (!dirs.has(dir)) { await mkdir(dir,{recursive:true,mode:0o700}); dirs.add(dir) }
      const handle=await open(src,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      try {
        const actual=await handle.stat()
        if (actual.ino!==info.ino || actual.dev!==info.dev || actual.size!==info.size) throw new ServiceProblem(unavailable)
        await writeFile(dest,await handle.readFile(),{flag:'wx',mode:file==='mvnw'?0o700:0o600})
      } finally { await handle.close() }
    }))
  }
}

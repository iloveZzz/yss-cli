import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { sha256 } from '../../../protocol.js'
import { safePath } from '../worktree/verification-sources.js'
import { readEntry, type ProjectCatalog } from './scenario-catalog.js'
import { javaSymbols, scriptSymbols, springApplication, type Application, type ModuleBindings } from './generated-symbols.js'
import { pageSource, type PageSource } from './generated-page.js'

export type InventoryProject=ProjectCatalog & {root:string;files:Set<string>;stamp:string}
export type Inventory=ModuleBindings & {pages:PageSource[]}
export type BoundInventory={project:InventoryProject & {runtime:string};bindings:Inventory}

// Only production entry points. Test, build, tooling, examples, and config
// files must not become a fallback implementation of their own requirement.
export function productionFile(file:string) {
  if (!/\.(?:[cm]?[jt]s|vue|html|java)$/.test(file) ||
      /(?:^|\/)(?:__[^/]*__|tests?|testing|specs?|e2e|cypress|fixtures?|stubs?|mocks?|stories|playground|docs?|scripts?|config|generated|tools?|tooling|node_modules)(?:\/|$)|\.(?:test|spec|stories|config|d|mock|min)\.|(?:Test|Tests|Spec|Stub|Fake|Mock)\.java$/i.test(file)) return false
  if (!file.includes('src/main/java/') && /(?:^|\/)(?:samples?|examples?|demo)(?:\/|$)/i.test(file)) return false
  if (file.endsWith('.java') && !/^(?:[a-zA-Z][\w-]{0,100}\/)?src\/main\/java\//.test(file)) return false
  return /^[\p{L}\w.-]+(?:\/[\p{L}\w.-]+)*$/u.test(file) && safePath(file)
}

async function vueReady(root:string) {
  const dir=join(root,'node_modules')
  const path=await realpath(join(dir,'vue','package.json')).catch(()=>'')
  return !!path && path.startsWith(dir+'/') && (await lstat(path)).isFile()
}
async function scan(p:InventoryProject) {
  const {files,root}=p
  const names=[...files].filter(productionFile).sort()
  const inventory:Inventory={functions:[],routes:[],pages:[]}
  if (!names.length) return inventory
  if (names.length>14000) return
  const apps:Application[]=[]
  const hasVue=await vueReady(root)
  const maven=files.has('mvnw') && files.has('pom.xml')
  const java:{file:string;body:string}[]=[]
  let remaining=96*1024*1024
  for (let i=0;i<names.length;i+=16) {
    const part=names.slice(i,i+16)
    const bodies=await Promise.all(part.map(file=>readEntry(root,file)))
    for (const [index,file] of part.entries()) {
      const body=bodies[index]
      if (!body || /[\0\ufffd]/.test(body)) continue
      if ((remaining-=Buffer.byteLength(body))<0) return
      if (file.endsWith('.java')) {
        if (maven && body.includes('@SpringBootApplication')) {
          const app=springApplication(file,body)
          if (app) {
            const pom=await readEntry(root,[app.module,'pom.xml'].filter(Boolean).join('/'))
            if (pom && /spring-boot-starter-test|junit-jupiter|spring-boot-starter-web/.test(pom))
              apps.push({...app,postgres:/postgresql/i.test(pom)})
          }
        }
        if (/@RestController\b|\bpublic\s+static\b/.test(body)) java.push({file,body})
      } else if (file.endsWith('.html') || file.endsWith('.vue')) {
        if (!hasVue && file.endsWith('.vue')) continue
        const page=pageSource(file,body)
        if (page) inventory.pages.push(page)
      } else {
        try {
          const symbols=scriptSymbols(file,body)
          inventory.functions.push(...symbols.functions)
          inventory.routes.push(...symbols.routes)
        } catch { /* A file with unknown syntax is not an executable target. */ }
      }
    }
    await setImmediate()
  }
  for (const [i,row] of java.entries()) {
    const symbols=javaSymbols(row.file,row.body,apps)
    inventory.functions.push(...symbols.functions)
    inventory.routes.push(...symbols.routes)
    if (i%40===0) await setImmediate()
  }
  if (inventory.functions.length+inventory.routes.length+inventory.pages.length>20000) return
  return inventory
}

// The normal tree stamp already includes the lockfiles and pnpm metadata.
// Check npm installations and the actual framework manifests as well, only
// for generation. Adding this driver must not invalidate older native runs.
async function runtimeFor(root:string) {
  const dir=join(root,'node_modules')
  const manifests=await Promise.all(['vue/package.json','@vue/compiler-sfc/package.json','express/package.json',
    '.package-lock.json'].map(async name=>{
    const actual=await realpath(join(dir,name)).catch(()=>'')
    if (!actual) return null
    if (!actual.startsWith(dir+'/')) return 'unavailable'
    const contents=await readEntry(dir,actual.slice(dir.length+1))
    if (contents!==undefined) return sha256(contents)
    const info=await lstat(actual)
    return [info.size,info.mtimeMs,info.ino]
  }))
  return sha256(JSON.stringify(['workbench-driver/1',process.version,manifests]))
}

// Invoked only for unmet requirements, once per code/dependency snapshot.
// Retain names and shapes, not bodies, user data, or executable callbacks.
const cache=new Map<string,Promise<Inventory|undefined>>()
export async function implementation(project:InventoryProject) {
  const runtime=await runtimeFor(project.root).catch(()=>undefined)
  if (!runtime) return
  const key=sha256(project.root+'\0'+project.stamp+'\0'+runtime)
  let pending=cache.get(key)
  if (!pending) {
    if (cache.size>=12) cache.delete(cache.keys().next().value!)
    pending=scan(project).catch(()=>{cache.delete(key);return undefined})
    cache.set(key,pending)
  }
  const bindings=await pending
  return bindings ? {project:{...project,runtime},bindings} : undefined
}

import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { sha256 } from '../../../protocol.js'
import type { Table } from './scenario-pattern.js'
import { hasLocalVitest, nativeEntry } from './home-tests.js'
import { scriptCases, type ScriptCase } from './scenario-script.js'
import { journeyHarness, type JourneyHarness } from './scenario-journey.js'
import { serviceCases, type ServiceCase } from './scenario-service.js'

export type LocalCatalog = { tables:Table[]; harnesses:JourneyHarness[]; scripts:ScriptCase[]; services:ServiceCase[]; complete:boolean }
export type ProjectCatalog = { project:string; key:string; catalog:LocalCatalog }

// A Git path is only a candidate. Open regular, bounded files beneath the
// current checkout. Never resolve scripts, imports or local configuration.
export async function readEntry(root:string,file:string) {
  const full=join(root,file)
  const info=await lstat(full).catch(()=>undefined)
  if (!info?.isFile() || !info.size || info.size>1024*1024 || await realpath(full)!==full) return
  const handle=await open(full,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const current=await handle.stat()
    if (current.ino!==info.ino || current.dev!==info.dev || current.size!==info.size) return
    const data=Buffer.alloc(info.size+1)
    const {bytesRead}=await handle.read(data,0,data.length,0)
    if (bytesRead===info.size) return data.toString('utf8',0,bytesRead)
  } finally { await handle.close() }
}

async function discover(root:string,files:Set<string>):Promise<LocalCatalog> {
  const tables:Table[]=[],harnesses:JourneyHarness[]=[]
  const scripts:ScriptCase[]=[], services:ServiceCase[]=[]
  const names=[...files].filter(nativeEntry).sort()
  const vitest=await hasLocalVitest(root)
  let budget=48*1024*1024
  const incomplete=()=>({tables:[],harnesses:[],scripts:[],services:[],complete:false})
  if (names.length>2500) return incomplete()
  for (let i=0;i<names.length;i+=8) {
    const batch=names.slice(i,i+8)
    const bodies=await Promise.all(batch.map(file=>readEntry(root,file)))
    for (const [index,file] of batch.entries()) {
      const source=bodies[index]
      if (!source || /[\0\ufffd]/.test(source)) continue
      if ((budget-=Buffer.byteLength(source))<0) return incomplete()
      const harness=journeyHarness(file,source)
      if (harness) harnesses.push(harness)
      if (file.endsWith('.java')) {
        if (files.has('pom.xml') && files.has('mvnw')) services.push(...serviceCases(file,source)
          .filter(c=>!c.module || files.has(c.module+'/pom.xml')))
      } else if ((vitest || /['"]node:test['"]/.test(source)) &&
        !/\.listen\(\s*0\s*,\s*['"](?:127\.0\.0\.1|localhost)['"]|host:\s*['"](?:127\.0\.0\.1|localhost)['"],\s*port:\s*0\b/.test(source) &&
        !/['"](?:@playwright\/test|playwright|puppeteer)['"]|globalThis\.yssEvidence|\b(?:it|test|describe|suite)\s*\.\s*(?:only|skip|todo|fails)\b/.test(source))
        scripts.push(...scriptCases(file,source,tables))
      if (scripts.length+services.length>15000) return incomplete()
    }
    // Parsing several hundred definitions must not starve the desktop.
    await setImmediate()
  }
  return {tables,harnesses,scripts,services,complete:true}
}

// Keep only derived case labels and locators, never raw files, callbacks,
// grants or test outcomes. Concurrent page reads share a single inventory.
const cache=new Map<string,Promise<LocalCatalog>>()
export async function scenarioCatalog(root:string, stamp:string, files:Set<string>) {
  const key=sha256(root+'\0'+stamp)
  const hit=cache.get(key)
  if (hit) return hit
  if (cache.size>=12) cache.delete(cache.keys().next().value!)
  const pending=discover(root,files).catch(()=>{
    cache.delete(key)
    return {tables:[],harnesses:[],scripts:[],services:[],complete:false}
  })
  cache.set(key,pending)
  return pending
}

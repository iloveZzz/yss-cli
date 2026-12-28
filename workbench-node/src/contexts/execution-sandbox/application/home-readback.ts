import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { inspectBitmapBuffer } from '../../../kernel/image-processor.js'
import { sha256 } from '../../../protocol.js'
import { parseBoardJson } from '../../../protocol/board-review.js'
import type { TrialReadback } from '../../../protocol/board-progress.js'
import { safeText } from '../worktree/verification-sources.js'

// Deliberately small, opt-in test output. Never ingest logs, arbitrary paths,
// browser storage, free-text values, or screenshots outside the manifest.
const label=z.string().regex(/^[\p{L}][\p{L}\p{N}_ -]{0,23}$/u)
  .refine(k=>!/(?:password|secret|token|cookie|credential|session|手机|密码|证件|令牌|密钥|constructor|prototype)/i.test(k))
const bounded=(o:object)=>Object.keys(o).length>0 && Object.keys(o).length<=8
const counts=z.record(label,z.union([z.boolean(),z.number().int().min(0).max(999999)])).refine(bounded)
const views=z.record(label,counts).refine(bounded)
const report=z.strictObject({before:views,after:views,screenshots:z.array(label).max(6).default([])})

// Preload a workbench-owned fixture in this one approved test process.
// Only an explicit Page/Locator or PNG is captured. No browser interception.
export function prepareTrialCapture(scratch:string,dir:string) {
  const path=join(scratch,'capture.cjs')
  writeFileSync(path, String.raw`
    const {writeFileSync}=require('node:fs'), {join}=require('node:path')
    const write=(name,data)=>writeFileSync(join(${JSON.stringify(dir)},name),data,{flag:'wx',mode:0o600})
    const names=[]
    let started=false, done=false
    function begin() {
      if (done) throw Error('本次取证已经结束。')
      if (!started) write('started','1')
      started=true
    }
    async function shot(name,view) {
      begin()
      if (typeof name!=='string' || !/^[\p{L}][\p{L}\p{N}_ -]{0,23}$/u.test(name) ||
          names.length>=6 || names.includes(name)) throw Error('截图名称或数量不符合要求。')
      names.push(name)
      const png=Buffer.isBuffer(view) ? view : await view.screenshot({type:'png'})
      if (!Buffer.isBuffer(png) || png.length>524288) throw Error('截图无效或过大。')
      write(name+'.png',png)
    }
    function record({before,after}) {
      begin()
      const document=JSON.stringify({before,after,screenshots:names},(_,v)=>{
        if (v===undefined || typeof v==='function' || typeof v==='symbol') throw Error('读数缺失。')
        return v
      })
      if (Buffer.byteLength(document)>8192) throw Error('读回超出大小限制。')
      write('capture.json',document)
      done=true
    }
    async function observe(read,views={}) {
      begin()
      const capture=async suffix=>{
        const values=structuredClone(await read())
        for (const [name,view] of Object.entries(views)) await shot(name+suffix,view)
        return values
      }
      const before=await capture('操作前')
      return async()=>record({before,after:await capture('操作后')})
    }
    globalThis.yssEvidence=Object.freeze({observe,shot,record})
  `,{flag:'wx',mode:0o600})
  return path
}
function file(dir:string,name:string,limit:number) {
  const path=join(dir,name)
  if (realpathSync(path)!==path) throw Error()
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const s=fstatSync(fd)
    if (!s.isFile() || s.nlink!==1 || !s.size || s.size>limit) throw Error()
    const data=Buffer.alloc(s.size)
    if (readSync(fd,data,0,data.length,0)!==s.size) throw Error()
    return data
  } finally { closeSync(fd) }
}

// Undefined is a legacy test. Null means a supplied report was not trustworthy.
export function readTrialOutput(dir:string, images:Map<string,Buffer>):TrialReadback|undefined|null {
  try {
    const exists=(name:string)=>!!lstatSync(join(dir,name),{throwIfNoEntry:false})
    const legacy=exists('readback.json'), capture=exists('capture.json')
    if (!legacy && !capture && !exists('started')) return
    if (legacy===capture || exists('started')!==capture) throw Error()
    const text=file(dir,capture?'capture.json':'readback.json',8192).toString('utf8')
    if (!safeText(text)) return null
    const {before,after,screenshots}=report.parse(parseBoardJson(text))
    const keys=(o:object)=>Object.keys(o).sort().join(',')
    if (new Set(screenshots).size!==screenshots.length || keys(before)!==keys(after) || !safeText(JSON.stringify({before,after,screenshots})) ||
        Object.keys(before).some(role=>keys(before[role])!==keys(after[role]) ||
          Object.keys(before[role]).some(k=>typeof before[role][k]!==typeof after[role][k]))) return null
    const shots=screenshots.map(name=>{
      const png=file(dir,name+'.png',512*1024)
      if (inspectBitmapBuffer(png).ext!=='png' || png.subarray(-12).toString('hex')!=='0000000049454e44ae426082') throw Error()
      const digest=sha256(png)
      images.set(digest,png)
      return {name,digest}
    })
    return {before,after,screenshots:shots}
  } catch {
    images.clear()
    return null
  }
}

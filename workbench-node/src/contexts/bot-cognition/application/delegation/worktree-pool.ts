import { Worker } from 'node:worker_threads'
import { WorkbenchError } from '../../../../protocol.js'
import type { operations } from './worktree-operations.js'

type Job = {run:(worker:Worker)=>void}
const waiting:Job[]=[]
const idle:Worker[]=[]
let active=0
function pump() {
  while (waiting.length && active<2) {
    const worker=idle.pop() ?? new Worker(new URL('./worktree-worker.js',import.meta.url))
    worker.ref()
    active++
    waiting.shift()!.run(worker)
  }
}
export function background<K extends keyof typeof operations>(name:K,args:Parameters<typeof operations[K]>,signal?:AbortSignal) {
  return new Promise<ReturnType<typeof operations[K]>>((resolve,reject)=>{
    signal?.throwIfAborted()
    let running:Worker|undefined
    function finish(error?:Error) {
      signal?.removeEventListener('abort',abort)
      if (running) {
        const worker=running
        running=undefined
        worker.removeAllListeners('message').removeAllListeners('error').removeAllListeners('exit')
        active--
        if (error) void worker.terminate()
        else {idle.push(worker);worker.unref()}
      } else if (waiting.includes(job)) waiting.splice(waiting.indexOf(job),1)
      if (error) reject(error)
      pump()
    }
    const abort=()=>finish(new WorkbenchError('CANCELED','已取消工作树操作。',409))
    const job:Job={run(worker) {
      running=worker
      worker.once('error',finish)
      worker.once('exit',()=>finish(new Error('工作树核对进程已退出。')))
      worker.once('message',({error,value})=>{
        if (error) reject(new WorkbenchError('CONFLICT',error,409))
        else resolve(value)
        finish()
      })
      worker.postMessage({name,args})
    }}
    signal?.addEventListener('abort',abort,{once:true})
    waiting.push(job)
    pump()
  })
}

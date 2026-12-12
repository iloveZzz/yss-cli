import { parentPort } from 'node:worker_threads'
import { operations } from './worktree-operations.js'
import { message } from './worktree-records.js'

parentPort!.on('message',({name,args}:{name:keyof typeof operations;args:unknown[]})=>{
  try {parentPort!.postMessage({value:Reflect.apply(operations[name],null,args)})}
  catch (error) {parentPort!.postMessage({error:message(error)})}
})

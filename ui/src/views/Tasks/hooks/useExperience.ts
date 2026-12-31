import { computed, inject, onScopeDispose, provide, reactive, shallowRef, watch, type InjectionKey } from 'vue'
import type { ExperienceRequest, ExperienceScope, ExperienceView } from '@yss/protocol/experience'
import { ApiError } from '@/services/workbench'
import { openDesktopExperience } from '@/services/desktop-window'
import { requestExperience } from '@/services/acceptance-board'
import type { TrialBatch } from '../schemas/recheck'

type Context = Pick<ExperienceScope,'identity'|'spec'|'version'>
type Checks = Extract<ExperienceRequest,{action:'start'}>['checks']
type Experience = ReturnType<typeof session>
type Host = { current:()=>Context|undefined; join:(scope:ExperienceScope)=>Experience }
const host:InjectionKey<Host>=Symbol('business-experience')

function session(scope:ExperienceScope) {
  const state=reactive<{view:ExperienceView;opening:boolean;pending:boolean;visited:boolean;error:string}>({
    view:{phase:'idle'},opening:false,pending:false,visited:false,error:'',
  })
  let automatic=false
  let timer:ReturnType<typeof setTimeout>|undefined
  let query:AbortController|undefined
  let closed=false
  let attempted=false
  let retries=0
  const reconnect='正在重新连接本机服务，已保留验收进度。'
  function trouble(error:unknown) {
    if (error instanceof ApiError && error.status>=400 && error.status<500 || ++retries>4) {
      automatic=false
      state.view={phase:'idle'}
      state.error=error instanceof ApiError && error.status===409?error.message:'无法连接本次体验。请刷新验收结果后重试。'
      return
    }
    state.error=reconnect
  }
  const running=()=>!['idle','failed','ready'].includes(state.view.phase)
  function schedule() {
    clearTimeout(timer)
    if (closed) return
    if (state.error===reconnect) timer=setTimeout(read,1500*retries)
    else if (running()) timer=setTimeout(read,1500)
    else if (state.view.phase==='ready') timer=setTimeout(read,6000)
  }
  async function open() {
    const {id,phase}=state.view
    if (!id || phase!=='ready' || !openDesktopExperience || closed || state.opening) return
    automatic=false
    state.opening=true
    state.error=''
    try {
      if (!await openDesktopExperience(id)) throw new Error()
      state.visited=true
    } catch {
      state.error='未能打开体验窗口。可再次打开，已准备的数据仍会保留。'
    } finally {state.opening=false}
  }
  async function accept(view:ExperienceView) {
    if (closed) return
    retries=0
    if (state.view.id!==view.id) {state.visited=false;state.error=''}
    if (state.error===reconnect) state.error=''
    state.view=view
    if (view.phase==='ready' && automatic) await open()
    if (view.phase==='idle' || view.phase==='failed') automatic=false
  }
  async function read() {
    if (closed || query || state.pending) return
    const controller=new AbortController()
    query=controller
    try {
      const next=await requestExperience({...scope,action:'state'},controller.signal)
      if (controller.signal.aborted) return
      await accept(next)
    } catch (error) {
      if (!controller.signal.aborted && (attempted || state.view.id)) trouble(error)
    } finally {
      if (query===controller) {query=undefined;schedule()}
    }
  }
  async function change(checks?:Checks) {
    if (closed || state.pending || state.opening) return
    query?.abort()
    query=undefined
    clearTimeout(timer)
    state.pending=true
    state.error=''
    automatic=!!checks
    attempted=true
    retries=0
    try {
      const previous=state.view
      if (previous.id && (!checks || previous.updated)) {
        state.view={phase:'stopping',id:previous.id}
        const stopped=await requestExperience({...scope,action:'stop',id:previous.id})
        if (!checks || stopped.phase!=='idle') {await accept(stopped);return}
      }
      if (!checks || closed) return
      state.view={phase:'preparing'}
      await accept(await requestExperience({...scope,checks,action:'start'}))
    } catch (error) {
      if (!closed) trouble(error)
    } finally {state.pending=false;schedule()}
  }
  void read()
  return {state,open,change,dispose(){
    closed=true
    automatic=false
    clearTimeout(timer)
    query?.abort()
  }}
}

// The requirement and its task drawer may be mounted together. Keep a
// single poller and only one user-initiated open for this exact scope.
export function provideExperience(current:()=>Context|undefined) {
  const entries=new Map<string,Experience>()
  const clear=()=>{for (const entry of entries.values()) entry.dispose();entries.clear()}
  watch(()=>JSON.stringify(current()),clear,{flush:'sync'})
  onScopeDispose(clear)
  provide(host,{current,join(scope) {
    const key=JSON.stringify(scope)
    let value=entries.get(key)
    if (!value) {value=session(scope);entries.set(key,value)}
    return value
  }})
}

const phases={
  idle:'',failed:'',ready:'',preparing:'正在核对工程和验收范围',building:'正在构建本机业务页面',
  refreshing:'工程刚刚更新，正在重新准备最新版本',database:'正在创建独立测试库',server:'正在启动业务服务，首次构建可能需要几分钟',
  seeding:'正在通过真实页面接口核对测试数据',stopping:'正在关闭本次体验并清理数据',
}

export function useExperience(batch:()=>TrialBatch,eligible:()=>boolean) {
  const owner=inject(host,undefined)
  const service=shallowRef<Experience>()
  const scope=computed(()=>{
    const context=owner?.current()
    const {task}=batch()
    if (!context || !openDesktopExperience || !eligible() || task.scope?.spec!==context.spec ||
        task.scope.version!==context.version || task.creator!=='local' || task.owner!=='local') return
    return {...context,task:task.id,revision:task.revision}
  })
  watch(()=>JSON.stringify(scope.value),()=>{
    service.value=scope.value?owner?.join(scope.value):undefined
  },{immediate:true})
  const status=computed(()=>service.value?.state)
  const view=computed(()=>status.value?.view)
  const preparing=computed(()=>!!view.value && !!phases[view.value.phase])
  const label=computed(()=>status.value?.opening?'正在打开…':preparing.value?'正在准备…':
    view.value?.updated?'体验新版':view.value?.phase==='ready'?status.value?.visited?'继续体验':'打开体验':
    view.value?.phase==='failed'?'重新准备':'开始体验')
  const message=computed(()=>view.value?.message || (view.value && phases[view.value.phase]) || view.value?.hint)
  async function start() {
    if (!service.value || !scope.value || preparing.value) return
    if (view.value?.phase==='ready' && !view.value.updated) return service.value.open()
    const checks=batch().checks.map(c=>({clause:c.ac.id,token:c.trial.experienceToken!}))
    if (checks.every(c=>c.token)) await service.value.change(checks)
  }
  return {status,view,preparing,label,message,start,stop:()=>service.value?.change()}
}

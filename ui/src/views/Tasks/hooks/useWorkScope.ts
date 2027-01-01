import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { workActors, workActorOptions } from '@/features/acceptance-board'
import { isPrivatePlan, type BoardSnapshot, type Work } from '@/services/acceptance-board'
import type { Reader } from '@/services/spec-reader'
import { progress } from '../schemas/board'

export function useWorkScope(props: {board:BoardSnapshot; reader?:Reader; view:string}, selected:()=>string) {
  const route=useRoute()
  const router=useRouter()
  const param=(k:string)=>typeof route.query[k]==='string'?route.query[k]:''
  const board=computed(()=>props.view==='board')
  const actor=computed(()=>param('assignedBot'))
  const pinned=computed(()=>param('boardSpec'))
  const clause=computed(()=>param('boardClause'))
  const limited=computed(()=>!!(pinned.value || clause.value || param('boardVersion')) ||
    (param('boardRange')==='edition' || (board.value && param('boardRange')!=='all' && !!selected())))
  const doc=computed(()=>{
    const r=props.reader
    if(!r?.version || r.specId!==selected() || (pinned.value && r.specId!==pinned.value) ||
        (param('boardVersion') && param('boardVersion')!==r.version)) return
    return r
  })
  const ids=computed(()=>{
    if (!doc.value || !clause.value || !pinned.value || !param('boardVersion')) return
    const fr=param('boardKind')==='fr'
    return new Set(progress([],doc.value).filter(({valid,c})=>valid &&
      (fr?c.frRefs?.includes(clause.value):c.id===clause.value)).map(row=>row.c.id))
  })
  const missing=computed(()=>limited.value && (!doc.value || (!!clause.value && !ids.value?.size)))
  function inEdition(t: Work) {
    if (!limited.value) return true
    const r=doc.value,s=t.scope
    return !!s && !!r && !t.unsynced && s.spec===r.specId && s.version===r.version &&
      s.path===(r.sourcePath ?? r.title) && (!clause.value || s.clauses.some(c=>ids.value?.has(c)))
  }
  const options=computed(()=> {
    const actors=workActorOptions(props.board.tasks.filter(t=>!t.hidden && !t.unsynced &&
      !isPrivatePlan(t) && (!t.personal || t.owner===props.board.actor) && inEdition(t)),props.board)
    const values=actors.map(({value,label})=>({value,label}))
    if (actor.value && !values.some(a=>a.value===actor.value))
      values.unshift({value:actor.value,label:'原执行者（当前无匹配）'})
    return [{value:'',label:'全部执行者'},...values]
  })
  function matches(t:Work) {
    return inEdition(t) && (!actor.value || workActors(t).has(actor.value))
  }
  function update(next:Record<string,string|undefined>) {
    return router.replace({query:{...route.query,...next,work:undefined,request:undefined}})
  }
  const setActor=(id:string)=>update({assignedBot:id || undefined})
  function range(edition:boolean) {
    return update({boardRange:edition?'edition':'all',boardSpec:undefined,boardVersion:undefined,boardClause:undefined,boardKind:undefined})
  }
  return {board,actor,options,pinned,limited,clause,doc,missing,matches,setActor,range}
}

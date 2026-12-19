import type { Mode } from './content'

// Local counterparts of the two kinds of references on a Spec. The links below
// lead to packaged demonstrations, never to a developer's filesystem or port.
export const resources = {
  steps: { kind:'interaction', label:'普通新增联系人 · 查重交互说明', note:'操作和可见范围' },
  contacts: { kind:'prototype', label:'联系人查重与可见范围', note:'原型 02 · 交互演示' },
  archive: { kind:'interaction', label:'销售机会 · 状态与归档说明', note:'归档和恢复条件' },
  still: { kind:'prototype', label:'销售机会 · 归档确认画面', note:'静态参考图' },
} as const
export type ResourceId=keyof typeof resources
export const contactLinks:ResourceId[]=['steps','contacts']
const archiveLinks:ResourceId[]=['archive','still']

export function linksFor(mode:Mode, scope=''):ResourceId[]{
  if(mode==='summary'||mode==='receipt'||mode==='history')return []
  if(mode==='guide')return scope?[]:['steps']
  if(!scope)return mode==='multi' ? [...contactLinks,...archiveLinks] : contactLinks
  // Scope is explicitly declared in the sample. A shared target does not
  // associate a document-level link with an arbitrary clause.
  if(mode==='links')return []
  if(scope==='FR-03' && mode==='multi')return archiveLinks
  return ['AC-02','FR-01','FR-02','FR-06'].includes(scope) ? contactLinks : []
}
// A copied link must not inherit an unrelated preset such as FR-03's empty
// results. In-app Back/Forward keeps the original filter in the history entry.
export function hrefFor(mode:Mode,id:string){
  const scene=['reader','evidence','compare','versions','empty','error'].includes(mode)?'prototype':mode
  return '#'+scene+'/'+id
}
